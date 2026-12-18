import { useState } from 'react';
import { Check, Copy, Download, FileIcon, MessageSquareText, Send, X } from 'lucide-react';
import type { IncomingOffer, IncomingText, PeerInfo } from '../types';
import { copyToClipboard } from '../utils/device';
import { formatBytes } from '../utils/format';

interface IncomingFileModalProps {
  offer: IncomingOffer | null;
  onAccept: (offer: IncomingOffer) => void;
  onReject: (offer: IncomingOffer) => void;
}

export function IncomingFileModal({ offer, onAccept, onReject }: IncomingFileModalProps) {
  if (!offer) return null;

  return (
    <div className="modal-backdrop">
      <div className="modal-card">
        <div className="modal-header">
          <div className="modal-title-icon">
            <Download size={20} />
            <div>
              <h3>Yêu cầu nhận file</h3>
              <p className="modal-sub">
                Từ <strong>{offer.peerName}</strong> • Tổng {formatBytes(offer.totalBytes)}
              </p>
            </div>
          </div>
        </div>

        <ul className="offer-file-list">
          {offer.files.map((file, idx) => (
            <li key={`${file.name}-${idx}`} className="offer-file-item">
              <FileIcon size={16} />
              <span className="offer-file-name" title={file.name}>
                {file.name}
              </span>
              <span className="offer-file-size">{formatBytes(file.size)}</span>
            </li>
          ))}
        </ul>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={() => onReject(offer)}>
            Từ chối
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onAccept(offer)}>
            <Check size={16} />
            <span>Chấp nhận & Lưu</span>
          </button>
        </div>
      </div>
    </div>
  );
}

interface IncomingTextModalProps {
  incomingText: IncomingText | null;
  onClose: () => void;
}

export function IncomingTextModal({ incomingText, onClose }: IncomingTextModalProps) {
  const [copied, setCopied] = useState(false);

  if (!incomingText) return null;

  const handleCopy = async () => {
    const ok = await copyToClipboard(incomingText.text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-icon">
            <MessageSquareText size={20} />
            <div>
              <h3>Văn bản từ {incomingText.peerName}</h3>
              <p className="modal-sub">Nhận qua kết nối tức thì</p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>

        <pre className="received-text-box">{incomingText.text}</pre>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Đóng
          </button>
          <button type="button" className="btn btn-primary" onClick={handleCopy}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            <span>{copied ? 'Đã sao chép' : 'Sao chép nội dung'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

interface SendTextModalProps {
  peer: PeerInfo | null;
  onClose: () => void;
  onSend: (peer: PeerInfo, text: string) => void;
}

export function SendTextModal({ peer, onClose, onSend }: SendTextModalProps) {
  const [text, setText] = useState('');

  if (!peer) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    onSend(peer, text.trim());
    setText('');
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-icon">
            <MessageSquareText size={20} />
            <div>
              <h3>Gửi văn bản tới {peer.displayName}</h3>
              <p className="modal-sub">Tiện gửi link, ghi chú hoặc mật khẩu Wi-Fi</p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <textarea
            className="textarea-field"
            rows={5}
            placeholder="Nhập hoặc dán nội dung muốn gửi..."
            value={text}
            onChange={(e) => setText(e.target.value)}
            autoFocus
          />
          <div className="modal-footer">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Hủy
            </button>
            <button type="submit" className="btn btn-primary" disabled={!text.trim()}>
              <Send size={15} />
              <span>Gửi ngay</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
