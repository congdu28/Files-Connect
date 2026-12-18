import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Trash2,
  X,
  XCircle
} from 'lucide-react';
import type { TransferItem } from '../types';
import { triggerBrowserDownload } from '../services/webrtcTransfer';
import { formatBytes, formatEta, formatSpeed } from '../utils/format';

interface TransferListProps {
  transfers: TransferItem[];
  onCancel: (transferId: string) => void;
  onClearFinished: () => void;
}

function getStatusLabel(item: TransferItem): string {
  switch (item.status) {
    case 'waiting':
      return 'Đang chờ chấp nhận...';
    case 'connecting':
      return 'Đang kết nối...';
    case 'transferring':
      return `Đang truyền (${item.currentFileIndex + 1}/${item.files.length})`;
    case 'completed':
      return 'Hoàn tất';
    case 'rejected':
      return 'Đã từ chối';
    case 'cancelled':
      return 'Đã hủy';
    case 'error':
      return item.errorMessage || 'Lỗi truyền tải';
  }
}

export function TransferList({ transfers, onCancel, onClearFinished }: TransferListProps) {
  const [collapsed, setCollapsed] = useState(false);
  const prevCountRef = useRef(0);

  useEffect(() => {
    if (transfers.length > prevCountRef.current) {
      setCollapsed(false);
    }
    prevCountRef.current = transfers.length;
  }, [transfers.length]);

  if (transfers.length === 0) return null;

  const hasFinished = transfers.some(
    (t) =>
      t.status === 'completed' ||
      t.status === 'rejected' ||
      t.status === 'cancelled' ||
      t.status === 'error'
  );

  const activeTransfer = transfers.find(
    (t) => t.status === 'transferring' || t.status === 'connecting' || t.status === 'waiting'
  );

  const collapsedSummary = activeTransfer
    ? `Đang truyền • ${
        activeTransfer.totalBytes > 0
          ? Math.min(100, Math.round((activeTransfer.transferredBytes / activeTransfer.totalBytes) * 100))
          : 0
      }%`
    : `Hoạt động (${transfers.length})`;

  const handleDownloadAll = (item: TransferItem) => {
    item.downloadLinks.forEach((dl, idx) => {
      window.setTimeout(() => {
        triggerBrowserDownload(dl.url, dl.name);
      }, idx * 140);
    });
  };

  return (
    <aside
      className={`transfer-panel ${collapsed ? 'transfer-panel--collapsed' : ''}`}
      aria-label="Danh sách truyền file"
    >
      <div className="transfer-panel-header">
        <div className="transfer-header-left">
          <h4 className="tabular-nums">
            {collapsed ? collapsedSummary : `Tiến trình (${transfers.length})`}
          </h4>
        </div>

        <div className="transfer-header-actions">
          {!collapsed && hasFinished && (
            <button type="button" className="btn-link" onClick={onClearFinished}>
              <Trash2 size={13} />
              <span>Dọn</span>
            </button>
          )}
          <button
            type="button"
            className="icon-btn icon-btn--xs"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Mở rộng' : 'Thu gọn'}
            title={collapsed ? 'Mở rộng' : 'Thu gọn'}
          >
            {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="transfer-items">
          {transfers.map((item) => {
            const percent =
              item.totalBytes > 0
                ? Math.min(100, Math.round((item.transferredBytes / item.totalBytes) * 100))
                : item.status === 'completed'
                  ? 100
                  : 0;
            const remaining = Math.max(0, item.totalBytes - item.transferredBytes);
            const eta = item.status === 'transferring' ? formatEta(remaining, item.speedBps) : '';
            const isActive =
              item.status === 'waiting' ||
              item.status === 'connecting' ||
              item.status === 'transferring';

            return (
              <div key={item.id} className={`transfer-card transfer-card--${item.status}`}>
                <div className="transfer-top">
                  <div className="transfer-title">
                    <span className={`dir-badge dir-badge--${item.direction}`}>
                      {item.direction === 'send' ? (
                        <ArrowUpRight size={15} />
                      ) : (
                        <ArrowDownLeft size={15} />
                      )}
                    </span>
                    <div>
                      <div className="transfer-peer">
                        {item.direction === 'send' ? `Tới ${item.peerName}` : `Từ ${item.peerName}`}
                      </div>
                      <div className="transfer-file-summary">
                        {item.files.length === 1
                          ? item.files[0].name
                          : `${item.files.length} tệp (${formatBytes(item.totalBytes)})`}
                      </div>
                    </div>
                  </div>

                  <div className="transfer-badges">
                    <span className="transport-badge">
                      {item.transport === 'webrtc' ? 'P2P' : 'LAN'}
                    </span>
                    {isActive && (
                      <button
                        type="button"
                        className="icon-btn icon-btn--xs"
                        onClick={() => onCancel(item.id)}
                        title="Hủy truyền"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="progress-track">
                  <div
                    className={`progress-fill ${
                      item.status === 'transferring' ? 'progress-fill--shimmer' : ''
                    }`}
                    style={{ width: `${percent}%` }}
                  />
                </div>

                <div className="transfer-bottom">
                  <span className="transfer-status-text">
                    {item.status === 'completed' && <CheckCircle2 size={14} className="text-ok" />}
                    {(item.status === 'error' || item.status === 'rejected') && (
                      <XCircle size={14} className="text-err" />
                    )}
                    <span>{getStatusLabel(item)}</span>
                  </span>

                  <span className="transfer-stats tabular-nums">
                    {item.status === 'transferring' && (
                      <>
                        {formatSpeed(item.speedBps)}
                        {eta ? ` • ~${eta}` : ''} • {percent}%
                      </>
                    )}
                    {item.status === 'completed' && formatBytes(item.totalBytes)}
                  </span>
                </div>

                {item.direction === 'receive' && item.downloadLinks.length > 0 && (
                  <div className="retry-downloads">
                    {item.downloadLinks.length >= 2 && (
                      <button
                        type="button"
                        className="btn-download-chip btn-download-chip--all"
                        onClick={() => handleDownloadAll(item)}
                      >
                        <Download size={12} />
                        <span>Tải tất cả ({item.downloadLinks.length})</span>
                      </button>
                    )}
                    {item.downloadLinks.map((dl, idx) => (
                      <button
                        key={`${dl.name}-${idx}`}
                        type="button"
                        className="btn-download-chip"
                        onClick={() => triggerBrowserDownload(dl.url, dl.name)}
                        title="Tải lại tệp"
                      >
                        <Download size={12} />
                        <span>{dl.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
