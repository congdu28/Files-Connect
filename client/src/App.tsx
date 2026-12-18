import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pencil, QrCode, Radio, Zap } from 'lucide-react';
import { IncomingFileModal, IncomingTextModal, SendTextModal } from './components/IncomingModal';
import { QrPairModal } from './components/QrPairModal';
import { RadarStage } from './components/RadarStage';
import { TransferList } from './components/TransferList';
import { receiveFilesViaRelay, sendFilesViaRelay } from './services/relayTransfer';
import { SignalingClient } from './services/signalingClient';
import { WebRtcFallbackError, WebRtcTransferSession } from './services/webrtcTransfer';
import type {
  ActiveTransport,
  DownloadedFileLink,
  FileMeta,
  IncomingOffer,
  IncomingText,
  PeerInfo,
  ServerSignalMessage,
  TransferItem,
  TransportMode
} from './types';
import {
  detectDeviceProfile,
  generateId,
  getStoredDeviceName,
  saveDeviceName
} from './utils/device';

interface ActiveSessionHandle {
  mode: ActiveTransport;
  rtc?: WebRtcTransferSession;
  abortController?: AbortController;
  files?: File[];
  meta?: FileMeta[];
  peerId: string;
  direction: 'send' | 'receive';
  fallbackTriggered?: boolean;
}

