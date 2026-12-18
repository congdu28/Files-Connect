import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Moon, QrCode, Sun, UploadCloud } from 'lucide-react';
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

type ThemeMode = 'light' | 'dark';

const THEME_STORAGE_KEY = 'files_connect_theme';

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

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export default function App() {
  const profile = useMemo(() => detectDeviceProfile(), []);
  const initialRoom = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const r = params.get('room');
    return r ? r.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : null;
  }, []);

  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [deviceName, setDeviceName] = useState<string>(() => getStoredDeviceName(profile.os));
  const [connected, setConnected] = useState(false);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [customRoom, setCustomRoom] = useState<string | null>(initialRoom);
  const [transportMode, setTransportMode] = useState<TransportMode>('auto');

  const [qrOpen, setQrOpen] = useState(false);
  const [textTargetPeer, setTextTargetPeer] = useState<PeerInfo | null>(null);
  const [textPrefill, setTextPrefill] = useState<string>('');
  const [incomingOffers, setIncomingOffers] = useState<IncomingOffer[]>([]);
  const [incomingText, setIncomingText] = useState<IncomingText | null>(null);
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [globalDragActive, setGlobalDragActive] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const signalingRef = useRef<SignalingClient | null>(null);
  const sessionsRef = useRef<Map<string, ActiveSessionHandle>>(new Map());
  const peersRef = useRef<PeerInfo[]>([]);
  const dragDepthRef = useRef(0);
  peersRef.current = peers;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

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
          showToast('Chuyển tự động sang LAN Direct để ổn định hơn');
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
          if (
            session &&
            session.direction === 'receive' &&
            session.meta &&
            !session.fallbackTriggered
          ) {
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
              if (err instanceof WebRtcFallbackError) return;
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
          showToast('Đối phương đã nhận văn bản');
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

  const handleRenameDevice = useCallback((rawName: string) => {
    const clean = saveDeviceName(rawName);
    setDeviceName(clean);
    signalingRef.current?.updateProfile({ displayName: clean });
  }, []);

  const handleSendFilesToPeer = useCallback(
    (peer: PeerInfo, files: File[]) => {
      const signaling = signalingRef.current;
      if (!signaling || !connected) {
        showToast('Chưa kết nối tới máy chủ tín hiệu');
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
    },
    [connected, showToast, transportMode]
  );

  // Global window drag-and-drop
  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setGlobalDragActive(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setGlobalDragActive(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      dragDepthRef.current = 0;
      setGlobalDragActive(false);
      const dropped = Array.from(e.dataTransfer?.files ?? []);
      if (dropped.length === 0) return;
      e.preventDefault();

      if (peersRef.current.length === 1) {
        handleSendFilesToPeer(peersRef.current[0], dropped);
      } else {
        setStagedFiles(dropped);
        showToast(
          peersRef.current.length > 1
            ? 'Đã chọn tệp — chạm vào thiết bị nhận'
            : 'Đã giữ tệp — mở thiết bị nhận để gửi'
        );
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);

    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleSendFilesToPeer, showToast]);

  // Global paste (Ctrl+V / Cmd+V for screenshots/files or quick text)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.isContentEditable)
      ) {
        return;
      }

      const pastedFiles = Array.from(e.clipboardData?.files ?? []);
      if (pastedFiles.length > 0) {
        e.preventDefault();
        if (peersRef.current.length === 1) {
          handleSendFilesToPeer(peersRef.current[0], pastedFiles);
        } else {
          setStagedFiles(pastedFiles);
          showToast('Đã dán tệp — chạm vào thiết bị để gửi');
        }
        return;
      }

      const pastedText = e.clipboardData?.getData('text/plain')?.trim();
      if (pastedText && peersRef.current.length === 1) {
        e.preventDefault();
        setTextPrefill(pastedText);
        setTextTargetPeer(peersRef.current[0]);
      }
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleSendFilesToPeer, showToast]);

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
        (t) =>
          t.status === 'waiting' || t.status === 'connecting' || t.status === 'transferring'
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
      showToast(`Đã gửi tới ${peer.displayName}`);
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
        <div className="topbar-inner">
          <div className="brand">
            <img src="/icon.svg" alt="" className="brand-icon" />
            <h1 className="brand-title">Files Connect</h1>
          </div>

          <div className="topbar-center">
            <div className="segmented-control" role="group" aria-label="Chế độ truyền tải">
              <button
                type="button"
                className={`segmented-btn ${transportMode === 'auto' ? 'segmented-btn--active' : ''}`}
                onClick={() => setTransportMode('auto')}
              >
                Tự động
              </button>
              <button
                type="button"
                className={`segmented-btn ${transportMode === 'relay' ? 'segmented-btn--active' : ''}`}
                onClick={() => setTransportMode('relay')}
              >
                LAN Direct
              </button>
            </div>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className="icon-pill-btn"
              onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
              aria-label={theme === 'light' ? 'Chuyển sang giao diện tối' : 'Chuyển sang giao diện sáng'}
              title={theme === 'light' ? 'Giao diện tối' : 'Giao diện sáng'}
            >
              {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
            </button>

            <button
              type="button"
              className="btn btn-primary qr-cta-btn"
              onClick={() => setQrOpen(true)}
            >
              <QrCode size={16} />
              <span>QR</span>
              {customRoom && <span className="room-dot-badge">{customRoom}</span>}
            </button>
          </div>
        </div>
      </header>

      <main className="main-content">
        <RadarStage
          peers={peers}
          transfers={transfers}
          stagedFiles={stagedFiles}
          connected={connected}
          activeRoomLabel={customRoom ?? 'LAN'}
          isCustomRoom={Boolean(customRoom)}
          deviceName={deviceName}
          deviceOs={`${profile.os} • ${profile.browser}`}
          transportMode={transportMode}
          onChangeTransportMode={setTransportMode}
          onRenameDevice={handleRenameDevice}
          onSendFilesToPeer={handleSendFilesToPeer}
          onStageFiles={(files) => {
            setStagedFiles(files);
            showToast(`Đã chọn ${files.length} tệp — chạm vào thiết bị để gửi`);
          }}
          onClearStagedFiles={() => setStagedFiles([])}
          onOpenTextModal={(peer) => {
            setTextPrefill('');
            setTextTargetPeer(peer);
          }}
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
        queueCount={incomingOffers.length}
        onAccept={handleAcceptOffer}
        onReject={handleRejectOffer}
      />

      <IncomingTextModal
        incomingText={incomingText}
        onClose={() => setIncomingText(null)}
      />

      <SendTextModal
        peer={textTargetPeer}
        initialText={textPrefill}
        onClose={() => {
          setTextTargetPeer(null);
          setTextPrefill('');
        }}
        onSend={handleSendText}
      />

      {globalDragActive && (
        <div className="global-drop-overlay" aria-hidden="true">
          <div className="global-drop-card">
            <UploadCloud size={44} strokeWidth={1.6} />
            <h3>
              {peers.length === 1
                ? `Thả để gửi ngay tới ${peers[0].displayName}`
                : peers.length > 1
                  ? 'Thả tệp để chọn thiết bị nhận'
                  : 'Thả tệp để chuẩn bị gửi'}
            </h3>
            <p>Hỗ trợ gửi nhiều tệp cùng lúc qua Wi-Fi hoặc WebRTC</p>
          </div>
        </div>
      )}

      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
}
