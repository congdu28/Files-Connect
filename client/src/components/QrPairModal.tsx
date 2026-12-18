import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Hash, QrCode, Wifi, X } from 'lucide-react';
import QRCode from 'qrcode';
import type { ServerInfo } from '../types';
import { copyToClipboard } from '../utils/device';

interface QrPairModalProps {
  open: boolean;
  customRoom: string | null;
  initialServerInfo?: ServerInfo | null;
  onClose: () => void;
  onOpenRoom: () => void;
}

export function QrPairModal({
  open,
  customRoom,
  initialServerInfo = null,
  onClose,
  onOpenRoom
}: QrPairModalProps) {
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(initialServerInfo);
  const [selectedIp, setSelectedIp] = useState<string>(
    () => initialServerInfo?.primaryLanIp ?? initialServerInfo?.lanAddresses[0]?.address ?? ''
  );
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [loadingInfo, setLoadingInfo] = useState<boolean>(false);
  const copyUrlTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyUrlTimerRef.current !== null) window.clearTimeout(copyUrlTimerRef.current);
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

  return (
    <div className="modal-backdrop modal-backdrop--center" onClick={onClose}>
      <div
        className="modal-card modal-card--qr"
        role="dialog"
        aria-modal="true"
        aria-label="Quét mã QR để kết nối"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-grabber" aria-hidden="true" />
        <div className="modal-header">
          <div className="modal-title-icon">
            <span className="incoming-icon-badge">
              <QrCode size={20} />
            </span>
            <div>
              <h3>Quét mã QR để kết nối</h3>
              <p className="modal-sub">
                Dùng camera điện thoại quét mã QR bên dưới để mở nhanh trên thiết bị khác.
              </p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={17} />
          </button>
        </div>

        <div className="qr-modal-stack">
          <div className="qr-box-wrap">
            {customRoom && (
              <div className="qr-room-chip">
                <span className="room-live-dot room-live-dot--sm" aria-hidden="true" />
                <span className="tabular-nums">Đang kèm mã phòng: {customRoom}</span>
              </div>
            )}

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

          <div className="control-block">
            <label className="control-label">
              <Wifi size={15} />
              <span>
                {isVercelCloud ? 'Kết nối trực tuyến (HTTPS)' : 'Địa chỉ IP mạng Wi-Fi / LAN'}
              </span>
            </label>
            {isVercelCloud ? (
              <p className="muted-text">
                Đang chạy trực tuyến (HTTPS) — quét QR hoặc chia sẻ liên kết để kết nối mọi thiết bị từ bất kỳ đâu.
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

          <div className="modal-switch-row">
            <button type="button" className="btn btn-ghost btn-sm btn-full" onClick={onOpenRoom}>
              <Hash size={14} />
              <span>Nhập hoặc tạo mã phòng 6 ký tự</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
