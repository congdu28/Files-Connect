import { useRef, useState } from 'react';
import { Laptop, MessageSquareText, QrCode, Smartphone, Tablet, Upload } from 'lucide-react';
import type { PeerInfo } from '../types';

interface RadarStageProps {
  peers: PeerInfo[];
  connected: boolean;
  activeRoomLabel: string;
  isCustomRoom: boolean;
  onSendFilesToPeer: (peer: PeerInfo, files: File[]) => void;
  onOpenTextModal: (peer: PeerInfo) => void;
  onOpenQrModal: () => void;
}

function DeviceIcon({ type }: { type: PeerInfo['deviceType'] }) {
  if (type === 'mobile') return <Smartphone size={26} />;
  if (type === 'tablet') return <Tablet size={26} />;
  return <Laptop size={26} />;
}

export function RadarStage({
  peers,
  connected,
  activeRoomLabel,
  isCustomRoom,
  onSendFilesToPeer,
  onOpenTextModal,
  onOpenQrModal
}: RadarStageProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedPeer, setSelectedPeer] = useState<PeerInfo | null>(null);
  const [dragOverPeerId, setDragOverPeerId] = useState<string | null>(null);

  const handlePickFiles = (peer: PeerInfo) => {
    setSelectedPeer(peer);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (fileList && fileList.length > 0 && selectedPeer) {
      onSendFilesToPeer(selectedPeer, Array.from(fileList));
    }
  };

  return (
    <section className="radar-stage">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden-input"
        onChange={handleFileChange}
      />

      <div className="radar-rings" aria-hidden="true">
        <span className="ring ring-1" />
        <span className="ring ring-2" />
        <span className="ring ring-3" />
      </div>

      <div className="stage-banner">
        <span className={`room-pill ${isCustomRoom ? 'room-pill--custom' : ''}`}>
          {isCustomRoom ? `Phòng riêng: ${activeRoomLabel}` : 'Mạng Wi-Fi nội bộ (LAN)'}
        </span>
        <p className="stage-subtitle">
          {connected
            ? peers.length > 0
              ? 'Bấm vào thiết bị hoặc kéo thả file trực tiếp lên thẻ để gửi'
              : 'Đang quét các thiết bị mở Files Connect quanh bạn...'
            : 'Đang kết nối lại tới máy chủ tín hiệu...'}
        </p>
      </div>

      {peers.length === 0 ? (
        <div className="empty-radar">
          <div className="empty-radar-icon">
            <QrCode size={34} />
          </div>
          <h2>Chưa thấy thiết bị nào khác</h2>
          <p>
            Mở <strong>Files Connect</strong> trên điện thoại hoặc máy tính khác cùng mạng Wi-Fi, hoặc quét mã QR để kết nối ngay.
          </p>
          <button type="button" className="btn btn-primary" onClick={onOpenQrModal}>
            <QrCode size={18} />
            <span>Mở mã QR / Mã phòng</span>
          </button>
        </div>
      ) : (
        <div className="peers-grid">
          {peers.map((peer) => {
            const isDragOver = dragOverPeerId === peer.id;
            return (
              <div
                key={peer.id}
                className={`peer-card ${isDragOver ? 'peer-card--drag' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                  if (dragOverPeerId !== peer.id) setDragOverPeerId(peer.id);
                }}
                onDragLeave={() => {
                  if (dragOverPeerId === peer.id) setDragOverPeerId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverPeerId(null);
                  const dropped = Array.from(e.dataTransfer.files || []);
                  if (dropped.length > 0) {
                    onSendFilesToPeer(peer, dropped);
                  }
                }}
              >
                <button
                  type="button"
                  className="peer-main-btn"
                  onClick={() => handlePickFiles(peer)}
                  title="Chọn file để gửi"
                >
                  <div className="peer-avatar">
                    <DeviceIcon type={peer.deviceType} />
                  </div>
                  <div className="peer-meta">
                    <span className="peer-name">{peer.displayName}</span>
                    <span className="peer-os">
                      {peer.os} • {peer.browser}
                    </span>
                  </div>
                  <span className="peer-action-hint">
                    <Upload size={15} />
                    <span>{isDragOver ? 'Thả file để gửi' : 'Gửi file'}</span>
                  </span>
                </button>

                <button
                  type="button"
                  className="peer-text-btn"
                  onClick={() => onOpenTextModal(peer)}
                  title="Gửi văn bản / liên kết nhanh"
                >
                  <MessageSquareText size={15} />
                  <span>Gửi chữ</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
