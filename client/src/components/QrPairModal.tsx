import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, LogOut, RefreshCw, Users, Wifi, X } from 'lucide-react';
import QRCode from 'qrcode';
import type { ServerInfo } from '../types';
import { copyToClipboard } from '../utils/device';
import { generateRoomCode } from '../utils/format';

interface QrPairModalProps {
  open: boolean;
  customRoom: string | null;
  initialServerInfo?: ServerInfo | null;
  onClose: () => void;
  onJoinRoom: (roomCode: string) => void;
  onLeaveRoom: () => void;
}

export function QrPairModal({
  open,
  customRoom,
  initialServerInfo = null,
  onClose,
  onJoinRoom,
  onLeaveRoom
}: QrPairModalProps) {
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(initialServerInfo);
  const [selectedIp, setSelectedIp] = useState<string>(
    () => initialServerInfo?.primaryLanIp ?? initialServerInfo?.lanAddresses[0]?.address ?? ''
  );
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [roomInput, setRoomInput] = useState<string>('');
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [copiedRoom, setCopiedRoom] = useState<boolean>(false);
  const [loadingInfo, setLoadingInfo] = useState<boolean>(false);
  const copyUrlTimerRef = useRef<number | null>(null);
  const copyRoomTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyUrlTimerRef.current !== null) window.clearTimeout(copyUrlTimerRef.current);
      if (copyRoomTimerRef.current !== null) window.clearTimeout(copyRoomTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!initialServerInfo) return;
    setServerInfo((prev) => prev ?? initialServerInfo);
    setSelectedIp(
      (prev) =>
        prev ||
        initialServerInfo.primaryLanIp ||
        initialServerInfo.lanAddresses[0]?.address ||
        ''
    );
  }, [initialServerInfo]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadingInfo(true);
    fetch('/api/info')
      .then((res) => res.json() as Promise<ServerInfo>)
      .then((data) => {
        if (!active) return;
        setServerInfo(data);
        setSelectedIp(
          (prev) => prev || data.primaryLanIp || data.lanAddresses[0]?.address || ''
        );
      })
      .catch(() => {
        // ignore fetch error
      })
      .finally(() => {
        if (active) setLoadingInfo(false);
      });

    return () => {
      active = false;
    };
  }, [open]);

  const isVercelCloud = serverInfo?.deploymentMode === 'vercel';

  const targetUrl = useMemo(() => {
    if (isVercelCloud) {
      const url = new URL(window.location.origin);
      if (customRoom) {
        url.searchParams.set('room', customRoom);
      }
      return url.toString();
    }

    const protocol = window.location.protocol;
    const currentPort = window.location.port || (serverInfo ? String(serverInfo.port) : '');
    const host =
      selectedIp &&
      (window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1' ||
        /^\d+\.\d+\.\d+\.\d+$/.test(window.location.hostname))
        ? `${selectedIp}${currentPort ? `:${currentPort}` : ''}`
        : window.location.host;

    const url = new URL(`${protocol}//${host}`);
    if (customRoom) {
      url.searchParams.set('room', customRoom);
    }
    return url.toString();
  }, [isVercelCloud, selectedIp, serverInfo, customRoom]);

  useEffect(() => {
    if (!open || !targetUrl) return;
    let active = true;
    QRCode.toDataURL(targetUrl, {
      width: 240,
      margin: 2,
      color: {
        dark: '#1d1d1f',
        light: '#ffffff'
      }
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [open, targetUrl]);

  if (!open) return null;

  const handleCopyUrl = async () => {
    const ok = await copyToClipboard(targetUrl);
    if (ok) {
      setCopiedUrl(true);
      if (copyUrlTimerRef.current !== null) window.clearTimeout(copyUrlTimerRef.current);
      copyUrlTimerRef.current = window.setTimeout(() => {
        copyUrlTimerRef.current = null;
        setCopiedUrl(false);
      }, 1800);
    }
  };

  const handleCopyRoom = async () => {
    if (!customRoom) return;
    const ok = await copyToClipboard(customRoom);
    if (ok) {
      setCopiedRoom(true);
      if (copyRoomTimerRef.current !== null) window.clearTimeout(copyRoomTimerRef.current);
      copyRoomTimerRef.current = window.setTimeout(() => {
        copyRoomTimerRef.current = null;
        setCopiedRoom(false);
      }, 1800);
    }
  };

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = roomInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length >= 4) {
      onJoinRoom(cleaned);
      setRoomInput('');
      onClose();
    }
  };

  const handleCreateRoom = () => {
    const code = generateRoomCode(6);
    onJoinRoom(code);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-card--wide"
        role="dialog"
        aria-modal="true"
        aria-label="Kết nối thiết bị"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-grabber" aria-hidden="true" />
        <div className="modal-header">
          <div>
            <h3>Kết nối thiết bị</h3>
            <p className="modal-sub">
              Quét mã QR bằng camera điện thoại hoặc dùng mã phòng 6 ký tự.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={17} />
          </button>
        </div>

        <div className="qr-grid">
          <div className="qr-box-wrap">
            {qrDataUrl ? (
              <div className="qr-frame">
                <img src={qrDataUrl} alt="QR kết nối Files Connect" className="qr-image" />
              </div>
            ) : (
              <div className="qr-placeholder">Đang tạo mã QR...</div>
            )}

            <div className="url-copy-row">
              <code className="url-pill" title={targetUrl}>
                {targetUrl}
              </code>
              <button type="button" className="btn btn-secondary btn-sm btn-full" onClick={handleCopyUrl}>
                {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedUrl ? 'Đã sao chép liên kết' : 'Sao chép liên kết'}</span>
              </button>
            </div>
          </div>

          <div className="pair-controls">
            <div className="control-block">
              <label className="control-label">
                <Wifi size={15} />
                <span>
                  {isVercelCloud ? 'Kết nối trực tuyến (HTTPS)' : 'Địa chỉ IP mạng Wi-Fi / LAN'}
                </span>
              </label>
              {isVercelCloud ? (
                <p className="muted-text">
                  Đang chạy trực tuyến (HTTPS) — quét QR hoặc chia sẻ mã phòng để kết nối mọi thiết bị từ bất kỳ đâu.
                </p>
              ) : loadingInfo && !serverInfo ? (
                <p className="muted-text">Đang dò card mạng...</p>
              ) : serverInfo && serverInfo.lanAddresses.length > 0 ? (
                <select
                  className="input-field"
                  value={selectedIp}
                  onChange={(e) => setSelectedIp(e.target.value)}
                >
                  {serverInfo.lanAddresses.map((item) => (
                    <option key={item.address} value={item.address}>
                      {item.address} — {item.interfaceName} {item.preferred ? '(Ưu tiên)' : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="muted-text">
                  Đang dùng địa chỉ hiện tại ({window.location.host}).
                </p>
              )}
            </div>

            <div className="control-block">
              <label className="control-label">
                <Users size={15} />
                <span>Phòng ghép cặp (khi khác mạng hoặc Wi-Fi chặn LAN)</span>
              </label>

              {customRoom ? (
                <div className="active-room-box">
                  <button
                    type="button"
                    className="room-code-btn"
                    onClick={handleCopyRoom}
                    title="Chạm để sao chép mã phòng"
                  >
                    <strong className="room-code-display tabular-nums">{customRoom}</strong>
                    {copiedRoom ? <Check size={14} /> : <Copy size={14} />}
                  </button>

                  <div className="room-actions-inline">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={handleCreateRoom}>
                      <RefreshCw size={13} />
                      <span>Đổi mã</span>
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
                <button type="button" className="btn btn-primary btn-full" onClick={handleCreateRoom}>
                  Tạo mã phòng 6 ký tự
                </button>
              )}

              <form className="join-room-form" onSubmit={handleJoinSubmit}>
                <input
                  type="text"
                  className="input-field"
                  placeholder="Nhập mã phòng (VD: AB3K9Z)"
                  value={roomInput}
                  maxLength={12}
                  onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                />
                <button
                  type="submit"
                  className="btn btn-secondary"
                  disabled={roomInput.trim().length < 4}
                >
                  Vào
                </button>
              </form>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
