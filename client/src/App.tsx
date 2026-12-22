import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Hash, Moon, QrCode, Sun, UploadCloud, Volume2, VolumeX } from 'lucide-react';
import { ConfirmLeaveRoomModal } from './components/ConfirmLeaveRoomModal';
import { IncomingFileModal, IncomingTextModal, SendTextModal } from './components/IncomingModal';
import { QrPairModal } from './components/QrPairModal';
import { RadarStage } from './components/RadarStage';
import { RoomPairModal } from './components/RoomPairModal';
import { TransferList } from './components/TransferList';
import { receiveFilesViaRelay, sendFilesViaRelay } from './services/relayTransfer';
import { cleanupStaleOpfsFiles, deleteOpfsTempFile } from './services/opfsStorage';
import { SignalingClient } from './services/signalingClient';
import {
  hasTurnConfigured,
  type PartialTransferCheckpoint,
  prefetchIceServers,
  type SendResumeOptions,
  WebRtcFallbackError,
  WebRtcInterruptedError,
  WebRtcTransferSession
} from './services/webrtcTransfer';
import type {
  ActiveTransport,
  DownloadedFileLink,
  FileMeta,
  IncomingOffer,
  IncomingText,
  PeerInfo,
  ServerInfo,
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
import { isValidRoomName, normalizeRoomName } from './utils/format';
import {
  isSoundEnabled,
  playCompleteChime,
  playIncomingChime,
  playSendChime,
  setSoundEnabled
} from './utils/sound';

type ThemeMode = 'light' | 'dark';

const THEME_STORAGE_KEY = 'files_connect_theme';
const AUTO_ACCEPT_STORAGE_KEY = 'files_connect_auto_accept';
const ROOM_SESSION_KEY = 'files_connect_room';
const RESUME_GRACE_MS = 180_000;
const RESUME_RETRY_INTERVAL_MS = 4500;

interface ActiveSessionHandle {
  mode: ActiveTransport;
  rtc?: WebRtcTransferSession;
  abortController?: AbortController;
  files?: File[];
  meta?: FileMeta[];
  peerId: string;
  direction: 'send' | 'receive';
  started?: boolean;
  fallbackTriggered?: boolean;
  paused?: boolean;
  resuming?: boolean;
  checkpoint?: PartialTransferCheckpoint;
  resumeExpiryTimer?: number;
  resumeRetryTimer?: number;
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

function getInitialAutoAccept(): boolean {
  try {
    return localStorage.getItem(AUTO_ACCEPT_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export default function App() {
  const profile = useMemo(() => detectDeviceProfile(), []);
  const initialRoom = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get('room');
    const normalizedUrl = fromUrl ? normalizeRoomName(fromUrl) : '';
    if (isValidRoomName(normalizedUrl)) {
      try {
        sessionStorage.setItem(ROOM_SESSION_KEY, normalizedUrl);
      } catch {
        // ignore
      }
      return normalizedUrl;
    }
    try {
      const saved = sessionStorage.getItem(ROOM_SESSION_KEY);
      const normalizedSaved = saved ? normalizeRoomName(saved) : '';
      if (isValidRoomName(normalizedSaved)) {
        return normalizedSaved;
      }
    } catch {
      // ignore
    }
    return null;
  }, []);

  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [soundOn, setSoundOn] = useState<boolean>(isSoundEnabled);
  const [autoAccept, setAutoAccept] = useState<boolean>(getInitialAutoAccept);
  const [deviceName, setDeviceName] = useState<string>(() => getStoredDeviceName(profile.os));
  const [connected, setConnected] = useState(false);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [customRoom, setCustomRoom] = useState<string | null>(initialRoom);
  const [transportMode, setTransportMode] = useState<TransportMode>('auto');
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [deploymentMode, setDeploymentMode] = useState<'local' | 'vercel'>('local');
  const [maxRelayFileBytes, setMaxRelayFileBytes] = useState<number | null>(null);

  const [qrOpen, setQrOpen] = useState(false);
  const [roomOpen, setRoomOpen] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [creatingAutoRoom, setCreatingAutoRoom] = useState(false);
  const [textTargetPeers, setTextTargetPeers] = useState<PeerInfo[]>([]);
  const [textPrefill, setTextPrefill] = useState<string>('');
  const [incomingOffers, setIncomingOffers] = useState<IncomingOffer[]>([]);
  const [incomingText, setIncomingText] = useState<IncomingText | null>(null);
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [globalDragActive, setGlobalDragActive] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const signalingRef = useRef<SignalingClient | null>(null);
  const sessionsRef = useRef<Map<string, ActiveSessionHandle>>(new Map());
  const peersRef = useRef<PeerInfo[]>([]);
  const transportModeRef = useRef<TransportMode>(transportMode);
  const deploymentModeRef = useRef<'local' | 'vercel'>(deploymentMode);
  const maxRelayFileBytesRef = useRef<number | null>(maxRelayFileBytes);
  const autoAcceptRef = useRef<boolean>(autoAccept);
  const transfersRef = useRef<TransferItem[]>(transfers);
  const dragDepthRef = useRef(0);
  const manualScanPendingRef = useRef(false);
  const scanTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autoRoomPendingRef = useRef(false);
  const autoRoomTimerRef = useRef<number | null>(null);

  peersRef.current = peers;
  transportModeRef.current = transportMode;
  deploymentModeRef.current = deploymentMode;
  maxRelayFileBytesRef.current = maxRelayFileBytes;
  autoAcceptRef.current = autoAccept;
  transfersRef.current = transfers;

  useEffect(() => {
    void prefetchIceServers();
    void cleanupStaleOpfsFiles();
    fetch('/api/info')
      .then((res) => res.json() as Promise<ServerInfo>)
      .then((info) => {
        setServerInfo(info);
        if (info.deploymentMode === 'vercel' || info.deploymentMode === 'local') {
          setDeploymentMode(info.deploymentMode);
        }
        setMaxRelayFileBytes(info.maxRelayFileBytes ?? null);
      })
      .catch(() => {
        // ignore startup info fetch error
      });
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    setSoundEnabled(soundOn);
  }, [soundOn]);

  useEffect(() => {
    try {
      localStorage.setItem(AUTO_ACCEPT_STORAGE_KEY, autoAccept ? 'true' : 'false');
    } catch {
      // ignore storage errors
    }
  }, [autoAccept]);

  // Screen Wake Lock while any transfer is active so phones don't sleep mid-transfer
  const hasActiveTransfer = useMemo(
    () =>
      transfers.some(
        (t) => t.status === 'waiting' || t.status === 'connecting' || t.status === 'transferring'
      ),
    [transfers]
  );

  useEffect(() => {
    if (!hasActiveTransfer) return;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (!nav.wakeLock) return;

    let sentinel: { release: () => Promise<void> } | null = null;
    let active = true;

    const acquireWakeLock = () => {
      if (!active || document.visibilityState !== 'visible' || sentinel) return;
      nav.wakeLock
        ?.request('screen')
        .then((s) => {
          if (!active) {
            void s.release().catch(() => {});
            return;
          }
          sentinel = s;
        })
        .catch(() => {
          // WakeLock not supported or denied
        });
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        sentinel = null;
        acquireWakeLock();
      }
    };

    acquireWakeLock();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => {});
      }
    };
  }, [hasActiveTransfer]);

  // Revoke retained blob URLs & timers on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      for (const item of transfersRef.current) {
        for (const dl of item.downloadLinks) {
          if (dl.url.startsWith('blob:')) {
            URL.revokeObjectURL(dl.url);
          }
          if (dl.opfsFileName) {
            void deleteOpfsTempFile(dl.opfsFileName);
          }
        }
      }
    };
  }, []);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 3200);
  }, []);

  const syncRoomPersistence = useCallback((room: string | null) => {
    try {
      if (room) {
        sessionStorage.setItem(ROOM_SESSION_KEY, room);
      } else {
        sessionStorage.removeItem(ROOM_SESSION_KEY);
      }
    } catch {
      // ignore storage errors
    }
    const url = new URL(window.location.href);
    if (room) {
      url.searchParams.set('room', room);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  }, []);

  const clearAutoRoomPending = useCallback(() => {
    autoRoomPendingRef.current = false;
    setCreatingAutoRoom(false);
    if (autoRoomTimerRef.current !== null) {
      window.clearTimeout(autoRoomTimerRef.current);
      autoRoomTimerRef.current = null;
    }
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

      const limit = maxRelayFileBytesRef.current;
      if (deploymentModeRef.current === 'vercel' && limit !== null && files.some((f) => f.size > limit)) {
        const msg =
          'Tệp > 4 MB trên Vercel cần kết nối P2P trực tiếp (WebRTC). Hãy thử lại hoặc kiểm tra tường lửa/VPN.';
        updateTransfer(transferId, { status: 'error', errorMessage: msg });
        showToast(msg);
        signalingRef.current?.send({
          type: 'transfer-cancel',
          to: session.peerId,
          transferId
        });
        sessionsRef.current.delete(transferId);
        return;
      }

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
          speedBps: 0,
          completedAt: Date.now()
        });
        playCompleteChime();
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
    [showToast, updateTransfer]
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
          speedBps: 0,
          completedAt: Date.now()
        });
        playCompleteChime();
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

  const clearSessionTimers = useCallback((session: ActiveSessionHandle) => {
    if (session.resumeExpiryTimer !== undefined) {
      window.clearTimeout(session.resumeExpiryTimer);
      session.resumeExpiryTimer = undefined;
    }
    if (session.resumeRetryTimer !== undefined) {
      window.clearInterval(session.resumeRetryTimer);
      session.resumeRetryTimer = undefined;
    }
  }, []);

  const cleanupSessionCheckpoint = useCallback((session: ActiveSessionHandle) => {
    if (session.checkpoint?.opfsFileName) {
      void deleteOpfsTempFile(session.checkpoint.opfsFileName);
    }
    session.checkpoint = undefined;
  }, []);

  const armResumeExpiry = useCallback(
    (transferId: string, session: ActiveSessionHandle) => {
      if (session.resumeExpiryTimer !== undefined) return;
      session.resumeExpiryTimer = window.setTimeout(() => {
        session.resumeExpiryTimer = undefined;
        const current = sessionsRef.current.get(transferId);
        if (!current || !current.paused) return;
        clearSessionTimers(current);
        cleanupSessionCheckpoint(current);
        sessionsRef.current.delete(transferId);
        updateTransfer(transferId, {
          status: 'error',
          speedBps: 0,
          errorMessage: 'Hết thời gian chờ nối lại (3 phút)'
        });
      }, RESUME_GRACE_MS);
    },
    [cleanupSessionCheckpoint, clearSessionTimers, updateTransfer]
  );

  const triggerResumeRequest = useCallback((transferId: string) => {
    const session = sessionsRef.current.get(transferId);
    const signaling = signalingRef.current;
    if (!session || !signaling || session.direction !== 'send' || !session.paused || session.resuming) {
      return false;
    }
    return signaling.send({
      type: 'transfer-resume-request',
      to: session.peerId,
      transferId
    });
  }, []);

  const scheduleSenderResumeRetry = useCallback(
    (transferId: string, session: ActiveSessionHandle) => {
      if (session.resumeRetryTimer !== undefined) return;
      session.resumeRetryTimer = window.setInterval(() => {
        const current = sessionsRef.current.get(transferId);
        if (!current || !current.paused || current.resuming) return;
        const peer = peersRef.current.find((p) => p.id === current.peerId);
        if (peer && peer.status !== 'away') {
          triggerResumeRequest(transferId);
        }
      }, RESUME_RETRY_INTERVAL_MS);
    },
    [triggerResumeRequest]
  );

  const startSenderWebRtc = useCallback(
    async (
      transferId: string,
      peerId: string,
      files: File[],
      resumeOptions?: SendResumeOptions
    ) => {
      const signaling = signalingRef.current;
      const session = sessionsRef.current.get(transferId);
      if (!signaling || !session) return;

      const rtcTimeoutMs =
        deploymentModeRef.current === 'vercel' ? (hasTurnConfigured() ? 8500 : 6500) : 3500;
      const rtc = new WebRtcTransferSession(transferId, peerId, signaling, rtcTimeoutMs);
      session.mode = 'webrtc';
      session.rtc = rtc;
      session.paused = false;
      session.resuming = Boolean(resumeOptions);
      updateTransfer(transferId, { status: 'connecting', transport: 'webrtc' });

      try {
        await rtc.sendFiles(
          files,
          (prog) => {
            session.resuming = false;
            updateTransfer(transferId, {
              status: 'transferring',
              transferredBytes: prog.transferredBytes,
              speedBps: prog.speedBps,
              currentFileIndex: prog.currentFileIndex
            });
          },
          resumeOptions
        );
        const total = files.reduce((sum, f) => sum + f.size, 0);
        clearSessionTimers(session);
        updateTransfer(transferId, {
          status: 'completed',
          transferredBytes: total,
          speedBps: 0,
          completedAt: Date.now()
        });
        playCompleteChime();
        sessionsRef.current.delete(transferId);
      } catch (err) {
        rtc.close();
        session.rtc = undefined;

        if (
          err instanceof WebRtcInterruptedError ||
          (resumeOptions && err instanceof WebRtcFallbackError)
        ) {
          session.paused = true;
          session.resuming = false;
          updateTransfer(transferId, { status: 'paused', speedBps: 0 });
          armResumeExpiry(transferId, session);
          scheduleSenderResumeRetry(transferId, session);
          showToast('Kết nối tạm gián đoạn — sẽ tự truyền tiếp khi nối lại');
          return;
        }

        if (
          !resumeOptions &&
          err instanceof WebRtcFallbackError &&
          transportModeRef.current === 'auto'
        ) {
          clearSessionTimers(session);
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

        clearSessionTimers(session);
        const msg = err instanceof Error ? err.message : 'Lỗi kết nối WebRTC';
        if (msg.includes('cancelled')) {
          updateTransfer(transferId, { status: 'cancelled' });
        } else {
          updateTransfer(transferId, { status: 'error', errorMessage: msg });
        }
        sessionsRef.current.delete(transferId);
      }
    },
    [
      armResumeExpiry,
      clearSessionTimers,
      scheduleSenderResumeRetry,
      showToast,
      startSenderRelay,
      updateTransfer
    ]
  );

  const acceptIncomingOffer = useCallback(
    (offer: IncomingOffer) => {
      setIncomingOffers((prev) => prev.filter((o) => o.transferId !== offer.transferId));

      const chosenTransport: ActiveTransport =
        transportModeRef.current === 'relay' || offer.preferredTransport === 'relay'
          ? 'relay'
          : 'webrtc';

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
    },
    [startReceiverRelay]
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
      if (!isUp) {
        clearAutoRoomPending();
      }
    });

    const unsubMsg = client.onMessage((msg: ServerSignalMessage) => {
      switch (msg.type) {
        case 'welcome':
        case 'room-changed':
        case 'peers-sync': {
          setPeers(msg.peers);
          setCustomRoom(msg.customRoom);
          if (msg.type === 'room-changed') {
            syncRoomPersistence(msg.customRoom);
            if (autoRoomPendingRef.current) {
              clearAutoRoomPending();
              if (msg.customRoom) {
                showToast(`Đã tạo phòng ${msg.customRoom}`);
              }
            }
          }
          if (manualScanPendingRef.current && (msg.type === 'peers-sync' || msg.type === 'welcome')) {
            manualScanPendingRef.current = false;
            if (scanTimerRef.current !== null) {
              window.clearTimeout(scanTimerRef.current);
              scanTimerRef.current = null;
            }
            setIsScanning(false);
            showToast(
              msg.peers.length > 0
                ? `Đã làm mới • Tìm thấy ${msg.peers.length} thiết bị`
                : 'Đã quét lại • Chưa thấy thiết bị nào khác'
            );
          }
          if (msg.type === 'welcome' || msg.type === 'room-changed' || msg.type === 'peers-sync') {
            for (const [tid, s] of sessionsRef.current.entries()) {
              if (s.direction === 'send' && s.paused && !s.resuming) {
                const onlinePeer = msg.peers.find((p) => p.id === s.peerId && p.status !== 'away');
                if (onlinePeer) {
                  triggerResumeRequest(tid);
                }
              }
            }
          }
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
          if (msg.peer.status !== 'away') {
            for (const [tid, s] of sessionsRef.current.entries()) {
              if (s.direction === 'send' && s.paused && !s.resuming && s.peerId === msg.peer.id) {
                triggerResumeRequest(tid);
              }
            }
          }
          break;
        }
        case 'peer-left': {
          setPeers((prev) => prev.filter((p) => p.id !== msg.peerId));
          setIncomingOffers((prev) => prev.filter((o) => o.from !== msg.peerId));

          const staleIds: string[] = [];
          for (const [tid, s] of sessionsRef.current.entries()) {
            if (s.peerId === msg.peerId) {
              const currentItem = transfersRef.current.find((t) => t.id === tid);
              if (
                currentItem?.status === 'waiting' ||
                currentItem?.status === 'connecting' ||
                currentItem?.status === 'paused'
              ) {
                staleIds.push(tid);
              }
            }
          }
          for (const tid of staleIds) {
            const staleSession = sessionsRef.current.get(tid);
            if (staleSession) {
              clearSessionTimers(staleSession);
              staleSession.rtc?.cancel();
              staleSession.abortController?.abort();
              cleanupSessionCheckpoint(staleSession);
              sessionsRef.current.delete(tid);
            }
            updateTransfer(tid, {
              status: 'error',
              errorMessage: 'Thiết bị đối tác đã ngắt kết nối'
            });
          }
          break;
        }
        case 'transfer-offer': {
          if (!Array.isArray(msg.files) || msg.files.length === 0) break;
          const sender = peersRef.current.find((p) => p.id === msg.from);
          const totalBytes = msg.files.reduce((sum, f) => sum + f.size, 0);
          const offer: IncomingOffer = {
            transferId: msg.transferId,
            from: msg.from,
            peerName: sender?.displayName ?? 'Thiết bị ẩn danh',
            files: msg.files,
            totalBytes,
            preferredTransport: msg.preferredTransport
          };

          playIncomingChime();

          if (autoAcceptRef.current) {
            showToast(`Đang tự động nhận ${msg.files.length} tệp từ ${offer.peerName}`);
            acceptIncomingOffer(offer);
          } else {
            setIncomingOffers((prev) => [...prev, offer]);
          }
          break;
        }
        case 'transfer-accept': {
          const session = sessionsRef.current.get(msg.transferId);
          if (!session || session.direction !== 'send' || !session.files || session.started) break;
          session.started = true;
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
            clearSessionTimers(session);
            session.rtc?.cancel();
            session.abortController?.abort();
            cleanupSessionCheckpoint(session);
            sessionsRef.current.delete(msg.transferId);
            updateTransfer(msg.transferId, { status: 'cancelled' });
          }
          setIncomingOffers((prev) => prev.filter((o) => o.transferId !== msg.transferId));
          break;
        }
        case 'transfer-resume-request': {
          const session = sessionsRef.current.get(msg.transferId);
          if (!session || session.direction !== 'receive' || !session.paused || !session.checkpoint) {
            client.send({
              type: 'transfer-cancel',
              to: msg.from,
              transferId: msg.transferId
            });
            break;
          }
          if (session.resuming) break;
          session.resuming = true;
          clearSessionTimers(session);
          updateTransfer(msg.transferId, { status: 'connecting', speedBps: 0 });
          client.send({
            type: 'transfer-resume-ready',
            to: msg.from,
            transferId: msg.transferId,
            resumeIndex: session.checkpoint.currentFileIndex,
            resumeOffset: session.checkpoint.currentFileOffset
          });
          break;
        }
        case 'transfer-resume-ready': {
          const session = sessionsRef.current.get(msg.transferId);
          if (
            !session ||
            session.direction !== 'send' ||
            !session.files ||
            !session.paused ||
            session.resuming
          ) {
            break;
          }
          clearSessionTimers(session);
          session.paused = false;
          session.resuming = true;
          showToast('Đã kết nối lại — đang truyền tiếp tệp');
          void startSenderWebRtc(msg.transferId, msg.from, session.files, {
            startFileIndex: msg.resumeIndex,
            startFileOffset: msg.resumeOffset
          });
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
          if (!session || session.direction !== 'receive' || !session.meta || session.rtc) break;
          const resumeCheckpoint = session.paused ? session.checkpoint : undefined;
          if (resumeCheckpoint) {
            session.paused = false;
            session.resuming = false;
            session.checkpoint = undefined;
            clearSessionTimers(session);
          }
          const rtcTimeoutMs =
            deploymentModeRef.current === 'vercel' ? (hasTurnConfigured() ? 8500 : 6500) : 3500;
          const rtc = new WebRtcTransferSession(msg.transferId, msg.from, client, rtcTimeoutMs);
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
              (link) => appendDownloadLink(msg.transferId, link),
              resumeCheckpoint
            )
            .then(() => {
              if (!session.fallbackTriggered) {
                clearSessionTimers(session);
                const total = session.meta?.reduce((sum, f) => sum + f.size, 0) ?? 0;
                updateTransfer(msg.transferId, {
                  status: 'completed',
                  transferredBytes: total,
                  speedBps: 0,
                  completedAt: Date.now()
                });
                playCompleteChime();
                sessionsRef.current.delete(msg.transferId);
              }
            })
            .catch((err) => {
              session.rtc = undefined;
              if (session.fallbackTriggered) return;

              if (err instanceof WebRtcInterruptedError) {
                session.paused = true;
                session.resuming = false;
                session.checkpoint = err.checkpoint;

                let pausedBytes = 0;
                if (err.checkpoint && session.meta) {
                  for (const idx of err.checkpoint.completedFileIndices) {
                    pausedBytes += session.meta[idx]?.size ?? 0;
                  }
                  pausedBytes += err.checkpoint.currentFileOffset;
                }

                updateTransfer(msg.transferId, {
                  status: 'paused',
                  speedBps: 0,
                  ...(pausedBytes > 0 ? { transferredBytes: pausedBytes } : {})
                });
                armResumeExpiry(msg.transferId, session);
                showToast('Kết nối tạm gián đoạn — đã giữ tiến độ để truyền tiếp');
                return;
              }

              if (err instanceof WebRtcFallbackError) return;
              clearSessionTimers(session);
              cleanupSessionCheckpoint(session);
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
          playIncomingChime();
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
        case 'signal-queued': {
          showToast('Thiết bị đang tạm ẩn — sẽ nhận ngay khi quay lại tab');
          break;
        }
        case 'error': {
          if (autoRoomPendingRef.current) {
            clearAutoRoomPending();
          }
          showToast(msg.message);
          break;
        }
      }
    });

    client.connect();

    return () => {
      unsubStatus();
      unsubMsg();
      if (scanTimerRef.current !== null) {
        window.clearTimeout(scanTimerRef.current);
      }
      if (autoRoomTimerRef.current !== null) {
        window.clearTimeout(autoRoomTimerRef.current);
        autoRoomTimerRef.current = null;
      }
      for (const s of sessionsRef.current.values()) {
        clearSessionTimers(s);
        s.rtc?.cancel();
        s.abortController?.abort();
        cleanupSessionCheckpoint(s);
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

  const sendFilesToSinglePeer = useCallback(
    (peer: PeerInfo, files: File[]) => {
      const signaling = signalingRef.current;
      if (!signaling || !connected) return false;

      const transferId = generateId(12);
      const meta: FileMeta[] = files.map((f) => ({
        name: f.name,
        size: f.size,
        type: f.type || 'application/octet-stream'
      }));
      const totalBytes = meta.reduce((sum, f) => sum + f.size, 0);
      const initialTransport: ActiveTransport =
        transportModeRef.current === 'relay' ? 'relay' : 'webrtc';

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
        preferredTransport: transportModeRef.current
      });
      return true;
    },
    [connected]
  );

  const handleSendFilesToPeers = useCallback(
    (targetPeers: PeerInfo[], files: File[]) => {
      if (!connected) {
        showToast('Chưa kết nối tới máy chủ tín hiệu');
        return;
      }
      if (targetPeers.length === 0 || files.length === 0) return;

      let sentAny = false;
      for (const peer of targetPeers) {
        if (sendFilesToSinglePeer(peer, files)) {
          sentAny = true;
        }
      }

      if (sentAny) {
        playSendChime();
        if (targetPeers.length > 1) {
          showToast(`Đang gửi tới ${targetPeers.length} thiết bị`);
        }
      }
    },
    [connected, sendFilesToSinglePeer, showToast]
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
        handleSendFilesToPeers([peersRef.current[0]], dropped);
      } else {
        setStagedFiles((prev) => [...prev, ...dropped]);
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
  }, [handleSendFilesToPeers, showToast]);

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
          handleSendFilesToPeers([peersRef.current[0]], pastedFiles);
        } else {
          setStagedFiles((prev) => [...prev, ...pastedFiles]);
          showToast('Đã dán tệp — chạm vào thiết bị để gửi');
        }
        return;
      }

      const pastedText = e.clipboardData?.getData('text/plain')?.trim();
      if (pastedText && peersRef.current.length === 1) {
        e.preventDefault();
        setTextPrefill(pastedText);
        setTextTargetPeers([peersRef.current[0]]);
      }
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleSendFilesToPeers, showToast]);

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
      clearSessionTimers(session);
      session.rtc?.cancel();
      session.abortController?.abort();
      cleanupSessionCheckpoint(session);
      signalingRef.current?.send({
        type: 'transfer-cancel',
        to: session.peerId,
        transferId
      });
      sessionsRef.current.delete(transferId);
    }
    updateTransfer(transferId, { status: 'cancelled' });
  };

  const handleManualResume = (transferId: string) => {
    const session = sessionsRef.current.get(transferId);
    if (!session || session.direction !== 'send' || !session.paused) return;
    session.resuming = false;
    if (triggerResumeRequest(transferId)) {
      showToast('Đang thử truyền tiếp...');
    } else {
      showToast('Chưa kết nối lại được với thiết bị nhận');
    }
  };

  const handleDismissTransfer = (transferId: string) => {
    setTransfers((prev) => {
      const target = prev.find((t) => t.id === transferId);
      if (target) {
        for (const dl of target.downloadLinks) {
          if (dl.url.startsWith('blob:')) {
            URL.revokeObjectURL(dl.url);
          }
          if (dl.opfsFileName) {
            void deleteOpfsTempFile(dl.opfsFileName);
          }
        }
      }
      return prev.filter((t) => t.id !== transferId);
    });
  };

  const handleClearFinished = () => {
    setTransfers((prev) => {
      const keep: TransferItem[] = [];
      for (const item of prev) {
        const isActive =
          item.status === 'waiting' ||
          item.status === 'connecting' ||
          item.status === 'transferring' ||
          item.status === 'paused';
        if (isActive) {
          keep.push(item);
        } else {
          for (const dl of item.downloadLinks) {
            if (dl.url.startsWith('blob:')) {
              URL.revokeObjectURL(dl.url);
            }
            if (dl.opfsFileName) {
              void deleteOpfsTempFile(dl.opfsFileName);
            }
          }
        }
      }
      return keep;
    });
  };

  const handleSendTextToPeers = (targetPeers: PeerInfo[], text: string) => {
    let sentCount = 0;
    for (const peer of targetPeers) {
      const id = generateId(8);
      if (
        signalingRef.current?.send({
          type: 'text-offer',
          to: peer.id,
          id,
          text
        })
      ) {
        sentCount += 1;
      }
    }
    if (sentCount > 0) {
      playSendChime();
      showToast(
        sentCount === 1
          ? `Đã gửi tới ${targetPeers[0].displayName}`
          : `Đã gửi văn bản tới ${sentCount} thiết bị`
      );
    }
  };

  const handleJoinRoom = (roomCode: string) => {
    const normalized = normalizeRoomName(roomCode);
    if (!isValidRoomName(normalized)) {
      showToast('Tên phòng cần 2–24 ký tự (chữ, số, - hoặc _)');
      return;
    }
    clearAutoRoomPending();
    signalingRef.current?.joinRoom(normalized);
    setCustomRoom(normalized);
    syncRoomPersistence(normalized);
    showToast(`Đã vào phòng ${normalized}`);
  };

  const handleCreateAutoRoom = () => {
    if (autoRoomPendingRef.current) return;
    const sent = signalingRef.current?.createAutoRoom() ?? false;
    if (!sent) {
      showToast('Chưa kết nối tới máy chủ tín hiệu');
      return;
    }
    autoRoomPendingRef.current = true;
    setCreatingAutoRoom(true);
    if (autoRoomTimerRef.current !== null) {
      window.clearTimeout(autoRoomTimerRef.current);
    }
    autoRoomTimerRef.current = window.setTimeout(() => {
      autoRoomTimerRef.current = null;
      autoRoomPendingRef.current = false;
      setCreatingAutoRoom(false);
      showToast('Không thể tạo phòng lúc này, vui lòng thử lại');
    }, 5000);
  };

  const handleLeaveRoom = () => {
    clearAutoRoomPending();
    signalingRef.current?.leaveRoom();
    setCustomRoom(null);
    syncRoomPersistence(null);
    showToast('Đã rời phòng • Quay về mạng Wi-Fi chung');
  };

  const handleRequestLeaveRoom = () => {
    if (!customRoom) return;
    setLeaveConfirmOpen(true);
  };

  const handleConfirmLeaveRoom = () => {
    setLeaveConfirmOpen(false);
    setRoomOpen(false);
    handleLeaveRoom();
  };

  const handleManualRescan = useCallback(() => {
    setIsScanning(true);
    manualScanPendingRef.current = true;
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
    }
    scanTimerRef.current = window.setTimeout(() => {
      scanTimerRef.current = null;
      setIsScanning(false);
    }, 900);
    signalingRef.current?.rescan();
  }, []);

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
                {deploymentMode === 'vercel' ? 'P2P (Không giới hạn)' : 'Tự động (P2P)'}
              </button>
              <button
                type="button"
                className={`segmented-btn ${transportMode === 'relay' ? 'segmented-btn--active' : ''}`}
                onClick={() => setTransportMode('relay')}
              >
                {deploymentMode === 'vercel' ? 'Relay (≤ 4 MB)' : 'LAN Direct'}
              </button>
            </div>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className="icon-pill-btn"
              onClick={() => setSoundOn((prev) => !prev)}
              aria-label={soundOn ? 'Tắt âm thông báo' : 'Bật âm thông báo'}
              title={soundOn ? 'Đang bật âm' : 'Đang tắt âm'}
            >
              {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </button>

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
              className={`btn room-cta-btn ${customRoom ? 'room-cta-btn--active' : 'btn-secondary'}`}
              onClick={() => {
                setQrOpen(false);
                setRoomOpen(true);
              }}
              aria-label={
                customRoom
                  ? `Đang trong phòng ${customRoom} — quản lý phòng`
                  : 'Nhập hoặc tạo mã phòng'
              }
              title={
                customRoom
                  ? `Đang trong phòng ${customRoom} — bấm để quản lý`
                  : 'Tạo tên phòng hoặc nhập mã phòng'
              }
            >
              {customRoom ? (
                <>
                  <span className="room-live-dot room-live-dot--sm" aria-hidden="true" />
                  <span className="room-cta-code tabular-nums">{customRoom}</span>
                </>
              ) : (
                <>
                  <Hash size={15} />
                  <span className="btn-label-full">Nhập phòng</span>
                  <span className="btn-label-short">Phòng</span>
                </>
              )}
            </button>

            <button
              type="button"
              className="btn btn-primary qr-cta-btn"
              onClick={() => {
                setRoomOpen(false);
                setQrOpen(true);
              }}
              aria-label="Quét mã QR để kết nối"
              title="Hiển thị mã QR để quét kết nối"
            >
              <QrCode size={15} />
              <span className="btn-label-full">Mã QR</span>
              <span className="btn-label-short">QR</span>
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
          deploymentMode={deploymentMode}
          autoAccept={autoAccept}
          isScanning={isScanning}
          onRescan={handleManualRescan}
          onChangeTransportMode={setTransportMode}
          onToggleAutoAccept={() => {
            setAutoAccept((prev) => {
              const next = !prev;
              showToast(
                next
                  ? 'Đã bật Tự động nhận tệp'
                  : 'Đã tắt Tự động nhận (hỏi trước khi lưu)'
              );
              return next;
            });
          }}
          onRenameDevice={handleRenameDevice}
          onSendFilesToPeers={handleSendFilesToPeers}
          onStageFiles={(newFiles) => {
            setStagedFiles((prev) => [...prev, ...newFiles]);
            showToast(`Đã thêm ${newFiles.length} tệp — chạm thiết bị để gửi`);
          }}
          onRemoveStagedFile={(idx) => {
            setStagedFiles((prev) => prev.filter((_, i) => i !== idx));
          }}
          onClearStagedFiles={() => setStagedFiles([])}
          onOpenTextModal={(targetPeers) => {
            setTextPrefill('');
            setTextTargetPeers(targetPeers);
          }}
          onOpenQrModal={() => {
            setRoomOpen(false);
            setQrOpen(true);
          }}
          onOpenRoomModal={() => {
            setQrOpen(false);
            setRoomOpen(true);
          }}
          onLeaveRoom={handleRequestLeaveRoom}
        />

        <footer className="app-footer" aria-label="Thông tin phiên bản và tác giả">
          <div className="app-footer-inner">
            <span className="author-chip" title="Tác giả: CD">
              <svg
                className="author-icon"
                viewBox="0 0 24 24"
                width="22"
                height="22"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient
                    id="cd-author-grad"
                    x1="0"
                    y1="0"
                    x2="24"
                    y2="24"
                    gradientUnits="userSpaceOnUse"
                  >
                    <stop offset="0%" stopColor="#4285F4" />
                    <stop offset="52%" stopColor="#7B61FF" />
                    <stop offset="100%" stopColor="#D96570" />
                  </linearGradient>
                </defs>
                <rect width="24" height="24" rx="7" fill="url(#cd-author-grad)" />
                <text
                  x="12"
                  y="15.5"
                  textAnchor="middle"
                  fill="#ffffff"
                  fontSize="10.5"
                  fontWeight="800"
                  fontFamily="-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"
                  letterSpacing="-0.3"
                >
                  CD
                </text>
              </svg>
              <span className="author-name">© 2026 Designed by CD</span>
            </span>
            <span className="footer-sep" aria-hidden="true">
              •
            </span>
            <span className="version-badge" title={`Phiên bản ${__APP_VERSION__}`}>
              {__APP_VERSION__}
            </span>
          </div>
        </footer>
      </main>

      <TransferList
        transfers={transfers}
        onCancel={handleCancelTransfer}
        onResume={handleManualResume}
        onDismissItem={handleDismissTransfer}
        onClearFinished={handleClearFinished}
      />

      <QrPairModal
        open={qrOpen}
        customRoom={customRoom}
        initialServerInfo={serverInfo}
        onClose={() => setQrOpen(false)}
        onOpenRoom={() => {
          setQrOpen(false);
          setRoomOpen(true);
        }}
      />

      <RoomPairModal
        open={roomOpen}
        customRoom={customRoom}
        disableEscape={leaveConfirmOpen}
        creatingAutoRoom={creatingAutoRoom}
        onClose={() => setRoomOpen(false)}
        onJoinRoom={handleJoinRoom}
        onCreateAutoRoom={handleCreateAutoRoom}
        onLeaveRoom={handleRequestLeaveRoom}
        onOpenQr={() => {
          setRoomOpen(false);
          setQrOpen(true);
        }}
      />

      <ConfirmLeaveRoomModal
        open={leaveConfirmOpen && Boolean(customRoom)}
        roomName={customRoom ?? ''}
        onCancel={() => setLeaveConfirmOpen(false)}
        onConfirm={handleConfirmLeaveRoom}
      />

      <IncomingFileModal
        offer={incomingOffers[0] ?? null}
        queueCount={incomingOffers.length}
        onAccept={acceptIncomingOffer}
        onReject={handleRejectOffer}
      />

      <IncomingTextModal
        incomingText={incomingText}
        onClose={() => setIncomingText(null)}
      />

      <SendTextModal
        peers={textTargetPeers}
        initialText={textPrefill}
        onClose={() => {
          setTextTargetPeers([]);
          setTextPrefill('');
        }}
        onSend={handleSendTextToPeers}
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
