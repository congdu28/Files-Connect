import type { DownloadedFileLink, FileMeta } from '../types';
import { SpeedTracker } from '../utils/format';
import { createFileReceiveSink, type FileReceiveSink } from './opfsStorage';
import type { SignalingClient } from './signalingClient';

const MAX_CHUNK_SIZE = 64 * 1024;
const DEFAULT_CHUNK_SIZE = 64 * 1024;
const MIN_CHUNK_SIZE = 16 * 1024;
const READ_SLAB_BYTES = 2 * 1024 * 1024;
const TOTAL_HIGH_WATER_MARK = 2 * 1024 * 1024;
const SINGLE_CHANNEL_MAX_HIGH_WATER = 1536 * 1024;
const MAX_PARALLEL_CHANNELS = 3;
const LARGE_FILE_PARALLEL_LIMIT_BYTES = 100 * 1024 * 1024;
const DRAIN_POLL_INTERVAL_MS = 25;
const PROGRESS_EMIT_INTERVAL_MS = 140;
const DOWNLOAD_STAGGER_MS = 120;
const DEFAULT_ICE_CONNECT_TIMEOUT_MS = 3500;
const BATCH_ACK_TIMEOUT_MS = 15_000;

function toExactArrayBuffer(view: Uint8Array, start: number, end: number): ArrayBuffer {
  const len = end - start;
  if (
    start === 0 &&
    len === view.byteLength &&
    view.byteOffset === 0 &&
    len === view.buffer.byteLength &&
    view.buffer instanceof ArrayBuffer
  ) {
    return view.buffer;
  }
  const copy = new ArrayBuffer(len);
  new Uint8Array(copy).set(view.subarray(start, end));
  return copy;
}

function getDefaultIceServers(): RTCIceServer[] {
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

let cachedIceServers: RTCIceServer[] = getDefaultIceServers();
let cachedHasTurn = Boolean(import.meta.env.VITE_TURN_URL);
let cacheExpiresAt = 0;
let inFlightIceFetch: Promise<RTCIceServer[]> | null = null;

export function getCachedIceServers(): RTCIceServer[] {
  return cachedIceServers;
}

export function hasTurnConfigured(): boolean {
  return cachedHasTurn;
}

export async function prefetchIceServers(force = false): Promise<RTCIceServer[]> {
  if (!force && Date.now() < cacheExpiresAt) {
    return cachedIceServers;
  }
  if (inFlightIceFetch) {
    return inFlightIceFetch;
  }

  inFlightIceFetch = fetch('/api/ice-servers')
    .then(async (res) => {
      if (!res.ok) return cachedIceServers;
      const data = (await res.json()) as {
        iceServers?: RTCIceServer[];
        hasTurn?: boolean;
        ttlSeconds?: number;
      };
      if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        cachedIceServers = data.iceServers;
        cachedHasTurn = Boolean(data.hasTurn) || Boolean(import.meta.env.VITE_TURN_URL);
        const ttlSec = typeof data.ttlSeconds === 'number' && data.ttlSeconds > 0 ? data.ttlSeconds : 3600;
        cacheExpiresAt = Date.now() + ttlSec * 700;
      }
      return cachedIceServers;
    })
    .catch(() => cachedIceServers)
    .finally(() => {
      inFlightIceFetch = null;
    });

  return inFlightIceFetch;
}

function negotiateChunkSize(sctpMax: number | undefined): number {
  if (typeof sctpMax === 'number' && Number.isFinite(sctpMax) && sctpMax > 0) {
    return Math.max(MIN_CHUNK_SIZE, Math.min(MAX_CHUNK_SIZE, Math.floor(sctpMax)));
  }
  return DEFAULT_CHUNK_SIZE;
}

