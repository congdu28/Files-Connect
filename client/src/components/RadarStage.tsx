import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckSquare,
  Clock,
  Copy,
  FileIcon,
  FileUp,
  Hash,
  Info,
  Laptop,
  LogOut,
  MessageSquareText,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Tablet,
  X,
  Zap
} from 'lucide-react';
import type { PeerInfo, TransferItem, TransportMode } from '../types';
import { copyToClipboard } from '../utils/device';
import { formatBytes, formatSpeed } from '../utils/format';

interface RadarStageProps {
  peers: PeerInfo[];
  transfers: TransferItem[];
  stagedFiles: File[];
  connected: boolean;
  activeRoomLabel: string;
  isCustomRoom: boolean;
  deviceName: string;
  deviceOs: string;
  transportMode: TransportMode;
  deploymentMode?: 'local' | 'vercel';
  autoAccept: boolean;
  isScanning: boolean;
  onRescan: () => void;
  onChangeTransportMode: (mode: TransportMode) => void;
  onToggleAutoAccept: () => void;
  onRenameDevice: (nextName: string) => void;
  onSendFilesToPeers: (targetPeers: PeerInfo[], files: File[]) => void;
  onStageFiles: (files: File[]) => void;
  onRemoveStagedFile: (index: number) => void;
  onClearStagedFiles: () => void;
  onOpenTextModal: (targetPeers: PeerInfo[]) => void;
  onOpenQrModal: () => void;
  onOpenRoomModal: () => void;
  onLeaveRoom: () => void;
}

const RING_RADIUS = 39;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function DeviceIcon({ type }: { type: PeerInfo['deviceType'] }) {
  if (type === 'mobile') return <Smartphone size={28} strokeWidth={1.75} />;
  if (type === 'tablet') return <Tablet size={28} strokeWidth={1.75} />;
  return <Laptop size={28} strokeWidth={1.75} />;
}

