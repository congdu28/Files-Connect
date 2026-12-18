import type { DownloadedFileLink, FileMeta } from '../types';
import { SpeedTracker } from '../utils/format';
import type { SignalingClient } from './signalingClient';

const MAX_CHUNK_SIZE = 64 * 1024;
const MIN_CHUNK_SIZE = 16 * 1024;
const HIGH_WATER_MARK = 1024 * 1024;
const LOW_WATER_MARK = 256 * 1024;
const COMPACT_THRESHOLD_BYTES = 16 * 1024 * 1024;
const DEFAULT_ICE_CONNECT_TIMEOUT_MS = 3200;
const BATCH_ACK_TIMEOUT_MS = 15_000;

function buildIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ];

  const turnUrl = import.meta.env.VITE_TURN_URL;
  if (turnUrl) {
    servers.push({
      urls: turnUrl,
      username: import.meta.env.VITE_TURN_USERNAME || undefined,
      credential: import.meta.env.VITE_TURN_CREDENTIAL || undefined
    });
  }

  return servers;
}

export interface TransferProgress {
  transferredBytes: number;
  speedBps: number;
  currentFileIndex: number;
}

export class WebRtcFallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebRtcFallbackError';
  }
}

export function triggerBrowserDownload(url: string, fileName: string): void {
  if (!url.startsWith('blob:') && !url.startsWith('/api/relay/')) {
    return;
  }
  const safeFileName =
    fileName.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').trim().slice(0, 200) || 'download';

  const link = document.createElement('a');
  link.href = url;
  link.download = safeFileName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export class WebRtcTransferSession {
  private pc: RTCPeerConnection;
  private dc: RTCDataChannel | null = null;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private remoteDescriptionSet = false;
  private cancelled = false;
  private closed = false;
  private cancelActiveWait: ((err: Error) => void) | null = null;
  private readonly transferId: string;
  private readonly peerId: string;
  private readonly signaling: SignalingClient;
  private readonly connectTimeoutMs: number;

  constructor(
    transferId: string,
    peerId: string,
    signaling: SignalingClient,
    connectTimeoutMs = DEFAULT_ICE_CONNECT_TIMEOUT_MS
  ) {
    this.transferId = transferId;
    this.peerId = peerId;
    this.signaling = signaling;
    this.connectTimeoutMs = connectTimeoutMs;

    this.pc = new RTCPeerConnection({
      iceServers: buildIceServers()
    });

    this.pc.onicecandidate = (event) => {
      if (event.candidate && !this.closed) {
        this.signaling.send({
          type: 'rtc-ice',
          to: this.peerId,
          transferId: this.transferId,
          candidate: event.candidate.toJSON()
        });
      }
    };
  }

  async handleIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (this.closed) return;
    if (!this.remoteDescriptionSet) {
      this.pendingCandidates.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // ignore late/stale ICE candidates
    }
  }

  private async flushCandidates(): Promise<void> {
    const queued = this.pendingCandidates.splice(0, this.pendingCandidates.length);
    for (const candidate of queued) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // ignore
      }
    }
  }

  async handleAnswer(sdp: RTCSessionDescriptionInit): Promise<void> {
    if (this.closed) return;
    await this.pc.setRemoteDescription(new RTCSessionDescription(sdp));
    this.remoteDescriptionSet = true;
    await this.flushCandidates();
  }

  async sendFiles(
    files: File[],
    onProgress: (progress: TransferProgress) => void
  ): Promise<void> {
    const dc = this.pc.createDataChannel('files', { ordered: true });
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = LOW_WATER_MARK;
    this.dc = dc;

    const openPromise = new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.cancelActiveWait = null;
        reject(new WebRtcFallbackError('WebRTC connection timed out'));
      }, this.connectTimeoutMs);

      const cleanup = () => {
        window.clearTimeout(timer);
        if (this.cancelActiveWait === onCancelWait) {
          this.cancelActiveWait = null;
        }
      };

      const onCancelWait = (err: Error) => {
        cleanup();
        reject(err);
      };
      this.cancelActiveWait = onCancelWait;

      dc.onopen = () => {
        cleanup();
        resolve();
      };

      dc.onerror = () => {
        cleanup();
        reject(new WebRtcFallbackError('WebRTC data channel error'));
      };

      dc.onclose = () => {
        cleanup();
        if (this.cancelled) {
          reject(new Error('Transfer cancelled'));
        } else {
          reject(new WebRtcFallbackError('WebRTC data channel closed early'));
        }
      };

      this.pc.onconnectionstatechange = () => {
        if (this.pc.connectionState === 'failed') {
          cleanup();
          reject(new WebRtcFallbackError('WebRTC ICE connection failed'));
        }
      };
    });

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.signaling.send({
      type: 'rtc-offer',
      to: this.peerId,
      transferId: this.transferId,
      sdp: this.pc.localDescription
    });

    await openPromise;
    if (this.cancelled) {
      throw new Error('Transfer cancelled');
    }

    const sctpMax = this.pc.sctp?.maxMessageSize;
    const chunkSize =
      typeof sctpMax === 'number' && sctpMax > 0
        ? Math.max(MIN_CHUNK_SIZE, Math.min(MAX_CHUNK_SIZE, Math.floor(sctpMax)))
        : MAX_CHUNK_SIZE;

    const speedTracker = new SpeedTracker();
    let totalSent = 0;
    let lastEmit = 0;

    const emitProgress = (fileIndex: number, force = false) => {
      const now = performance.now();
      const speedBps = speedTracker.push(totalSent, now);
      if (!force && now - lastEmit < 90) return;
      lastEmit = now;
      onProgress({
        transferredBytes: totalSent,
        speedBps,
        currentFileIndex: fileIndex
      });
    };

    const waitForBufferDrain = (targetAmount = LOW_WATER_MARK): Promise<void> => {
      if (dc.bufferedAmount <= targetAmount) return Promise.resolve();
      return new Promise((resolve, reject) => {
        let settled = false;
        let pollTimer: number | null = null;

        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          dc.removeEventListener('bufferedamountlow', check);
          dc.removeEventListener('close', onClose);
          dc.removeEventListener('error', onError);
          if (pollTimer !== null) {
            window.clearInterval(pollTimer);
            pollTimer = null;
          }
          if (err) reject(err);
          else resolve();
        };

        const check = () => {
          if (this.cancelled || dc.readyState !== 'open') {
            finish(new Error('Data channel closed while sending'));
            return;
          }
          if (dc.bufferedAmount <= targetAmount) {
            finish();
          }
        };

        const onClose = () => finish(new Error('Data channel closed while sending'));
        const onError = () => finish(new Error('Data channel error while sending'));

        dc.addEventListener('bufferedamountlow', check);
        dc.addEventListener('close', onClose);
        dc.addEventListener('error', onError);
        pollTimer = window.setInterval(check, 100);
        check();
      });
    };

    let batchAckReceived = false;
    let resolveBatchAck: (() => void) | null = null;

    dc.onmessage = (event) => {
      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data) as { type?: string };
          if (msg.type === 'batch-ack') {
            batchAckReceived = true;
            resolveBatchAck?.();
          }
        } catch {
          // ignore
        }
      }
    };

    // Replace connect-time onclose/onerror with transfer-time handlers
    let transferDone = false;
    dc.onclose = () => {
      if (!transferDone && !this.cancelled) {
        resolveBatchAck?.();
      }
    };
    dc.onerror = () => {
      if (!transferDone && !this.cancelled) {
        resolveBatchAck?.();
      }
    };

    for (let i = 0; i < files.length; i += 1) {
      if (this.cancelled) throw new Error('Transfer cancelled');
      const file = files[i];

      dc.send(
        JSON.stringify({
          type: 'file-start',
          index: i,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream'
        })
      );

      let offset = 0;
      let nextChunkPromise: Promise<ArrayBuffer> | null =
        file.size > 0 ? file.slice(0, chunkSize).arrayBuffer() : null;

      while (offset < file.size && nextChunkPromise) {
        if (this.cancelled || dc.readyState !== 'open') {
          throw new Error('Transfer cancelled');
        }
        const buf = await nextChunkPromise;
        const nextOffset = offset + buf.byteLength;
        nextChunkPromise =
          nextOffset < file.size
            ? file.slice(nextOffset, nextOffset + chunkSize).arrayBuffer()
            : null;

        if (dc.bufferedAmount > HIGH_WATER_MARK) {
          await waitForBufferDrain(LOW_WATER_MARK);
        }
        if (this.cancelled || dc.readyState !== 'open') {
          throw new Error('Transfer cancelled');
        }

        try {
          dc.send(buf);
        } catch {
          await waitForBufferDrain(LOW_WATER_MARK);
          if (this.cancelled || dc.readyState !== 'open') {
            throw new Error('Transfer cancelled');
          }
          dc.send(buf);
        }

        offset = nextOffset;
        totalSent += buf.byteLength;
        emitProgress(i);
      }

      dc.send(JSON.stringify({ type: 'file-end', index: i }));
      emitProgress(i, true);
    }

    dc.send(JSON.stringify({ type: 'batch-done' }));

    // 1. Wait until 100% of queued SCTP bytes have left the local send buffer
    await waitForBufferDrain(0);

    // 2. Only now wait for the receiver's batch-ack (up to 15s) before closing
    if (!batchAckReceived && dc.readyState === 'open' && !this.cancelled) {
      await new Promise<void>((resolve) => {
        const ackTimeout = window.setTimeout(() => {
          resolveBatchAck = null;
          resolve();
        }, BATCH_ACK_TIMEOUT_MS);

        resolveBatchAck = () => {
          window.clearTimeout(ackTimeout);
          resolveBatchAck = null;
          resolve();
        };
      });
    }

    transferDone = true;
    this.close();
  }

  async acceptAndReceive(
    offerSdp: RTCSessionDescriptionInit,
    expectedFiles: FileMeta[],
    onProgress: (progress: TransferProgress) => void,
    onFileReady: (file: DownloadedFileLink) => void
  ): Promise<void> {
    const completionPromise = new Promise<void>((resolve, reject) => {
      let currentMeta: { index: number; name: string; size: number; mimeType: string } | null = null;
      let chunks: BlobPart[] = [];
      let uncompactedBytes = 0;
      let totalReceived = 0;
      let lastEmit = 0;
      const speedTracker = new SpeedTracker();
      let completedCleanly = false;

      const emitProgress = (fileIndex: number, force = false) => {
        const now = performance.now();
        const speedBps = speedTracker.push(totalReceived, now);
        if (!force && now - lastEmit < 90) return;
        lastEmit = now;
        onProgress({
          transferredBytes: totalReceived,
          speedBps,
          currentFileIndex: fileIndex
        });
      };

      const timeout = window.setTimeout(() => {
        this.cancelActiveWait = null;
        if (!this.dc) {
          reject(new WebRtcFallbackError('WebRTC incoming channel timed out'));
        }
      }, this.connectTimeoutMs + 1500);

      const clearConnectTimer = () => {
        window.clearTimeout(timeout);
        if (this.cancelActiveWait === onCancelWait) {
          this.cancelActiveWait = null;
        }
      };

      const onCancelWait = (err: Error) => {
        clearConnectTimer();
        reject(err);
      };
      this.cancelActiveWait = onCancelWait;

      this.pc.ondatachannel = (event) => {
        clearConnectTimer();
        const dc = event.channel;
        dc.binaryType = 'arraybuffer';
        this.dc = dc;

        dc.onmessage = (msgEvent) => {
          if (typeof msgEvent.data === 'string') {
            try {
              const ctrl = JSON.parse(msgEvent.data) as {
                type: string;
                index?: number;
                name?: string;
                size?: number;
                mimeType?: string;
              };

              if (ctrl.type === 'file-start') {
                const idx = ctrl.index ?? 0;
                const fallbackMeta = expectedFiles[idx];
                currentMeta = {
                  index: idx,
                  name: ctrl.name || fallbackMeta?.name || `file-${idx}`,
                  size: ctrl.size ?? fallbackMeta?.size ?? 0,
                  mimeType: ctrl.mimeType || fallbackMeta?.type || 'application/octet-stream'
                };
                chunks = [];
                uncompactedBytes = 0;
                emitProgress(idx, true);
              } else if (ctrl.type === 'file-end' && currentMeta) {
                const blob = new Blob(chunks, { type: currentMeta.mimeType });
                const url = URL.createObjectURL(blob);
                triggerBrowserDownload(url, currentMeta.name);
                onFileReady({
                  name: currentMeta.name,
                  size: currentMeta.size || blob.size,
                  url
                });
                chunks = [];
                uncompactedBytes = 0;
                emitProgress(currentMeta.index, true);
                currentMeta = null;
              } else if (ctrl.type === 'batch-done') {
                completedCleanly = true;
                if (dc.readyState === 'open') {
                  try {
                    dc.send(JSON.stringify({ type: 'batch-ack' }));
                  } catch {
                    // ignore
                  }
                }
                window.setTimeout(() => {
                  this.close();
                  resolve();
                }, 300);
              }
            } catch {
              // ignore malformed control message
            }
            return;
          }

          if (msgEvent.data instanceof ArrayBuffer) {
            chunks.push(msgEvent.data);
            uncompactedBytes += msgEvent.data.byteLength;
            if (uncompactedBytes >= COMPACT_THRESHOLD_BYTES) {
              chunks = [new Blob(chunks)];
              uncompactedBytes = 0;
            }
            totalReceived += msgEvent.data.byteLength;
            emitProgress(currentMeta?.index ?? 0);
          }
        };

        dc.onclose = () => {
          clearConnectTimer();
          if (completedCleanly) return;
          if (this.cancelled) {
            reject(new Error('Transfer cancelled'));
          } else {
            reject(new Error('Sender disconnected before finishing transfer'));
          }
        };

        dc.onerror = (errEvent) => {
          clearConnectTimer();
          if (completedCleanly) return;
          if (this.cancelled) {
            reject(new Error('Transfer cancelled'));
            return;
          }
          const detail = (errEvent as { error?: { message?: string } }).error?.message;
          reject(new Error(detail ? `WebRTC receive error: ${detail}` : 'WebRTC receive error'));
        };
      };

      this.pc.onconnectionstatechange = () => {
        if (this.pc.connectionState === 'failed' && !completedCleanly) {
          clearConnectTimer();
          reject(new WebRtcFallbackError('WebRTC ICE connection failed'));
        }
      };
    });

    await this.pc.setRemoteDescription(new RTCSessionDescription(offerSdp));
    this.remoteDescriptionSet = true;
    await this.flushCandidates();

    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);

    this.signaling.send({
      type: 'rtc-answer',
      to: this.peerId,
      transferId: this.transferId,
      sdp: this.pc.localDescription
    });

    await completionPromise;
  }

  cancel(): void {
    this.cancelled = true;
    const cancelWait = this.cancelActiveWait;
    this.cancelActiveWait = null;
    cancelWait?.(new Error('Transfer cancelled'));
    this.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelActiveWait = null;
    this.pendingCandidates = [];
    try {
      this.dc?.close();
    } catch {
      // ignore
    }
    try {
      this.pc.close();
    } catch {
      // ignore
    }
  }
}
