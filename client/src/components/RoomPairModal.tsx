import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Hash, LogOut, Plus, QrCode, RefreshCw, X } from 'lucide-react';
import { copyToClipboard } from '../utils/device';
import { generateRoomCode } from '../utils/format';

interface RoomPairModalProps {
  open: boolean;
  customRoom: string | null;
  onClose: () => void;
  onJoinRoom: (roomCode: string) => void;
  onLeaveRoom: () => void;
  onOpenQr: () => void;
}

export function RoomPairModal({
  open,
  customRoom,
  onClose,
  onJoinRoom,
  onLeaveRoom,
  onOpenQr
}: RoomPairModalProps) {
  const [roomInput, setRoomInput] = useState('');
  const [copiedRoom, setCopiedRoom] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const cleanedInput = roomInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (cleanedInput.length >= 4) {
      onJoinRoom(cleanedInput);
      setRoomInput('');
      onClose();
    }
  };

  const handleCreateOrRotateRoom = () => {
    const code = generateRoomCode(6);
    onJoinRoom(code);
  };

  const handleCopyRoom = async () => {
    if (!customRoom) return;
    const ok = await copyToClipboard(customRoom);
    if (ok) {
      setCopiedRoom(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedRoom(false);
      }, 1800);
    }
  };

  return (
    <div className="modal-backdrop modal-backdrop--center" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Nhập & tạo mã phòng"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-grabber" aria-hidden="true" />
        <div className="modal-header">
          <div className="modal-title-icon">
            <span className="incoming-icon-badge">
              <Hash size={20} />
            </span>
            <div>
              <h3>Nhập & tạo mã phòng</h3>
              <p className="modal-sub">
                Dùng chung mã phòng 6 ký tự để kết nối nhanh khi khác mạng Wi-Fi hoặc dùng 4G.
              </p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={17} />
          </button>
        </div>

        <div className="room-modal-stack">
          <div className="control-block">
            <label className="control-label" htmlFor="room-code-join-input">
              <span>Nhập mã phòng từ thiết bị khác</span>
            </label>
            <form className="join-room-form" onSubmit={handleJoinSubmit}>
              <input
                id="room-code-join-input"
                type="text"
                className="input-field room-code-input"
                placeholder="Nhập mã phòng (VD: AB3K9Z)"
                value={roomInput}
                maxLength={12}
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) =>
                  setRoomInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                }
                autoFocus
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={cleanedInput.length < 4}
              >
                Vào phòng
              </button>
            </form>
          </div>

          <div className="modal-divider" aria-hidden="true">
            <span>hoặc</span>
          </div>

          <div className="control-block">
            {customRoom ? (
              <div className="active-room-box">
                <button
                  type="button"
                  className="room-code-btn"
                  onClick={handleCopyRoom}
                  title="Chạm để sao chép mã phòng"
                >
                  <span className="room-live-dot room-live-dot--sm" aria-hidden="true" />
                  <strong className="room-code-display tabular-nums">{customRoom}</strong>
                  {copiedRoom ? <Check size={14} /> : <Copy size={14} />}
                </button>

                <div className="room-actions-inline">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleCreateOrRotateRoom}
                  >
                    <RefreshCw size={13} />
                    <span>Đổi mã</span>
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenQr}>
                    <QrCode size={13} />
                    <span>Xem mã QR</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger-soft btn-sm"
                    onClick={onLeaveRoom}
                  >
                    <LogOut size={13} />
                    <span>Rời phòng</span>
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-full"
                onClick={handleCreateOrRotateRoom}
              >
                <Plus size={16} />
                <span>Tạo mã phòng 6 ký tự</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