export function RadarStage({
  peers,
  transfers,
  stagedFiles,
  connected,
  activeRoomLabel,
  isCustomRoom,
  deviceName,
  deviceOs,
  transportMode,
  deploymentMode = 'local',
  autoAccept,
  isScanning,
  onRescan,
  onChangeTransportMode,
  onToggleAutoAccept,
  onRenameDevice,
  onSendFilesToPeers,
  onStageFiles,
  onRemoveStagedFile,
  onClearStagedFiles,
  onOpenTextModal,
  onOpenQrModal,
  onOpenRoomModal,
  onLeaveRoom
}: RadarStageProps) {
  const peerFileInputRef = useRef<HTMLInputElement | null>(null);
  const stageFileInputRef = useRef<HTMLInputElement | null>(null);
  const multiFileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedPeer, setSelectedPeer] = useState<PeerInfo | null>(null);
  const [dragOverPeerId, setDragOverPeerId] = useState<string | null>(null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedPeerIds, setSelectedPeerIds] = useState<string[]>([]);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(deviceName);
  const [copiedRoomCode, setCopiedRoomCode] = useState(false);
  const [confirmingLeaveRoom, setConfirmingLeaveRoom] = useState(false);
  const copiedRoomTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isCustomRoom) {
      setConfirmingLeaveRoom(false);
      return;
    }
    if (!confirmingLeaveRoom) return;
    const timer = window.setTimeout(() => setConfirmingLeaveRoom(false), 4500);
    return () => window.clearTimeout(timer);
  }, [isCustomRoom, confirmingLeaveRoom]);

  useEffect(() => {
    return () => {
      if (copiedRoomTimerRef.current !== null) {
        window.clearTimeout(copiedRoomTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setNameDraft(deviceName);
  }, [deviceName]);

  // Prune disconnected peers from selection & exit multi-select if < 2 peers
  useEffect(() => {
    const aliveIds = new Set(peers.map((p) => p.id));
    setSelectedPeerIds((prev) => prev.filter((id) => aliveIds.has(id)));
    if (peers.length < 2) {
      setMultiSelectMode(false);
    }
  }, [peers]);

  // Generate thumbnail object URLs for image files in staged tray
  const [thumbUrls, setThumbUrls] = useState<Record<number, string>>({});
  useEffect(() => {
    const nextUrls: Record<number, string> = {};
    const limit = Math.min(stagedFiles.length, 8);
    for (let i = 0; i < limit; i += 1) {
      const f = stagedFiles[i];
      if (f.type.startsWith('image/')) {
        nextUrls[i] = URL.createObjectURL(f);
      }
    }
    setThumbUrls(nextUrls);
    return () => {
      for (const u of Object.values(nextUrls)) {
        URL.revokeObjectURL(u);
      }
    };
  }, [stagedFiles]);

  const selectedPeersList = useMemo(
    () => peers.filter((p) => selectedPeerIds.includes(p.id)),
    [peers, selectedPeerIds]
  );

  const hasActiveTransfer = useMemo(
    () =>
      transfers.some(
        (t) => t.status === 'waiting' || t.status === 'connecting' || t.status === 'transferring'
      ),
    [transfers]
  );

  const latestTransferByPeer = useMemo(() => {
    const map = new Map<string, TransferItem>();
    for (const item of transfers) {
      if (!map.has(item.peerId)) {
        map.set(item.peerId, item);
      }
    }
    return map;
  }, [transfers]);

  const togglePeerSelection = (peerId: string) => {
    setSelectedPeerIds((prev) =>
      prev.includes(peerId) ? prev.filter((id) => id !== peerId) : [...prev, peerId]
    );
  };

  const handlePeerClick = (peer: PeerInfo) => {
    if (multiSelectMode) {
      togglePeerSelection(peer.id);
      return;
    }

    if (stagedFiles.length > 0) {
      onSendFilesToPeers([peer], stagedFiles);
      onClearStagedFiles();
      return;
    }

    setSelectedPeer(peer);
    if (peerFileInputRef.current) {
      peerFileInputRef.current.value = '';
      peerFileInputRef.current.click();
    }
  };

  const handlePeerFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (fileList && fileList.length > 0 && selectedPeer) {
      const livePeer = peers.find((p) => p.id === selectedPeer.id);
      if (livePeer) {
        onSendFilesToPeers([livePeer], Array.from(fileList));
      }
    }
  };

  const handleStageFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (fileList && fileList.length > 0) {
      onStageFiles(Array.from(fileList));
    }
  };

  const handleMultiFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (fileList && fileList.length > 0 && selectedPeersList.length > 0) {
      onSendFilesToPeers(selectedPeersList, Array.from(fileList));
      setMultiSelectMode(false);
      setSelectedPeerIds([]);
    }
  };

  const handleSendStagedToTargets = (targets: PeerInfo[]) => {
    if (targets.length === 0 || stagedFiles.length === 0) return;
    onSendFilesToPeers(targets, stagedFiles);
    onClearStagedFiles();
    setMultiSelectMode(false);
    setSelectedPeerIds([]);
  };

  const commitNameEdit = () => {
    onRenameDevice(nameDraft);
    setEditingName(false);
  };

  const handleCopyActiveRoom = async () => {
    if (!isCustomRoom) return;
    const ok = await copyToClipboard(activeRoomLabel);
    if (ok) {
      setCopiedRoomCode(true);
      if (copiedRoomTimerRef.current !== null) {
        window.clearTimeout(copiedRoomTimerRef.current);
      }
      copiedRoomTimerRef.current = window.setTimeout(() => {
        copiedRoomTimerRef.current = null;
        setCopiedRoomCode(false);
      }, 1800);
    }
  };

  const stagedTotalBytes = useMemo(
    () => stagedFiles.reduce((sum, f) => sum + f.size, 0),
    [stagedFiles]
  );

  return (
    <section className={`radar-stage ${isCustomRoom ? 'radar-stage--in-room' : ''}`}>
      <input
        ref={peerFileInputRef}
        type="file"
        multiple
        className="hidden-input"
        onChange={handlePeerFileChange}
      />
      <input
        ref={stageFileInputRef}
        type="file"
        multiple
        className="hidden-input"
        onChange={handleStageFileChange}
      />
      <input
        ref={multiFileInputRef}
        type="file"
        multiple
        className="hidden-input"
        onChange={handleMultiFileChange}
      />

      <div className="radar-ambient" aria-hidden="true">
        <span className="ambient-orb ambient-orb--1" />
        <span className="ambient-orb ambient-orb--2" />
        <span className="ambient-orb ambient-orb--3" />
      </div>

      <div className="radar-rings" aria-hidden="true">
        {(peers.length === 0 || hasActiveTransfer) && <div className="radar-sweep" />}
        {isScanning && <span className="radar-sonar-burst" />}
        <span className="ring ring-1" />
        <span className="ring ring-2" />
        <span className="ring ring-3" />
        <span className="ring ring-4" />
        {peers.length === 0 && (
          <>
            <span className="radar-ping-dot radar-ping-dot--1" />
            <span className="radar-ping-dot radar-ping-dot--2" />
            <span className="radar-ping-dot radar-ping-dot--3" />
          </>
        )}
      </div>

      <div className="stage-header">
        <div
          className="segmented-control stage-segmented-mobile"
          role="group"
          aria-label="Chế độ truyền tải"
        >
          <button
            type="button"
            className={`segmented-btn ${transportMode === 'auto' ? 'segmented-btn--active' : ''}`}
            onClick={() => onChangeTransportMode('auto')}
          >
            {deploymentMode === 'vercel' ? 'P2P (Không giới hạn)' : 'Tự động (P2P)'}
          </button>
          <button
            type="button"
            className={`segmented-btn ${transportMode === 'relay' ? 'segmented-btn--active' : ''}`}
            onClick={() => onChangeTransportMode('relay')}
          >
            {deploymentMode === 'vercel' ? 'Relay (≤ 4 MB)' : 'LAN Direct'}
          </button>
        </div>

        {isCustomRoom ? (
          <div className="room-banner" role="status" aria-label={`Đang trong phòng ${activeRoomLabel}`}>
            <div className="room-banner-info">
              <span className="room-live-dot" aria-hidden="true" />
              <span className="room-banner-label">Đang trong phòng</span>
              <button
                type="button"
                className="room-banner-code-btn"
                onClick={handleCopyActiveRoom}
                title="Chạm để sao chép mã phòng"
              >
                <strong className="tabular-nums">{activeRoomLabel}</strong>
                {copiedRoomCode ? <Check size={13} /> : <Copy size={13} />}
                {copiedRoomCode && <span className="room-copied-tag">Đã chép</span>}
              </button>
            </div>
            {confirmingLeaveRoom ? (
              <div className="room-banner-confirm" role="group" aria-label="Xác nhận rời phòng">
                <span className="room-banner-confirm-label">Rời phòng?</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => setConfirmingLeaveRoom(false)}
                >
                  Không
                </button>
                <button
                  type="button"
                  className="btn btn-danger-solid btn-xs"
                  onClick={() => {
                    setConfirmingLeaveRoom(false);
                    onLeaveRoom();
                  }}
                >
                  Xác nhận
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="room-leave-btn"
                onClick={() => setConfirmingLeaveRoom(true)}
                title="Rời khỏi phòng hiện tại và quay về mạng Wi-Fi chung"
              >
                <LogOut size={14} />
                <span>Rời phòng</span>
              </button>
            )}
          </div>
        ) : (
          <span className="room-pill">
            {deploymentMode === 'vercel' ? 'Cùng mạng Wi-Fi (Online)' : 'Wi-Fi nội bộ (LAN)'}
          </span>
        )}

        <p className="stage-subtitle">
          {!connected
            ? 'Đang kết nối lại tới máy chủ...'
            : multiSelectMode
              ? 'Chạm vào các thiết bị muốn gửi cùng lúc'
              : stagedFiles.length > 0
                ? 'Chạm vào thiết bị bên dưới để gửi tệp ngay'
                : peers.length > 0
                  ? 'Chạm vào thiết bị hoặc kéo thả tệp vào bất kỳ đâu để gửi'
                  : 'Đang tìm các thiết bị mở Files Connect ở gần bạn...'}
        </p>

        <div
          className={`transport-note ${
            transportMode === 'relay' && deploymentMode === 'vercel'
              ? 'transport-note--relay'
              : 'transport-note--p2p'
          }`}
        >
          {transportMode === 'relay' && deploymentMode === 'vercel' ? (
            <>
              <Info size={14} />
              <span>Relay giới hạn tối đa 4 MB/tệp (ưu tiên P2P để truyền nhanh hơn)</span>
            </>
          ) : transportMode === 'relay' ? (
            <>
              <Zap size={14} />
              <span>LAN Direct truyền trực tiếp trong Wi-Fi nội bộ, không giới hạn dung lượng</span>
            </>
          ) : (
            <>
              <Zap size={14} />
              <span>P2P truyền trực tiếp không giới hạn dung lượng</span>
            </>
          )}
        </div>

        {stagedFiles.length > 0 && (
          <div className="staged-tray">
            <div className="staged-tray-top">
              <div className="staged-info">
                <FileUp size={16} />
                <span className="tabular-nums">
                  {stagedFiles.length} tệp sẵn sàng ({formatBytes(stagedTotalBytes)})
                </span>
              </div>

              <div className="staged-tray-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    if (stageFileInputRef.current) {
                      stageFileInputRef.current.value = '';
                      stageFileInputRef.current.click();
                    }
                  }}
                >
                  <Plus size={13} />
                  <span>Thêm</span>
                </button>
                {peers.length >= 2 && !multiSelectMode && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => handleSendStagedToTargets(peers)}
                  >
                    <Send size={13} />
                    <span>Gửi tất cả ({peers.length})</span>
                  </button>
                )}
                <button type="button" className="btn btn-ghost btn-sm" onClick={onClearStagedFiles}>
                  <X size={13} />
                  <span>Bỏ</span>
                </button>
              </div>
            </div>

            <div className="staged-thumbs">
              {stagedFiles.slice(0, 8).map((file, idx) => (
                <div key={`${file.name}-${file.size}-${idx}`} className="staged-thumb-item">
                  {thumbUrls[idx] ? (
                    <img src={thumbUrls[idx]} alt={file.name} className="staged-thumb-img" />
                  ) : (
                    <div className="staged-thumb-icon">
                      <FileIcon size={16} />
                    </div>
                  )}
                  <div className="staged-thumb-meta">
                    <span className="staged-thumb-name" title={file.name}>
                      {file.name}
                    </span>
                    <span className="staged-thumb-size tabular-nums">{formatBytes(file.size)}</span>
                  </div>
                  <button
                    type="button"
                    className="staged-thumb-remove"
                    onClick={() => onRemoveStagedFile(idx)}
                    aria-label={`Bỏ ${file.name}`}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
              {stagedFiles.length > 8 && (
                <div className="staged-more-chip tabular-nums">
                  +{stagedFiles.length - 8} tệp khác
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="stage-center">
        {peers.length === 0 ? (
          <div className="empty-radar">
            <div className="empty-radar-icon">
              <QrCode size={30} strokeWidth={1.75} />
            </div>
            <h2>Chưa thấy thiết bị nào quanh đây</h2>
            <p>
              Mở <strong>Files Connect</strong> trên điện thoại hoặc máy tính cùng mạng Wi-Fi, hoặc quét mã QR để ghép cặp ngay.
            </p>
            <div className="empty-radar-actions">
              <button type="button" className="btn btn-primary" onClick={onRescan} disabled={isScanning}>
                <RefreshCw size={17} className={isScanning ? 'spin' : ''} />
                <span>{isScanning ? 'Đang tìm...' : 'Tìm thiết bị'}</span>
              </button>
              <button type="button" className="btn btn-secondary" onClick={onOpenQrModal}>
                <QrCode size={17} />
                <span>Mã QR</span>
              </button>
              <button type="button" className="btn btn-secondary" onClick={onOpenRoomModal}>
                <Hash size={17} />
                <span>Nhập phòng</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  if (stageFileInputRef.current) {
                    stageFileInputRef.current.value = '';
                    stageFileInputRef.current.click();
                  }
                }}
              >
                <FileUp size={17} />
                <span>Chọn tệp trước</span>
              </button>
            </div>
            {deploymentMode === 'vercel' && !isCustomRoom && (
              <p className="empty-radar-tip">
                Mẹo: Nếu 2 máy không tự thấy nhau (khác mạng hoặc IPv4/IPv6), hãy bấm <strong>Nhập phòng</strong> để tự tạo tên phòng/mã 6 ký tự hoặc quét <strong>Mã QR</strong>.
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="peers-grid">
              {peers.map((peer) => {
                const isDragOver = dragOverPeerId === peer.id;
                const isSelected = multiSelectMode && selectedPeerIds.includes(peer.id);
                const isAway = peer.status === 'away';
                const latestTransfer = latestTransferByPeer.get(peer.id);

                let ringProgress = 0;
                let nodeStateClass = '';
                let liveLabel: string | null = null;
                let liveToneClass = '';
                let isPulsing = false;
                let isCompleted = false;
                let activeDirection: 'send' | 'receive' | null = null;
                let speedDirection: 'send' | 'receive' | null = null;
                let speedText = '';

                if (latestTransfer) {
                  if (latestTransfer.status === 'waiting') {
                    ringProgress = 0.14;
                    isPulsing = true;
                    activeDirection = latestTransfer.direction;
                    liveLabel = isAway ? 'Chờ quay lại...' : 'Đang chờ...';
                  } else if (latestTransfer.status === 'connecting') {
                    ringProgress = 0.22;
                    isPulsing = true;
                    activeDirection = latestTransfer.direction;
                    liveLabel = 'Đang kết nối...';
                  } else if (latestTransfer.status === 'transferring') {
                    isPulsing = true;
                    activeDirection = latestTransfer.direction;
                    ringProgress =
                      latestTransfer.totalBytes > 0
                        ? Math.min(1, latestTransfer.transferredBytes / latestTransfer.totalBytes)
                        : 0.5;
                    const pct = Math.round(ringProgress * 100);
                    liveLabel =
                      latestTransfer.direction === 'send'
                        ? `Đang gửi ${pct}%`
                        : `Đang nhận ${pct}%`;
                    if (latestTransfer.direction === 'receive') {
                      liveToneClass = 'peer-live-status--ok';
                    }
                    speedDirection = latestTransfer.direction;
                    speedText = formatSpeed(latestTransfer.speedBps);
                  } else if (latestTransfer.status === 'paused') {
                    ringProgress =
                      latestTransfer.totalBytes > 0
                        ? Math.min(1, latestTransfer.transferredBytes / latestTransfer.totalBytes)
                        : 0.2;
                    const pct = Math.round(ringProgress * 100);
                    nodeStateClass = 'peer-node--paused';
                    liveLabel = `Tạm dừng ${pct}%`;
                    liveToneClass = 'peer-live-status--warn';
                  } else if (latestTransfer.status === 'completed' && !isAway) {
                    ringProgress = 1;
                    isCompleted = true;
                    nodeStateClass = 'peer-node--completed';
                    liveLabel = 'Hoàn tất';
                    liveToneClass = 'peer-live-status--ok';
                  } else if (
                    (latestTransfer.status === 'error' || latestTransfer.status === 'rejected') &&
                    !isAway
                  ) {
                    ringProgress = 1;
                    nodeStateClass = 'peer-node--error';
                    liveLabel = latestTransfer.status === 'rejected' ? 'Đã từ chối' : 'Lỗi';
                    liveToneClass = 'peer-live-status--err';
                  }
                }

                const dashOffset = RING_CIRCUMFERENCE * (1 - ringProgress);
                const angle = ringProgress * 2 * Math.PI;
                const dotX = 42 + RING_RADIUS * Math.cos(angle);
                const dotY = 42 + RING_RADIUS * Math.sin(angle);
                const directionClass =
                  activeDirection === 'send'
                    ? 'peer-node--sending'
                    : activeDirection === 'receive'
                      ? 'peer-node--receiving'
                      : '';

                return (
                  <div
                    key={peer.id}
                    className={`peer-node ${isDragOver ? 'peer-node--drag' : ''} ${
                      isSelected ? 'peer-node--selected' : ''
                    } ${isAway ? 'peer-node--away' : ''} ${isPulsing ? 'peer-node--active' : ''} ${directionClass} ${nodeStateClass}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = 'copy';
                      if (dragOverPeerId !== peer.id) setDragOverPeerId(peer.id);
                    }}
                    onDragLeave={(e) => {
                      e.stopPropagation();
                      if (dragOverPeerId === peer.id) setDragOverPeerId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverPeerId(null);
                      const dropped = Array.from(e.dataTransfer.files || []);
                      if (dropped.length > 0) {
                        onSendFilesToPeers([peer], dropped);
                      }
                    }}
                  >
                    <button
                      type="button"
                      className="peer-avatar-btn"
                      onClick={() => handlePeerClick(peer)}
                      title={
                        multiSelectMode
                          ? 'Chọn hoặc bỏ chọn thiết bị'
                          : stagedFiles.length > 0
                            ? 'Bấm để gửi các tệp đã chọn'
                            : 'Chọn tệp để gửi'
                      }
                    >
                      <div className="peer-avatar-wrap">
                        {isPulsing && (
                          <>
                            <span
                              className={`peer-pulse-halo ${
                                activeDirection === 'receive' ? 'peer-pulse-halo--in' : ''
                              }`}
                              aria-hidden="true"
                            />
                            <span
                              className={`peer-pulse-halo peer-pulse-halo--2 ${
                                activeDirection === 'receive' ? 'peer-pulse-halo--in' : ''
                              }`}
                              aria-hidden="true"
                            />
                          </>
                        )}
                        {isCompleted && <span className="peer-complete-ripple" aria-hidden="true" />}

                        <svg className="peer-ring-svg" viewBox="0 0 84 84" aria-hidden="true">
                          <defs>
                            <linearGradient
                              id={`sendGrad-${peer.id}`}
                              x1="0%"
                              y1="0%"
                              x2="100%"
                              y2="100%"
                            >
                              <stop offset="0%" stopColor="#4285F4" />
                              <stop offset="52%" stopColor="#9B72CB" />
                              <stop offset="100%" stopColor="#D96570" />
                            </linearGradient>
                            <linearGradient
                              id={`recvGrad-${peer.id}`}
                              x1="0%"
                              y1="0%"
                              x2="100%"
                              y2="100%"
                            >
                              <stop offset="0%" stopColor="#06B6D4" />
                              <stop offset="100%" stopColor="#34C759" />
                            </linearGradient>
                          </defs>
                          <circle className="peer-ring-track" cx="42" cy="42" r={RING_RADIUS} />
                          {ringProgress > 0 && (
                            <circle
                              className="peer-ring-fill"
                              cx="42"
                              cy="42"
                              r={RING_RADIUS}
                              stroke={
                                isCompleted
                                  ? undefined
                                  : activeDirection === 'receive'
                                    ? `url(#recvGrad-${peer.id})`
                                    : `url(#sendGrad-${peer.id})`
                              }
                              strokeDasharray={RING_CIRCUMFERENCE}
                              strokeDashoffset={dashOffset}
                            />
                          )}
                          {isPulsing && ringProgress > 0.02 && ringProgress < 0.99 && (
                            <circle className="peer-ring-dot" cx={dotX} cy={dotY} r="3.6" />
                          )}
                        </svg>

                        <div className={`peer-avatar-circle peer-avatar-circle--${peer.deviceType}`}>
                          <DeviceIcon type={peer.deviceType} />
                        </div>

                        {isSelected && (
                          <span className="peer-select-badge" aria-label="Đã chọn">
                            <Check size={12} strokeWidth={3} />
                          </span>
                        )}

                        {!isSelected && isAway && (
                          <span
                            className="peer-away-badge"
                            title="Thiết bị đang thoát tab — chờ sẵn sàng tối đa 3 phút"
                            aria-label="Chờ sẵn sàng"
                          >
                            <Clock size={12} strokeWidth={2.5} />
                          </span>
                        )}

                        {!isSelected && !isAway && isCompleted && (
                          <span className="peer-done-badge" aria-label="Hoàn tất">
                            <Check size={12} strokeWidth={3} />
                          </span>
                        )}

                        {!isSelected && !isAway && !isCompleted && (
                          <span
                            className="peer-online-dot"
                            title="Đang sẵn sàng gửi nhận"
                            aria-label="Sẵn sàng"
                          />
                        )}
                      </div>

                      <div className="peer-meta">
                        <span className="peer-name">{peer.displayName}</span>
                        {liveLabel ? (
                          <span className={`peer-live-status tabular-nums ${liveToneClass}`}>
                            {liveLabel}
                          </span>
                        ) : isAway ? (
                          <span className="peer-away-label">
                            <Clock size={12} strokeWidth={2.2} />
                            <span>Chờ sẵn sàng • 3 phút</span>
                          </span>
                        ) : (
                          <span className="peer-sub">
                            {peer.os} • {peer.browser}
                          </span>
                        )}
                      </div>
                    </button>

                    {speedDirection ? (
                      <span
                        className={`peer-speed-pill tabular-nums ${
                          speedDirection === 'receive' ? 'peer-speed-pill--receive' : ''
                        }`}
                      >
                        {speedDirection === 'send' ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
                        <span>{speedText}</span>
                      </span>
                    ) : (
                      !multiSelectMode && (
                        <button
                          type="button"
                          className="peer-text-pill"
                          onClick={() => onOpenTextModal([peer])}
                          title="Gửi văn bản hoặc liên kết nhanh"
                        >
                          <MessageSquareText size={13} />
                          <span>Gửi chữ</span>
                        </button>
                      )
                    )}
                  </div>
                );
              })}
            </div>

            {multiSelectMode && selectedPeersList.length > 0 && (
              <div className="multi-action-bar">
                <span className="multi-count tabular-nums">
                  Đã chọn {selectedPeersList.length} máy
                </span>
                <div className="multi-action-btns">
                  {stagedFiles.length > 0 ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleSendStagedToTargets(selectedPeersList)}
                    >
                      <Send size={14} />
                      <span>Gửi ngay ({selectedPeersList.length})</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        if (multiFileInputRef.current) {
                          multiFileInputRef.current.value = '';
                          multiFileInputRef.current.click();
                        }
                      }}
                    >
                      <FileUp size={14} />
                      <span>Chọn tệp gửi</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => onOpenTextModal(selectedPeersList)}
                  >
                    <MessageSquareText size={14} />
                    <span>Gửi chữ</span>
                  </button>

                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setMultiSelectMode(false);
                      setSelectedPeerIds([]);
                    }}
                  >
                    <span>Hủy</span>
                  </button>
                </div>
              </div>
            )}

            <div className="stage-toolbar">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={onRescan}
                disabled={isScanning}
              >
                <RefreshCw size={15} className={isScanning ? 'spin' : ''} />
                <span>{isScanning ? 'Đang tìm...' : 'Tìm thiết bị'}</span>
              </button>

              {stagedFiles.length === 0 && !multiSelectMode && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    if (stageFileInputRef.current) {
                      stageFileInputRef.current.value = '';
                      stageFileInputRef.current.click();
                    }
                  }}
                >
                  <FileUp size={15} />
                  <span>Chọn tệp sẵn</span>
                </button>
              )}

              {peers.length >= 2 && (
                <button
                  type="button"
                  className={`btn btn-sm ${multiSelectMode ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => {
                    if (multiSelectMode) {
                      setMultiSelectMode(false);
                      setSelectedPeerIds([]);
                    } else {
                      setMultiSelectMode(true);
                    }
                  }}
                >
                  <CheckSquare size={15} />
                  <span>{multiSelectMode ? 'Xong chọn nhiều' : 'Gửi nhiều máy'}</span>
                </button>
              )}
            </div>
          </>
        )}
      </div>

      <div className="self-dock">
        <div className="self-dock-inner">
          <span
            className={`status-dot ${connected ? 'status-dot--ok' : 'status-dot--off'}`}
            title={connected ? 'Đã kết nối' : 'Đang kết nối lại'}
          />
          <span>Hiển thị với tên</span>
          {editingName ? (
            <form
              className="self-name-edit"
              onSubmit={(e) => {
                e.preventDefault();
                commitNameEdit();
              }}
            >
              <input
                type="text"
                className="self-name-input"
                value={nameDraft}
                maxLength={40}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={commitNameEdit}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setNameDraft(deviceName);
                    setEditingName(false);
                  }
                }}
                autoFocus
              />
              <button type="submit" className="icon-btn icon-btn--xs" aria-label="Lưu tên">
                <Check size={13} />
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="self-name-btn"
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
          <span className="self-os-tag">({deviceOs})</span>
        </div>

        <button
          type="button"
          className={`auto-accept-card ${autoAccept ? 'auto-accept-card--on' : ''}`}
          onClick={onToggleAutoAccept}
          title={
            autoAccept
              ? 'Tự động nhận tệp đang bật — bấm để tắt'
              : 'Tự động nhận tệp đang tắt — bấm để bật'
          }
          aria-pressed={autoAccept}
        >
          <span className="auto-accept-icon-badge" aria-hidden="true">
            <ShieldCheck size={18} strokeWidth={2.1} />
          </span>
          <span className="auto-accept-title">Tự động nhận tệp</span>
          <span className="ios-switch" aria-hidden="true">
            <span className="ios-switch-thumb" />
          </span>
        </button>
      </div>
    </section>
  );
}