export default function App() {
  const profile = useMemo(() => detectDeviceProfile(), []);
  const initialRoom = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const r = params.get('room');
    return r ? r.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : null;
  }, []);

  const [deviceName, setDeviceName] = useState<string>(() => getStoredDeviceName(profile.os));
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(deviceName);

  const [connected, setConnected] = useState(false);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [customRoom, setCustomRoom] = useState<string | null>(initialRoom);
  const [transportMode, setTransportMode] = useState<TransportMode>('auto');

  const [qrOpen, setQrOpen] = useState(false);
  const [textTargetPeer, setTextTargetPeer] = useState<PeerInfo | null>(null);
  const [incomingOffers, setIncomingOffers] = useState<IncomingOffer[]>([]);
  const [incomingText, setIncomingText] = useState<IncomingText | null>(null);
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  const signalingRef = useRef<SignalingClient | null>(null);
  const sessionsRef = useRef<Map<string, ActiveSessionHandle>>(new Map());
  const peersRef = useRef<PeerInfo[]>([]);
  peersRef.current = peers;

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3200);
  }, []);

  const updateTransfer = useCallback((id: string, patch: Partial<TransferItem>) => {
    setTransfers((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  const appendDownloadLink = useCallback((id: string, link: DownloadedFileLink) => {
    setTransfers((prev) =>
      prev.map((t) =>
        t.id === id ? { ...t, downloadLinks: [...t.downloadLinks, link] } : t
      )
    );
  }, []);

  const startSenderRelay = useCallback(
    async (transferId: string, files: File[]) => {
      const session = sessionsRef.current.get(transferId);
      if (!session) return;

      const controller = new AbortController();
      session.mode = 'relay';
      session.abortController = controller;
      updateTransfer(transferId, { transport: 'relay', status: 'transferring' });

      try {
        await sendFilesViaRelay(
          transferId,
          files,
          (prog) => {
            updateTransfer(transferId, {
              status: 'transferring',
              transferredBytes: prog.transferredBytes,
              speedBps: prog.speedBps,
              currentFileIndex: prog.currentFileIndex
            });
          },
          controller.signal
        );
        const total = files.reduce((sum, f) => sum + f.size, 0);
        updateTransfer(transferId, {
          status: 'completed',
          transferredBytes: total,
          speedBps: 0
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Lỗi gửi file';
        if (msg.includes('cancelled')) {
          updateTransfer(transferId, { status: 'cancelled' });
        } else {
          updateTransfer(transferId, { status: 'error', errorMessage: msg });
        }
      } finally {
        sessionsRef.current.delete(transferId);
      }
    },
    [updateTransfer]
  );

  const startReceiverRelay = useCallback(
    async (transferId: string, meta: FileMeta[]) => {
      const session = sessionsRef.current.get(transferId);
      if (!session) return;

      const controller = new AbortController();
      session.mode = 'relay';
      session.abortController = controller;
      updateTransfer(transferId, { transport: 'relay', status: 'transferring' });

      try {
        await receiveFilesViaRelay(
          transferId,
          meta,
          (prog) => {
            updateTransfer(transferId, {
              status: 'transferring',
              transferredBytes: prog.transferredBytes,
              speedBps: prog.speedBps,
              currentFileIndex: prog.currentFileIndex
            });
          },
          (link) => appendDownloadLink(transferId, link),
          controller.signal
        );
        const total = meta.reduce((sum, f) => sum + f.size, 0);
        updateTransfer(transferId, {
          status: 'completed',
          transferredBytes: total,
          speedBps: 0
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Lỗi nhận file';
        if (msg.includes('cancelled')) {
          updateTransfer(transferId, { status: 'cancelled' });
        } else {
          updateTransfer(transferId, { status: 'error', errorMessage: msg });
        }
      } finally {
        sessionsRef.current.delete(transferId);
      }
    },
    [appendDownloadLink, updateTransfer]
  );

  const startSenderWebRtc = useCallback(
    async (transferId: string, peerId: string, files: File[]) => {
      const signaling = signalingRef.current;
      const session = sessionsRef.current.get(transferId);
      if (!signaling || !session) return;

      const rtc = new WebRtcTransferSession(transferId, peerId, signaling);
      session.mode = 'webrtc';
      session.rtc = rtc;
      updateTransfer(transferId, { status: 'connecting', transport: 'webrtc' });

      try {
        await rtc.sendFiles(files, (prog) => {
          updateTransfer(transferId, {
            status: 'transferring',
            transferredBytes: prog.transferredBytes,
            speedBps: prog.speedBps,
            currentFileIndex: prog.currentFileIndex
          });
        });
        const total = files.reduce((sum, f) => sum + f.size, 0);
        updateTransfer(transferId, {
          status: 'completed',
          transferredBytes: total,
          speedBps: 0
        });
        sessionsRef.current.delete(transferId);
      } catch (err) {
        rtc.close();
        if (err instanceof WebRtcFallbackError && transportMode === 'auto') {
          signaling.send({
            type: 'transport-fallback',
            to: peerId,
            transferId,
            transport: 'relay'
          });
          showToast('WebRTC bị chặn, tự động chuyển sang LAN Direct');
          await startSenderRelay(transferId, files);
          return;
        }
        const msg = err instanceof Error ? err.message : 'Lỗi kết nối WebRTC';
        if (msg.includes('cancelled')) {
          updateTransfer(transferId, { status: 'cancelled' });
        } else {
          updateTransfer(transferId, { status: 'error', errorMessage: msg });
        }
        sessionsRef.current.delete(transferId);
      }
    },
    [showToast, startSenderRelay, transportMode, updateTransfer]
  );

  useEffect(() => {
    const client = new SignalingClient({
      displayName: deviceName,
      deviceType: profile.deviceType,
      os: profile.os,
      browser: profile.browser,
      room: initialRoom
    });
    signalingRef.current = client;

    const unsubStatus = client.onStatus((isUp) => {
      setConnected(isUp);
    });

    const unsubMsg = client.onMessage((msg: ServerSignalMessage) => {
      switch (msg.type) {
        case 'welcome':
        case 'room-changed': {
          setPeers(msg.peers);
          setCustomRoom(msg.customRoom);
          break;
        }
        case 'peer-joined': {
          setPeers((prev) => {
            if (prev.some((p) => p.id === msg.peer.id)) {
              return prev.map((p) => (p.id === msg.peer.id ? msg.peer : p));
            }
            return [...prev, msg.peer];
          });
          break;
        }
        case 'peer-updated': {
          setPeers((prev) => prev.map((p) => (p.id === msg.peer.id ? msg.peer : p)));
          break;
        }
        case 'peer-left': {
          setPeers((prev) => prev.filter((p) => p.id !== msg.peerId));
          break;
        }
        case 'transfer-offer': {
          const sender = peersRef.current.find((p) => p.id === msg.from);
          const totalBytes = msg.files.reduce((sum, f) => sum + f.size, 0);
          setIncomingOffers((prev) => [
            ...prev,
            {
              transferId: msg.transferId,
              from: msg.from,
              peerName: sender?.displayName ?? 'Thiết bị ẩn danh',
              files: msg.files,
              totalBytes,
              preferredTransport: msg.preferredTransport
            }
          ]);
          break;
        }
        case 'transfer-accept': {
          const session = sessionsRef.current.get(msg.transferId);
          if (!session || session.direction !== 'send' || !session.files) break;
          if (msg.transport === 'relay') {
            void startSenderRelay(msg.transferId, session.files);
          } else {
            void startSenderWebRtc(msg.transferId, msg.from, session.files);
          }
          break;
        }
        case 'transfer-reject': {
          const session = sessionsRef.current.get(msg.transferId);
          if (session) {
            sessionsRef.current.delete(msg.transferId);
            updateTransfer(msg.transferId, { status: 'rejected' });
          }
          break;
        }
        case 'transfer-cancel': {
          const session = sessionsRef.current.get(msg.transferId);
          if (session) {
            session.rtc?.cancel();
            session.abortController?.abort();
            sessionsRef.current.delete(msg.transferId);
            updateTransfer(msg.transferId, { status: 'cancelled' });
          }
          setIncomingOffers((prev) => prev.filter((o) => o.transferId !== msg.transferId));
          break;
        }
        case 'transport-fallback': {
          const session = sessionsRef.current.get(msg.transferId);
          if (session && session.direction === 'receive' && session.meta && !session.fallbackTriggered) {
            session.fallbackTriggered = true;
            session.rtc?.cancel();
            void startReceiverRelay(msg.transferId, session.meta);
          }
          break;
        }
        case 'rtc-offer': {
          const session = sessionsRef.current.get(msg.transferId);
          if (!session || session.direction !== 'receive' || !session.meta) break;
          const rtc = new WebRtcTransferSession(msg.transferId, msg.from, client);
          session.rtc = rtc;
          session.mode = 'webrtc';
          updateTransfer(msg.transferId, { status: 'connecting', transport: 'webrtc' });

          void rtc
            .acceptAndReceive(
              msg.sdp,
              session.meta,
              (prog) => {
                updateTransfer(msg.transferId, {
                  status: 'transferring',
                  transferredBytes: prog.transferredBytes,
                  speedBps: prog.speedBps,
                  currentFileIndex: prog.currentFileIndex
                });
              },
              (link) => appendDownloadLink(msg.transferId, link)
            )
            .then(() => {
              if (!session.fallbackTriggered) {
                const total = session.meta?.reduce((sum, f) => sum + f.size, 0) ?? 0;
                updateTransfer(msg.transferId, {
                  status: 'completed',
                  transferredBytes: total,
                  speedBps: 0
                });
                sessionsRef.current.delete(msg.transferId);
              }
            })
            .catch((err) => {
              if (session.fallbackTriggered) return;
              if (err instanceof WebRtcFallbackError) {
                return;
              }
              const errMsg = err instanceof Error ? err.message : 'Lỗi nhận WebRTC';
              if (!errMsg.includes('cancelled')) {
                updateTransfer(msg.transferId, { status: 'error', errorMessage: errMsg });
              }
              sessionsRef.current.delete(msg.transferId);
            });
          break;
        }
        case 'rtc-answer': {
          const session = sessionsRef.current.get(msg.transferId);
          if (session?.rtc) {
            void session.rtc.handleAnswer(msg.sdp);
          }
          break;
        }
        case 'rtc-ice': {
          const session = sessionsRef.current.get(msg.transferId);
          if (session?.rtc) {
            void session.rtc.handleIceCandidate(msg.candidate);
          }
          break;
        }
        case 'text-offer': {
          const sender = peersRef.current.find((p) => p.id === msg.from);
          setIncomingText({
            id: msg.id,
            from: msg.from,
            peerName: sender?.displayName ?? 'Thiết bị ẩn danh',
            text: msg.text,
            receivedAt: Date.now()
          });
          client.send({ type: 'text-ack', to: msg.from, id: msg.id });
          break;
        }
        case 'text-ack': {
          showToast('Đối phương đã nhận được văn bản!');
          break;
        }
        case 'error': {
          showToast(msg.message);
          break;
        }
      }
    });

    client.connect();

    return () => {
      unsubStatus();
      unsubMsg();
      for (const s of sessionsRef.current.values()) {
        s.rtc?.cancel();
        s.abortController?.abort();
      }
      sessionsRef.current.clear();
      client.dispose();
    };
    // Run signaling setup once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveDeviceName = () => {
    const clean = saveDeviceName(nameDraft);
    setDeviceName(clean);
    setNameDraft(clean);
    setEditingName(false);
    signalingRef.current?.updateProfile({ displayName: clean });
  };

  const handleSendFilesToPeer = (peer: PeerInfo, files: File[]) => {
    const signaling = signalingRef.current;
    if (!signaling || !connected) {
      showToast('Chưa kết nối tới server tín hiệu');
      return;
    }

    const transferId = generateId(12);
    const meta: FileMeta[] = files.map((f) => ({
      name: f.name,
      size: f.size,
      type: f.type || 'application/octet-stream'
    }));
    const totalBytes = meta.reduce((sum, f) => sum + f.size, 0);
    const initialTransport: ActiveTransport = transportMode === 'relay' ? 'relay' : 'webrtc';

    sessionsRef.current.set(transferId, {
      mode: initialTransport,
      files,
      peerId: peer.id,
      direction: 'send'
    });

    setTransfers((prev) => [
      {
        id: transferId,
        peerId: peer.id,
        peerName: peer.displayName,
        direction: 'send',
        files: meta,
        totalBytes,
        transferredBytes: 0,
        speedBps: 0,
        currentFileIndex: 0,
        status: 'waiting',
        transport: initialTransport,
        downloadLinks: [],
        createdAt: Date.now()
      },
      ...prev
    ]);

    signaling.send({
      type: 'transfer-offer',
      to: peer.id,
      transferId,
      files: meta,
      preferredTransport: transportMode
    });
  };

  const handleAcceptOffer = (offer: IncomingOffer) => {
    setIncomingOffers((prev) => prev.filter((o) => o.transferId !== offer.transferId));

    const chosenTransport: ActiveTransport =
      transportMode === 'relay' || offer.preferredTransport === 'relay' ? 'relay' : 'webrtc';

    sessionsRef.current.set(offer.transferId, {
      mode: chosenTransport,
      meta: offer.files,
      peerId: offer.from,
      direction: 'receive'
    });

    setTransfers((prev) => [
      {
        id: offer.transferId,
        peerId: offer.from,
        peerName: offer.peerName,
        direction: 'receive',
        files: offer.files,
        totalBytes: offer.totalBytes,
        transferredBytes: 0,
        speedBps: 0,
        currentFileIndex: 0,
        status: 'connecting',
        transport: chosenTransport,
        downloadLinks: [],
        createdAt: Date.now()
      },
      ...prev
    ]);

    signalingRef.current?.send({
      type: 'transfer-accept',
      to: offer.from,
      transferId: offer.transferId,
      transport: chosenTransport
    });

    if (chosenTransport === 'relay') {
      void startReceiverRelay(offer.transferId, offer.files);
    }
  };

  const handleRejectOffer = (offer: IncomingOffer) => {
    setIncomingOffers((prev) => prev.filter((o) => o.transferId !== offer.transferId));
    signalingRef.current?.send({
      type: 'transfer-reject',
      to: offer.from,
      transferId: offer.transferId
    });
  };

  const handleCancelTransfer = (transferId: string) => {
    const session = sessionsRef.current.get(transferId);
    if (session) {
      session.rtc?.cancel();
      session.abortController?.abort();
      signalingRef.current?.send({
        type: 'transfer-cancel',
        to: session.peerId,
        transferId
      });
      sessionsRef.current.delete(transferId);
    }
    updateTransfer(transferId, { status: 'cancelled' });
  };

  const handleClearFinished = () => {
    setTransfers((prev) =>
      prev.filter(
        (t) => t.status === 'waiting' || t.status === 'connecting' || t.status === 'transferring'
      )
    );
  };

  const handleSendText = (peer: PeerInfo, text: string) => {
    const id = generateId(8);
    const sent = signalingRef.current?.send({
      type: 'text-offer',
      to: peer.id,
      id,
      text
    });
    if (sent) {
      showToast(`Đã gửi văn bản tới ${peer.displayName}`);
    }
  };

  const handleJoinRoom = (roomCode: string) => {
    signalingRef.current?.joinRoom(roomCode);
    setCustomRoom(roomCode);
    const url = new URL(window.location.href);
    url.searchParams.set('room', roomCode);
    window.history.replaceState({}, '', url.toString());
  };

  const handleLeaveRoom = () => {
    signalingRef.current?.leaveRoom();
    setCustomRoom(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-logo">
            <Radio size={20} />
          </div>
          <div>
            <h1>Files Connect</h1>
            <span className="brand-tagline">Chia sẻ file & văn bản tức thì</span>
          </div>
        </div>

        <div className="topbar-controls">
          <div className="status-pill" title={connected ? 'Đã kết nối' : 'Mất kết nối'}>
            <span className={`status-dot ${connected ? 'status-dot--ok' : 'status-dot--off'}`} />
            {editingName ? (
              <form
                className="name-edit-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSaveDeviceName();
                }}
              >
                <input
                  type="text"
                  className="name-input"
                  value={nameDraft}
                  maxLength={40}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={handleSaveDeviceName}
                  autoFocus
                />
                <button type="submit" className="icon-btn icon-btn--xs" aria-label="Lưu tên">
                  <Check size={13} />
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="name-display-btn"
                onClick={() => {
                  setNameDraft(deviceName);
                  setEditingName(true);
                }}
                title="Đổi tên thiết bị"
              >
                <span>{deviceName}</span>
                <Pencil size={12} />
              </button>
            )}
          </div>

          <div className="mode-toggle" title="Chế độ truyền tải">
            <Zap size={14} />
            <select
              value={transportMode}
              onChange={(e) => setTransportMode(e.target.value as TransportMode)}
              aria-label="Chế độ truyền tải"
            >
              <option value="auto">Tự động (WebRTC → LAN)</option>
              <option value="relay">LAN Direct (Tối đa Wi-Fi)</option>
            </select>
          </div>

          <button type="button" className="btn btn-primary" onClick={() => setQrOpen(true)}>
            <QrCode size={17} />
            <span>QR / Kết nối</span>
          </button>
        </div>
      </header>

      <main className="main-content">
        <RadarStage
          peers={peers}
          connected={connected}
          activeRoomLabel={customRoom ?? 'LAN'}
          isCustomRoom={Boolean(customRoom)}
          onSendFilesToPeer={handleSendFilesToPeer}
          onOpenTextModal={(peer) => setTextTargetPeer(peer)}
          onOpenQrModal={() => setQrOpen(true)}
        />
      </main>

      <TransferList
        transfers={transfers}
        onCancel={handleCancelTransfer}
        onClearFinished={handleClearFinished}
      />

      <QrPairModal
        open={qrOpen}
        customRoom={customRoom}
        onClose={() => setQrOpen(false)}
        onJoinRoom={handleJoinRoom}
        onLeaveRoom={handleLeaveRoom}
      />

      <IncomingFileModal
        offer={incomingOffers[0] ?? null}
        onAccept={handleAcceptOffer}
        onReject={handleRejectOffer}
      />

      <IncomingTextModal
        incomingText={incomingText}
        onClose={() => setIncomingText(null)}
      />

      <SendTextModal
        peer={textTargetPeer}
        onClose={() => setTextTargetPeer(null)}
        onSend={handleSendText}
      />

      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
}
