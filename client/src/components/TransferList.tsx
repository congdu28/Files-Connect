import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  RefreshCw,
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
  onResume?: (transferId: string) => void;
  onDismissItem: (transferId: string) => void;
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
    case 'paused':
      return 'Tạm dừng — giữ tiến độ để nối lại';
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

export function TransferList({
  transfers,
  onCancel,
  onResume,
  onDismissItem,
  onClearFinished
}: TransferListProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [confirmingItemId, setConfirmingItemId] = useState<string | null>(null);
  const prevCountRef = useRef(0);

  useEffect(() => {
    if (transfers.length > prevCountRef.current) {
      setCollapsed(false);
      setConfirmingClear(false);
      setConfirmingItemId(null);
    }
    prevCountRef.current = transfers.length;
  }, [transfers.length]);

  const finishedCount = transfers.filter(
    (t) =>
      t.status === 'completed' ||
      t.status === 'rejected' ||
      t.status === 'cancelled' ||
      t.status === 'error'
  ).length;

  useEffect(() => {
    if (!confirmingClear) return;
    const timer = window.setTimeout(() => setConfirmingClear(false), 4500);
    return () => window.clearTimeout(timer);
  }, [confirmingClear]);

  useEffect(() => {
    if (collapsed || finishedCount === 0) {
      setConfirmingClear(false);
    }
  }, [collapsed, finishedCount]);

  useEffect(() => {
    if (!confirmingItemId) return;
    if (collapsed || !transfers.some((t) => t.id === confirmingItemId)) {
      setConfirmingItemId(null);
      return;
    }
    const timer = window.setTimeout(() => setConfirmingItemId(null), 4500);
    return () => window.clearTimeout(timer);
  }, [confirmingItemId, collapsed, transfers]);

  if (transfers.length === 0) return null;

  const activeTransfer = transfers.find(
    (t) =>
      t.status === 'transferring' ||
      t.status === 'connecting' ||
      t.status === 'waiting' ||
      t.status === 'paused'
  );

  const collapsedSummary = activeTransfer
    ? `${activeTransfer.status === 'paused' ? 'Tạm dừng' : 'Đang truyền'} • ${
        activeTransfer.totalBytes > 0
          ? Math.min(100, Math.round((activeTransfer.transferredBytes / activeTransfer.totalBytes) * 100))
          : 0
      }%`
    : `Hoàn tất (${transfers.length}) • Chạm để xem`;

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
      <button
        type="button"
        className="transfer-panel-header"
        onClick={() => setCollapsed((c) => !c)}
        aria-expanded={!collapsed}
        title={collapsed ? 'Mở rộng danh sách tiến trình' : 'Thu gọn danh sách tiến trình'}
      >
        <span className="transfer-header-left">
          <span
            className={`transfer-header-dot ${
              activeTransfer ? 'transfer-header-dot--active' : 'transfer-header-dot--done'
            }`}
            aria-hidden="true"
          />
          <h4 className="tabular-nums">
            {collapsed ? collapsedSummary : `Tiến trình (${transfers.length})`}
          </h4>
        </span>

        <span className="transfer-chevron-pill">
          <span>{collapsed ? 'Mở' : 'Thu gọn'}</span>
          {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </span>
      </button>

      <div
        className={`transfer-panel-body ${collapsed ? 'transfer-panel-body--collapsed' : ''}`}
        aria-hidden={collapsed}
      >
        <div className="transfer-panel-body-inner">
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
                item.status === 'transferring' ||
                item.status === 'paused';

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
                      <div className="transfer-title-text">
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
                      {item.status === 'paused' && item.direction === 'send' && onResume && (
                        <button
                          type="button"
                          className="btn-resume-chip"
                          onClick={() => onResume(item.id)}
                          title="Thử truyền tiếp ngay"
                        >
                          <RefreshCw size={11} />
                          <span>Nối lại</span>
                        </button>
                      )}
                      <span className="transport-badge">
                        {item.transport === 'webrtc' ? 'P2P' : 'LAN'}
                      </span>
                      <button
                        type="button"
                        className="icon-btn icon-btn--xs"
                        onClick={() =>
                          setConfirmingItemId((prev) => (prev === item.id ? null : item.id))
                        }
                        aria-label={isActive ? 'Hủy truyền' : 'Xóa mục này'}
                        title={isActive ? 'Hủy truyền' : 'Xóa mục này'}
                      >
                        <X size={13} />
                      </button>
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
                      {item.status === 'paused' && `${percent}%`}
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

                  {confirmingItemId === item.id && (
                    <div className="transfer-item-confirm">
                      <span className="transfer-confirm-label">
                        {isActive ? 'Hủy tiến trình này?' : 'Xóa mục này?'}
                      </span>
                      <div className="transfer-confirm-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() => setConfirmingItemId(null)}
                        >
                          Không
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger-solid btn-xs"
                          onClick={() => {
                            setConfirmingItemId(null);
                            if (isActive) {
                              onCancel(item.id);
                            } else {
                              onDismissItem(item.id);
                            }
                          }}
                        >
                          {isActive ? 'Hủy truyền' : 'Xóa'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {finishedCount > 0 && (
            <div className="transfer-panel-footer">
              {confirmingClear ? (
                <div className="transfer-confirm-row">
                  <span className="transfer-confirm-label tabular-nums">
                    Xóa {finishedCount} mục đã xong?
                  </span>
                  <div className="transfer-confirm-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setConfirmingClear(false)}
                    >
                      Hủy
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger-solid btn-sm"
                      onClick={() => {
                        setConfirmingClear(false);
                        onClearFinished();
                      }}
                    >
                      Xác nhận xóa
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="transfer-clear-btn"
                  onClick={() => setConfirmingClear(true)}
                >
                  <Trash2 size={14} />
                  <span>Dọn lịch sử đã xong ({finishedCount})</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