function getChannelCount(files: File[]): number {
  if (files.length <= 1) return 1;
  const hasLargeFile = files.some((f) => f.size > LARGE_FILE_PARALLEL_LIMIT_BYTES);
  return hasLargeFile ? Math.min(2, files.length) : Math.min(MAX_PARALLEL_CHANNELS, files.length);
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

interface BufferedChunk {
  offset: number;
  buffer: ArrayBuffer;
}

interface LaneReceiveState {
  index: number;
  name: string;
  size: number;
  mimeType: string;
  offset: number;
  sink: FileReceiveSink | null;
  sinkPromise: Promise<FileReceiveSink>;
  earlyChunks: BufferedChunk[];
}

export class WebRtcTransferSession {
  private pc: RTCPeerConnection;
  private dcs: RTCDataChannel[] = [];
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private remoteDescriptionSet = false;
  private cancelled = false;
  private closed = false;
  private cancelActiveWait: ((err: Error) => void) | null = null;
  private activeSinks = new Set<FileReceiveSink>();
  private completedCleanly = false;
  private readonly transferId: string;
  private readonly peerId: string;
  private readonly signaling: SignalingClient;
  private readonly connectTimeoutMs: number;

  constructor(
    transferId: string,
    peerId: string,
    signaling: SignalingClient,
    connectTimeoutMs = DEFAULT_ICE_CONNECT_TIMEOUT_MS,
    iceServers = getCachedIceServers()
  ) {
    this.transferId = transferId;
    this.peerId = peerId;
    this.signaling = signaling;
    this.connectTimeoutMs = connectTimeoutMs;

    this.pc = new RTCPeerConnection({ iceServers });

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
    const channelCount = getChannelCount(files);
    const highWaterMark = Math.max(
      512 * 1024,
      Math.min(SINGLE_CHANNEL_MAX_HIGH_WATER, Math.floor(TOTAL_HIGH_WATER_MARK / channelCount))
    );
    const lowWaterMark = Math.floor(highWaterMark / 3);

    const channels: RTCDataChannel[] = [];
    for (let c = 0; c < channelCount; c += 1) {
      const dc = this.pc.createDataChannel(`files-${c}`, { ordered: true });
      dc.binaryType = 'arraybuffer';
      dc.bufferedAmountLowThreshold = lowWaterMark;
      channels.push(dc);
    }
    this.dcs = channels;

    const openPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const opened = new Set<RTCDataChannel>();
      const timer = window.setTimeout(() => {
        finish(new WebRtcFallbackError('WebRTC connection timed out'));
      }, this.connectTimeoutMs);

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (this.cancelActiveWait === onCancelWait) {
          this.cancelActiveWait = null;
        }
        if (err) reject(err);
        else resolve();
      };

      const onCancelWait = (err: Error) => finish(err);
      this.cancelActiveWait = onCancelWait;

      for (const dc of channels) {
        dc.onopen = () => {
          opened.add(dc);
          if (opened.size === channels.length) {
            finish();
          }
        };

        dc.onerror = () => {
          finish(new WebRtcFallbackError('WebRTC data channel error'));
        };

        dc.onclose = () => {
          finish(
            this.cancelled
              ? new Error('Transfer cancelled')
              : new WebRtcFallbackError('WebRTC data channel closed early')
          );
        };
      }

      this.pc.onconnectionstatechange = () => {
        if (this.pc.connectionState === 'failed') {
          finish(new WebRtcFallbackError('WebRTC ICE connection failed'));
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

    let chunkSize = negotiateChunkSize(this.pc.sctp?.maxMessageSize);
    const speedTracker = new SpeedTracker();
    const sentPerFile = new Array<number>(files.length).fill(0);
    let lastEmit = 0;

    const emitProgress = (fileIndex: number, force = false) => {
      const now = performance.now();
      const totalSent = sentPerFile.reduce((sum, v) => sum + v, 0);
      const speedBps = speedTracker.push(totalSent, now);
      if (!force && now - lastEmit < PROGRESS_EMIT_INTERVAL_MS) return;
      lastEmit = now;
      onProgress({
        transferredBytes: totalSent,
        speedBps,
        currentFileIndex: fileIndex
      });
    };

    const waitForBufferDrain = (dc: RTCDataChannel, targetAmount = lowWaterMark): Promise<void> => {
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
            finish(
              new Error(this.cancelled ? 'Transfer cancelled' : 'Data channel closed while sending')
            );
            return;
          }
          if (dc.bufferedAmount <= targetAmount) {
            finish();
          }
        };

        const onClose = () =>
          finish(new Error(this.cancelled ? 'Transfer cancelled' : 'Data channel closed while sending'));
        const onError = () => finish(new Error('Data channel error while sending'));

        dc.addEventListener('bufferedamountlow', check);
        dc.addEventListener('close', onClose);
        dc.addEventListener('error', onError);
        pollTimer = window.setInterval(check, DRAIN_POLL_INTERVAL_MS);
        check();
      });
    };

    const sendRawBinaryChunk = async (dc: RTCDataChannel, buf: ArrayBuffer): Promise<void> => {
      if (dc.bufferedAmount > highWaterMark) {
        await waitForBufferDrain(dc, lowWaterMark);
      }
      if (this.cancelled || dc.readyState !== 'open') {
        throw new Error('Transfer cancelled');
      }

      try {
        dc.send(buf);
      } catch {
        await waitForBufferDrain(dc, lowWaterMark);
        if (this.cancelled || dc.readyState !== 'open') {
          throw new Error('Transfer cancelled');
        }
        if (buf.byteLength > MIN_CHUNK_SIZE) {
          chunkSize = MIN_CHUNK_SIZE;
          for (let subOffset = 0; subOffset < buf.byteLength; subOffset += MIN_CHUNK_SIZE) {
            if (dc.bufferedAmount > highWaterMark) {
              await waitForBufferDrain(dc, lowWaterMark);
            }
            if (this.cancelled || dc.readyState !== 'open') {
              throw new Error('Transfer cancelled');
            }
            const subEnd = Math.min(subOffset + MIN_CHUNK_SIZE, buf.byteLength);
            dc.send(buf.slice(subOffset, subEnd));
          }
          return;
        }
        dc.send(buf);
      }
    };

    let batchAckReceived = false;
    let resolveBatchAck: (() => void) | null = null;
    let transferDone = false;

    for (const dc of channels) {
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
    }

    let fileCursor = 0;
    const sendLane = async (dc: RTCDataChannel) => {
      while (!this.cancelled) {
        const i = fileCursor;
        fileCursor += 1;
        if (i >= files.length) break;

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

        let reader: ReturnType<ReturnType<File['stream']>['getReader']> | null = null;
        if (file.size > 0 && typeof file.stream === 'function') {
          try {
            reader = file.stream().getReader();
          } catch {
            reader = null;
          }
        }

        if (reader) {
          let offset = 0;
          try {
            while (true) {
              if (this.cancelled || dc.readyState !== 'open') {
                throw new Error('Transfer cancelled');
              }
              const { done, value } = await reader.read();
              if (done) break;
              if (!value || value.byteLength === 0) continue;

              let pos = 0;
              while (pos < value.byteLength) {
                const sliceSize = chunkSize;
                const end = Math.min(pos + sliceSize, value.byteLength);
                const buf = toExactArrayBuffer(value, pos, end);
                await sendRawBinaryChunk(dc, buf);
                pos = end;
                offset += buf.byteLength;
                sentPerFile[i] = offset;
                emitProgress(i);
              }
            }
          } catch (err) {
            await reader.cancel().catch(() => {});
            throw err;
          } finally {
            reader.releaseLock();
          }
        } else if (file.size > 0) {
          let offset = 0;
          let nextSlabPromise: Promise<ArrayBuffer> | null = file
            .slice(0, Math.min(file.size, READ_SLAB_BYTES))
            .arrayBuffer();

          while (offset < file.size && nextSlabPromise) {
            if (this.cancelled || dc.readyState !== 'open') {
              throw new Error('Transfer cancelled');
            }
            const slab: ArrayBuffer = await nextSlabPromise;
            const nextSlabOffset: number = offset + slab.byteLength;
            nextSlabPromise =
              nextSlabOffset < file.size
                ? file
                    .slice(nextSlabOffset, Math.min(file.size, nextSlabOffset + READ_SLAB_BYTES))
                    .arrayBuffer()
                : null;

            let subOffset = 0;
            while (subOffset < slab.byteLength) {
              const step = chunkSize;
              const subEnd = Math.min(subOffset + step, slab.byteLength);
              const buf =
                subOffset === 0 && subEnd === slab.byteLength
                  ? slab
                  : slab.slice(subOffset, subEnd);
              await sendRawBinaryChunk(dc, buf);
              subOffset = subEnd;
              offset += buf.byteLength;
              sentPerFile[i] = offset;
              emitProgress(i);
            }
          }
        }

        dc.send(JSON.stringify({ type: 'file-end', index: i }));
        sentPerFile[i] = file.size;
        emitProgress(i, true);
      }

      await waitForBufferDrain(dc, 0);
    };

    await Promise.all(channels.map((dc) => sendLane(dc)));

    if (this.cancelled) {
      throw new Error('Transfer cancelled');
    }

    const controlChannel = channels[0];
    controlChannel.send(JSON.stringify({ type: 'batch-done', totalFiles: files.length }));
    await waitForBufferDrain(controlChannel, 0);

    if (!batchAckReceived && controlChannel.readyState === 'open' && !this.cancelled) {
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
      let settled = false;
      let totalReceived = 0;
      let lastEmit = 0;
      const speedTracker = new SpeedTracker();
      let completedFilesCount = 0;
      let expectedTotalFiles = expectedFiles.length;
      let batchDoneSignaled = false;
      let batchDoneChannel: RTCDataChannel | null = null;
      let inFlightFinalizations = 0;
      let nextDownloadAt = 0;
      let connectTimer: number | null = null;
      let onCancelWait: ((err: Error) => void) | null = null;

      const clearConnectTimer = () => {
        if (connectTimer !== null) {
          window.clearTimeout(connectTimer);
          connectTimer = null;
        }
        if (onCancelWait && this.cancelActiveWait === onCancelWait) {
          this.cancelActiveWait = null;
        }
      };

      const failTransfer = (err: Error) => {
        if (settled) return;
        settled = true;
        clearConnectTimer();
        this.abortAllSinks();
        reject(err);
      };

      const scheduleDownload = (url: string, fileName: string) => {
        const now = performance.now();
        const delay = Math.max(0, nextDownloadAt - now);
        nextDownloadAt = Math.max(nextDownloadAt, now) + DOWNLOAD_STAGGER_MS;
        if (delay === 0) {
          triggerBrowserDownload(url, fileName);
        } else {
          window.setTimeout(() => {
            triggerBrowserDownload(url, fileName);
          }, delay);
        }
      };

      const emitProgress = (fileIndex: number, force = false) => {
        const now = performance.now();
        const speedBps = speedTracker.push(totalReceived, now);
        if (!force && now - lastEmit < PROGRESS_EMIT_INTERVAL_MS) return;
        lastEmit = now;
        onProgress({
          transferredBytes: totalReceived,
          speedBps,
          currentFileIndex: fileIndex
        });
      };

      const tryFinishBatch = () => {
        if (
          settled ||
          !batchDoneSignaled ||
          inFlightFinalizations > 0 ||
          completedFilesCount < expectedTotalFiles ||
          this.completedCleanly
        ) {
          return;
        }
        this.completedCleanly = true;
        settled = true;
        const replyChannel =
          batchDoneChannel && batchDoneChannel.readyState === 'open'
            ? batchDoneChannel
            : this.dcs.find((c) => c.readyState === 'open');
        if (replyChannel) {
          try {
            replyChannel.send(JSON.stringify({ type: 'batch-ack' }));
          } catch {
            // ignore
          }
        }
        window.setTimeout(() => {
          this.close();
          resolve();
        }, 300);
      };

      const openSinkForMeta = (
        size: number,
        mimeType: string,
        getEarlyChunks: () => BufferedChunk[],
        onReady: (sink: FileReceiveSink) => void
      ): Promise<FileReceiveSink> =>
        createFileReceiveSink(size, mimeType).then((sink) => {
          if (this.cancelled || this.closed || settled) {
            void sink.abort();
            return sink;
          }
          this.activeSinks.add(sink);
          const buffered = getEarlyChunks().splice(0);
          for (const item of buffered) {
            sink.writeAt(item.offset, item.buffer);
          }
          onReady(sink);
          return sink;
        });

      connectTimer = window.setTimeout(() => {
        connectTimer = null;
        if (onCancelWait && this.cancelActiveWait === onCancelWait) {
          this.cancelActiveWait = null;
        }
        if (this.dcs.length === 0) {
          failTransfer(new WebRtcFallbackError('WebRTC incoming channel timed out'));
        }
      }, this.connectTimeoutMs + 1500);

      onCancelWait = (err: Error) => {
        failTransfer(err);
      };
      this.cancelActiveWait = onCancelWait;

      this.pc.ondatachannel = (event) => {
        clearConnectTimer();
        const dc = event.channel;
        dc.binaryType = 'arraybuffer';
        this.dcs.push(dc);

        let laneState: LaneReceiveState | null = null;

        dc.onmessage = (msgEvent) => {
          if (settled) return;

          if (typeof msgEvent.data === 'string') {
            try {
              const ctrl = JSON.parse(msgEvent.data) as {
                type: string;
                index?: number;
                name?: string;
                size?: number;
                mimeType?: string;
                totalFiles?: number;
              };

              if (ctrl.type === 'file-start') {
                const idx = ctrl.index ?? 0;
                const fallbackMeta = expectedFiles[idx];
                const name = ctrl.name || fallbackMeta?.name || `file-${idx}`;
                const size = ctrl.size ?? fallbackMeta?.size ?? 0;
                const mimeType =
                  ctrl.mimeType || fallbackMeta?.type || 'application/octet-stream';

                const nextLane: LaneReceiveState = {
                  index: idx,
                  name,
                  size,
                  mimeType,
                  offset: 0,
                  sink: null,
                  sinkPromise: Promise.resolve(null as unknown as FileReceiveSink),
                  earlyChunks: []
                };
                nextLane.sinkPromise = openSinkForMeta(
                  size,
                  mimeType,
                  () => nextLane.earlyChunks,
                  (sink) => {
                    nextLane.sink = sink;
                  }
                );
                laneState = nextLane;
                emitProgress(idx, true);
              } else if (ctrl.type === 'file-end' && laneState) {
                const finishedLane = laneState;
                laneState = null;
                inFlightFinalizations += 1;

                void (async () => {
                  try {
                    const sink = await finishedLane.sinkPromise;
                    if (this.cancelled || this.closed || settled) {
                      await sink.abort();
                      return;
                    }
                    const flushed = finishedLane.earlyChunks.splice(0);
                    for (const item of flushed) {
                      sink.writeAt(item.offset, item.buffer);
                    }
                    const finalized = await sink.finalize();
                    this.activeSinks.delete(sink);

                    scheduleDownload(finalized.url, finishedLane.name);
                    onFileReady({
                      name: finishedLane.name,
                      size: finalized.size,
                      url: finalized.url,
                      opfsFileName: finalized.opfsFileName
                    });
                    completedFilesCount += 1;
                    emitProgress(finishedLane.index, true);
                  } catch (err) {
                    failTransfer(
                      err instanceof Error ? err : new Error('Failed to save received file')
                    );
                  } finally {
                    inFlightFinalizations = Math.max(0, inFlightFinalizations - 1);
                    tryFinishBatch();
                  }
                })();
              } else if (ctrl.type === 'batch-done') {
                batchDoneSignaled = true;
                if (typeof ctrl.totalFiles === 'number' && ctrl.totalFiles >= 0) {
                  expectedTotalFiles = ctrl.totalFiles;
                }
                batchDoneChannel = dc;
                tryFinishBatch();
              }
            } catch {
              // ignore malformed control message
            }
            return;
          }

          if (msgEvent.data instanceof ArrayBuffer && laneState) {
            const rawData = msgEvent.data;
            const chunkLen = rawData.byteLength;
            const writeOffset = laneState.offset;
            laneState.offset += chunkLen;
            if (laneState.sink) {
              laneState.sink.writeAt(writeOffset, rawData);
            } else {
              laneState.earlyChunks.push({ offset: writeOffset, buffer: rawData });
            }
            totalReceived += chunkLen;
            emitProgress(laneState.index);
          }
        };

        dc.onclose = () => {
          clearConnectTimer();
          if (this.completedCleanly || settled) return;
          if (this.cancelled) {
            failTransfer(new Error('Transfer cancelled'));
          } else {
            failTransfer(new Error('Sender disconnected before finishing transfer'));
          }
        };

        dc.onerror = (errEvent) => {
          clearConnectTimer();
          if (this.completedCleanly || settled) return;
          if (this.cancelled) {
            failTransfer(new Error('Transfer cancelled'));
            return;
          }
          const detail = (errEvent as { error?: { message?: string } }).error?.message;
          failTransfer(
            new Error(detail ? `WebRTC receive error: ${detail}` : 'WebRTC receive error')
          );
        };
      };

      this.pc.onconnectionstatechange = () => {
        if (this.pc.connectionState === 'failed' && !this.completedCleanly && !settled) {
          failTransfer(new WebRtcFallbackError('WebRTC ICE connection failed'));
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

  private abortAllSinks(): void {
    for (const sink of this.activeSinks) {
      void sink.abort();
    }
    this.activeSinks.clear();
  }

  cancel(): void {
    this.cancelled = true;
    this.abortAllSinks();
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
    if (!this.completedCleanly) {
      this.abortAllSinks();
    }
    for (const dc of this.dcs) {
      try {
        dc.close();
      } catch {
        // ignore
      }
    }
    this.dcs = [];
    try {
      this.pc.close();
    } catch {
      // ignore
    }
  }
}
