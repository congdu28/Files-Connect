import { useEffect } from 'react';
import { LogOut } from 'lucide-react';

interface ConfirmLeaveRoomModalProps {
  open: boolean;
  roomName: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmLeaveRoomModal({
  open,
  roomName,
  onCancel,
  onConfirm
}: ConfirmLeaveRoomModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div className="modal-backdrop modal-backdrop--center modal-backdrop--confirm" onClick={onCancel}>
      <div
        className="modal-card modal-card--compact"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-leave-room-title"
        aria-describedby="confirm-leave-room-desc"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="confirm-modal-body">
          <div className="confirm-modal-icon" aria-hidden="true">
            <LogOut size={22} />
          </div>
          <h3 id="confirm-leave-room-title" className="confirm-modal-title">
            Rời phòng?
          </h3>
          <p id="confirm-leave-room-desc" className="confirm-modal-desc">
            Bạn sẽ thoát khỏi phòng{' '}
            <span className="confirm-room-chip tabular-nums">{roomName}</span> và quay lại tìm thiết
            bị cùng mạng Wi-Fi.
          </p>
        </div>

        <div className="confirm-modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            Hủy
          </button>
          <button type="button" className="btn btn-danger-solid" onClick={onConfirm}>
            <LogOut size={15} />
            <span>Rời</span>
          </button>
        </div>
      </div>
    </div>
  );
}
