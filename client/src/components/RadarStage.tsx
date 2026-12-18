import { useEffect, useRef, useState } from 'react';
import {
  Check,
  FileUp,
  Laptop,
  MessageSquareText,
  Pencil,
  QrCode,
  Smartphone,
  Tablet,
  X
} from 'lucide-react';
import type { PeerInfo, TransferItem, TransportMode } from '../types';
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
  onChangeTransportMode: (mode: TransportMode) => void;
  onRenameDevice: (nextName: string) => void;
  onSendFilesToPeer: (peer: PeerInfo, files: File[]) => void;
  onStageFiles: (files: File[]) => void;
  onClearStagedFiles: () => void;
  onOpenTextModal: (peer: PeerInfo) => void;
  onOpenQrModal: () => void;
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
  onChangeTransportMode,
  onRenameDevice,
  onSendFilesToPeer,
  onStageFiles,
  onClearStagedFiles,
  onOpenTextModal,
  onOpenQrModal
}: RadarStageProps) {
  const peerFileInputRef = useRef<HTMLInputElement | null>(null);
  const stageFileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedPeer, setSelectedPeer] = useState<PeerInfo | null>(null);
  const [dragOverPeerId, setDragOverPeerId] = useState<string | null>(null);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(deviceName);

  useEffect(() => {
    setNameDraft(deviceName);
  }, [deviceName]);

  const handlePeerClick = (peer: PeerInfo) => {
    if (stagedFiles.length > 0) {
      onSendFilesToPeer(peer, stagedFiles);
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
      onSendFilesToPeer(selectedPeer, Array.from(fileList));
    }
  };

  const handleStageFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (fileList && fileList.length > 0) {
      onStageFiles(Array.from(fileList));
    }
  };

  const commitNameEdit = () => {
    onRenameDevice(nameDraft);
    setEditingName(false);
  };

  const stagedTotalBytes = stagedFiles.reduce((sum, f) => sum + f.size, 0);

  return (
    <section className="radar-stage">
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

      <div className="radar-rings" aria-hidden="true">
        <span className="ring ring-1" />
        <span className="ring ring-2" />
        <span className="ring ring-3" />
        <span className="ring ring-4" />
      </div>

      <div className="stage-header">
        <div className="segmented-control stage-segmented-mobile" role="group" aria-label="Chế độ truyền tải">
          <button
            type="button"
            className={`segmented-btn ${transportMode === 'auto' ? 'segmented-btn--active' : ''}`}
            onClick={() => onChangeTransportMode('auto')}
          >
            Tự động
          </button>
          <button
            type="button"
            className={`segmented-btn ${transportMode === 'relay' ? 'segmented-btn--active' : ''}`}
            onClick={() => onChangeTransportMode('relay')}
          >
            LAN Direct
          </button>
        </div>

        <span className={`room-pill ${isCustomRoom ? 'room-pill--custom' : ''}`}>
          {isCustomRoom ? `Phòng ${activeRoomLabel}` : 'Wi-Fi nội bộ (LAN)'}
        </span>

        <p className="stage-subtitle">
          {!connected
            ? 'Đang kết nối lại tới máy chủ...'
            : stagedFiles.length > 0
              ? 'Chạm vào thiết bị bên dưới để gửi tệp đã chọn'
              : peers.length > 0
                ? 'Chạm vào thiết bị hoặc kéo thả tệp vào bất kỳ đâu để gửi'
                : 'Đang tìm các thiết bị mở Files Connect ở gần bạn...'}
        </p>

        {stagedFiles.length > 0 && (
          <div className="staged-bar">
            <div className="staged-info">
              <FileUp size={17} />
              <span className="tabular-nums">
                Đã chọn {stagedFiles.length} tệp ({formatBytes(stagedTotalBytes)})
              </span>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onClearStagedFiles}
            >
              <X size={14} />
              <span>Bỏ chọn</span>
            </button>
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
              <button type="button" className="btn btn-primary" onClick={onOpenQrModal}>
                <QrCode size={17} />
                <span>Mở mã QR / Phòng</span>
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
          </div>
        ) : (
          <>
            <div className="peers-grid">
              {peers.map((peer) => {
                const isDragOver = dragOverPeerId === peer.id;
                const latestTransfer = transfers.find((t) => t.peerId === peer.id);

                let ringProgress = 0;
                let nodeStateClass = '';
                let liveLabel: string | null = null;
                let liveToneClass = '';

                if (latestTransfer) {
                  if (latestTransfer.status === 'waiting') {
                    ringProgress = 0.14;
                    liveLabel = 'Đang chờ...';
                  } else if (latestTransfer.status === 'connecting') {
                    ringProgress = 0.22;
                    liveLabel = 'Đang kết nối...';
                  } else if (latestTransfer.status === 'transferring') {
                    ringProgress =
                      latestTransfer.totalBytes > 0
                        ? Math.min(1, latestTransfer.transferredBytes / latestTransfer.totalBytes)
                        : 0.5;
                    const pct = Math.round(ringProgress * 100);
                    liveLabel = `${pct}% • ${formatSpeed(latestTransfer.speedBps)}`;
                  } else if (latestTransfer.status === 'completed') {
                    ringProgress = 1;
                    nodeStateClass = 'peer-node--completed';
                    liveLabel = 'Đã xong';
                    liveToneClass = 'peer-live-status--ok';
                  } else if (latestTransfer.status === 'error' || latestTransfer.status === 'rejected') {
                    ringProgress = 1;
                    nodeStateClass = 'peer-node--error';
                    liveLabel = latestTransfer.status === 'rejected' ? 'Đã từ chối' : 'Lỗi';
                    liveToneClass = 'peer-live-status--err';
                  }
                }

                const dashOffset = RING_CIRCUMFERENCE * (1 - ringProgress);

                return (
                  <div
                    key={peer.id}
                    className={`peer-node ${isDragOver ? 'peer-node--drag' : ''} ${nodeStateClass}`}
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
                        onSendFilesToPeer(peer, dropped);
                      }
                    }}
                  >
                    <button
                      type="button"
                      className="peer-avatar-btn"
                      onClick={() => handlePeerClick(peer)}
                      title={stagedFiles.length > 0 ? 'Bấm để gửi các tệp đã chọn' : 'Chọn tệp để gửi'}
                    >
                      <div className="peer-avatar-wrap">
                        <svg className="peer-ring-svg" viewBox="0 0 84 84" aria-hidden="true">
                          <circle className="peer-ring-track" cx="42" cy="42" r={RING_RADIUS} />
                          {ringProgress > 0 && (
                            <circle
                              className="peer-ring-fill"
                              cx="42"
                              cy="42"
                              r={RING_RADIUS}
                              strokeDasharray={RING_CIRCUMFERENCE}
                              strokeDashoffset={dashOffset}
                            />
                          )}
                        </svg>
                        <div className="peer-avatar-circle">
                          <DeviceIcon type={peer.deviceType} />
                        </div>
                      </div>

                      <div className="peer-meta">
                        <span className="peer-name">{peer.displayName}</span>
                        {liveLabel ? (
                          <span className={`peer-live-status tabular-nums ${liveToneClass}`}>
                            {liveLabel}
                          </span>
                        ) : (
                          <span className="peer-sub">
                            {peer.os} • {peer.browser}
                          </span>
                        )}
                      </div>
                    </button>

                    <button
                      type="button"
                      className="peer-text-pill"
                      onClick={() => onOpenTextModal(peer)}
                      title="Gửi văn bản hoặc liên kết nhanh"
                    >
                      <MessageSquareText size={13} />
                      <span>Gửi chữ</span>
                    </button>
                  </div>
                );
              })}
            </div>

            {stagedFiles.length === 0 && (
              <div className="stage-toolbar">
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
              </div>
            )}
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
      </div>
    </section>
  );
}
