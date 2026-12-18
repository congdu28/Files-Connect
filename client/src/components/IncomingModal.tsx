import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FileIcon,
  FileText,
  Film,
  Image as ImageIcon,
  MessageSquareText,
  Music,
  Send,
  X
} from 'lucide-react';
import type { FileMeta, IncomingOffer, IncomingText, PeerInfo } from '../types';
import { copyToClipboard } from '../utils/device';
import { formatBytes } from '../utils/format';

function SmartFileIcon({ file }: { file: FileMeta }) {
  const type = file.type.toLowerCase();
  const name = file.name.toLowerCase();

  if (type.startsWith('image/') || /\.(png|jpe?g|gif|webp|heic|svg)$/.test(name)) {
    return <ImageIcon size={17} />;
  }
  if (type.startsWith('video/') || /\.(mp4|mov|mkv|webm|avi)$/.test(name)) {
    return <Film size={17} />;
  }
  if (type.startsWith('audio/') || /\.(mp3|wav|m4a|flac|aac|ogg)$/.test(name)) {
    return <Music size={17} />;
  }
  if (/\.(zip|rar|7z|tar|gz|bz2)$/.test(name)) {
    return <FileArchive size={17} />;
  }
  if (type.startsWith('text/') || /\.(pdf|docx?|xlsx?|pptx?|txt|md|json)$/.test(name)) {
    return <FileText size={17} />;
  }
  return <FileIcon size={17} />;
}

interface IncomingFileModalProps {
  offer: IncomingOffer | null;
  queueCount?: number;
  onAccept: (offer: IncomingOffer) => void;
  onReject: (offer: IncomingOffer) => void;
}

export function IncomingFileModal({
  offer,
  queueCount = 0,
  onAccept,
  onReject
}: IncomingFileModalProps) {
  if (!offer) return null;

  return (
    <div className="modal-backdrop">
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="Nhận tệp đến">
        <div className="sheet-grabber" aria-hidden="true" />
        <div className="modal-header">
          <div className="modal-title-icon">
            <span className="incoming-icon-badge incoming-icon-badge--pulse">
              <Download size={20} />
            </span>
            <div>
              <h3>
                AirDrop • Nhận tệp
                {queueCount > 1 && <span className="queue-badge">+{queueCount - 1} đang chờ</span>}
              </h3>
              <p className="modal-sub">
                Từ <strong>{offer.peerName}</strong> •{' '}
                <span className="tabular-nums">{formatBytes(offer.totalBytes)}</span>
              </p>
            </div>
          </div>
        </div>

        <ul className="offer-file-list">
          {offer.files.map((file, idx) => (
            <li key={`${file.name}-${idx}`} className="offer-file-item">
              <span className="offer-file-icon">
                <SmartFileIcon file={file} />
              </span>
              <span className="offer-file-name" title={file.name}>
                {file.name}
              </span>
              <span className="offer-file-size tabular-nums">{formatBytes(file.size)}</span>
            </li>
          ))}
        </ul>

        <div className="modal-footer modal-footer--split">
          <button type="button" className="btn btn-secondary" onClick={() => onReject(offer)}>
            Từ chối
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onAccept(offer)}>
            <Check size={16} />
            <span>Chấp nhận</span>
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
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!incomingText) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [incomingText, onClose]);

  if (!incomingText) return null;

  const trimmed = incomingText.text.trim();
  let isHttpUrl = false;
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      isHttpUrl = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      isHttpUrl = false;
    }
  }

  const handleCopy = async () => {
    const ok = await copyToClipboard(incomingText.text);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={`Tin nhắn từ ${incomingText.peerName}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-grabber" aria-hidden="true" />
        <div className="modal-header">
          <div className="modal-title-icon">
            <span className="incoming-icon-badge">
              <MessageSquareText size={20} />
            </span>
            <div>
              <h3>Tin nhắn từ {incomingText.peerName}</h3>
              <p className="modal-sub">Nhận qua kết nối tức thì</p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={17} />
          </button>
        </div>

        <pre className="received-text-box">{incomingText.text}</pre>

        <div className="modal-footer">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Đóng
          </button>
          {isHttpUrl && (
            <a
              href={trimmed}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secondary"
            >
              <ExternalLink size={15} />
              <span>Mở liên kết</span>
            </a>
          )}
          <button type="button" className="btn btn-primary" onClick={handleCopy}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            <span>{copied ? 'Đã sao chép' : 'Sao chép'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

interface SendTextModalProps {
  peers: PeerInfo[];
  initialText?: string;
  onClose: () => void;
  onSend: (peers: PeerInfo[], text: string) => void;
}

export function SendTextModal({
  peers,
  initialText = '',
  onClose,
  onSend
}: SendTextModalProps) {
  const [text, setText] = useState(initialText);

  useEffect(() => {
    setText(initialText);
  }, [peers, initialText]);

  useEffect(() => {
    if (peers.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [peers, onClose]);

  if (peers.length === 0) return null;

  const targetTitle =
    peers.length === 1 ? peers[0].displayName : `${peers.length} thiết bị đã chọn`;

  const submitText = () => {
    if (!text.trim()) return;
    onSend(peers, text.trim());
    setText('');
    onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitText();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={`Gửi tin nhắn tới ${targetTitle}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-grabber" aria-hidden="true" />
        <div className="modal-header">
          <div className="modal-title-icon">
            <span className="incoming-icon-badge">
              <MessageSquareText size={20} />
            </span>
            <div>
              <h3>Gửi tới {targetTitle}</h3>
              <p className="modal-sub">Nhấn Ctrl/⌘ + Enter để gửi nhanh</p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={17} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <textarea
            className="textarea-field"
            rows={5}
            placeholder="Nhập hoặc dán liên kết, ghi chú, mật khẩu Wi-Fi..."
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                submitText();
              }
            }}
            autoFocus
          />
          <div className="modal-footer modal-footer--split">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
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
