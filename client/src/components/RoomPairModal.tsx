import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Hash, LogOut, QrCode, Shuffle, Sparkles, X } from 'lucide-react';
import { copyToClipboard } from '../utils/device';
import { isValidRoomName, normalizeRoomName } from '../utils/format';

interface RoomPairModalProps {
  open: boolean;
  customRoom: string | null;
  disableEscape?: boolean;
  creatingAutoRoom?: boolean;
  onClose: () => void;
  onJoinRoom: (roomCode: string) => void;
  onCreateAutoRoom: () => void;
  onLeaveRoom: () => void;
  onOpenQr: () => void;
}

export function RoomPairModal({
  open,
  customRoom,
  disableEscape = false,
  creatingAutoRoom = false,
  onClose,
  onJoinRoom,
  onCreateAutoRoom,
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
    if (!open || disableEscape) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, disableEscape, onClose]);

  if (!open) return null;

  const normalizedInput = normalizeRoomName(roomInput);
  const canJoin = isValidRoomName(normalizedInput);
  const showPreview =
    Boolean(roomInput.trim()) &&
    Boolean(normalizedInput) &&
    normalizedInput !== roomInput.trim().toUpperCase();

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (canJoin) {
      onJoinRoom(normalizedInput);
      setRoomInput('');
      onClose();
    }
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
        aria-label="Tạo hoặc vào phòng"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-grabber" aria-hidden="true" />
        <div className="modal-header">
          <div className="modal-title-icon">
            <span className="incoming-icon-badge">
              <Hash size={20} />
            </span>
            <div>
              <h3>Tạo hoặc vào phòng</h3>
              <p className="modal-sub">
                Tự đặt tên phòng dễ nhớ, tạo mã tự động 4 ký tự (VD: P100), hoặc nhập tên phòng từ thiết bị khác.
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
              <span>Tự đặt tên phòng hoặc nhập tên phòng có sẵn</span>
            </label>
            <form className="join-room-form" onSubmit={handleJoinSubmit}>
              <input
                id="room-code-join-input"
                type="text"
                className="input-field room-code-input"
                placeholder="VD: NHOM-1 hoặc P100"
                value={roomInput}
                maxLength={32}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setRoomInput(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={!canJoin}
              >
                Vào / Tạo
              </button>
            </form>
            {showPreview ? (
              <p className="room-preview-hint">
                Tên phòng sẽ dùng: <strong>{normalizedInput}</strong>
              </p>
            ) : (
              <p className="muted-text">
                2–24 ký tự (chữ, số, - hoặc _). Hai thiết bị nhập cùng tên sẽ tự thấy nhau.
              </p>
            )}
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
                  title="Chạm để sao chép tên phòng"
                >
                  <span className="room-live-dot room-live-dot--sm" aria-hidden="true" />
                  <strong className="room-code-display tabular-nums">{customRoom}</strong>
                  {copiedRoom ? <Check size={14} /> : <Copy size={14} />}
                </button>

                <div className="room-actions-inline">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onCreateAutoRoom}
                    disabled={creatingAutoRoom}
                    title="Tạo mã phòng tự động kế tiếp"
                  >
                    <Shuffle size={14} />
                    <span>Đổi mã</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onOpenQr}
                    title="Hiển thị mã QR của phòng này"
                  >
                    <QrCode size={14} />
                    <span>Mã QR</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger-soft btn-sm"
                    onClick={onLeaveRoom}
                    title="Rời phòng hiện tại"
                  >
                    <LogOut size={14} />
                    <span>Rời</span>
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-full"
                onClick={onCreateAutoRoom}
                disabled={creatingAutoRoom}
              >
                <Sparkles size={16} />
                <span>{creatingAutoRoom ? 'Đang tạo phòng...' : 'Tạo mã tự động (VD: P100)'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
