import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Globe, RefreshCw, Users, Wifi, X } from 'lucide-react';
import QRCode from 'qrcode';
import type { ServerInfo } from '../types';
import { copyToClipboard } from '../utils/device';
import { generateRoomCode } from '../utils/format';

interface QrPairModalProps {
  open: boolean;
  customRoom: string | null;
  onClose: () => void;
  onJoinRoom: (roomCode: string) => void;
  onLeaveRoom: () => void;
}

export function QrPairModal({
  open,
  customRoom,
  onClose,
  onJoinRoom,
  onLeaveRoom
}: QrPairModalProps) {
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [selectedIp, setSelectedIp] = useState<string>('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [roomInput, setRoomInput] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);
  const [loadingInfo, setLoadingInfo] = useState<boolean>(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadingInfo(true);
    fetch('/api/info')
      .then((res) => res.json() as Promise<ServerInfo>)
      .then((data) => {
        if (!active) return;
        setServerInfo(data);
        if (!selectedIp && data.primaryLanIp) {
          setSelectedIp(data.primaryLanIp);
        } else if (!selectedIp && data.lanAddresses[0]?.address) {
          setSelectedIp(data.lanAddresses[0].address);
        }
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
  }, [open, selectedIp]);

  const targetUrl = useMemo(() => {
    const protocol = window.location.protocol;
    const currentPort = window.location.port || (serverInfo ? String(serverInfo.port) : '');
    const host =
      selectedIp && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' || /^\d+\.\d+\.\d+\.\d+$/.test(window.location.hostname))
        ? `${selectedIp}${currentPort ? `:${currentPort}` : ''}`
        : window.location.host;

    const url = new URL(`${protocol}//${host}`);
    if (customRoom) {
      url.searchParams.set('room', customRoom);
    }
    return url.toString();
  }, [selectedIp, serverInfo, customRoom]);

  useEffect(() => {
    if (!open || !targetUrl) return;
    let active = true;
    QRCode.toDataURL(targetUrl, {
      width: 240,
      margin: 2,
      color: {
        dark: '#0f172a',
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

  const handleCopy = async () => {
    const ok = await copyToClipboard(targetUrl);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = roomInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length >= 4) {
      onJoinRoom(cleaned);
      setRoomInput('');
    }
  };

  const handleCreateRoom = () => {
    const code = generateRoomCode(6);
    onJoinRoom(code);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-card--wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h3>Kết nối thiết bị qua QR & Mã phòng</h3>
            <p className="modal-sub">
              Quét bằng camera điện thoại để mở nhanh trong cùng Wi-Fi hoặc ghép cặp qua mã phòng.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>

        <div className="qr-grid">
          <div className="qr-box-wrap">
            {qrDataUrl ? (
              <img src={qrDataUrl} alt="QR kết nối Files Connect" className="qr-image" />
            ) : (
              <div className="qr-placeholder">Đang tạo mã QR...</div>
            )}

            <div className="url-copy-row">
              <code className="url-pill" title={targetUrl}>
                {targetUrl}
              </code>
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopy}>
                {copied ? <Check size={15} /> : <Copy size={15} />}
                <span>{copied ? 'Đã chép' : 'Sao chép'}</span>
              </button>
            </div>
          </div>

          <div className="pair-controls">
            <div className="control-block">
              <label className="control-label">
                <Wifi size={15} />
                <span>Địa chỉ IP mạng LAN của máy chủ</span>
              </label>
              {loadingInfo && !serverInfo ? (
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
                  Đang dùng địa chỉ hiện tại ({window.location.host}). Nếu chạy trên máy tính, hãy kết nối Wi-Fi để hiện IP LAN.
                </p>
              )}
            </div>

            <div className="control-block">
              <label className="control-label">
                <Users size={15} />
                <span>Phòng ghép cặp (dùng khi khác mạng hoặc Wi-Fi chặn LAN)</span>
              </label>

              {customRoom ? (
                <div className="active-room-box">
                  <div>
                    <span className="muted-text">Đang ở phòng:</span>
                    <strong className="room-code-display">{customRoom}</strong>
                  </div>
                  <div className="room-actions-inline">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={handleCreateRoom}>
                      <RefreshCw size={14} />
                      <span>Đổi mã</span>
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onLeaveRoom}>
                      <Globe size={14} />
                      <span>Về LAN</span>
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
                  Tham gia
                </button>
              </form>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
