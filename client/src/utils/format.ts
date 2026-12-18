export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** exp;
  return `${val >= 100 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function formatEta(remainingBytes: number, speedBps: number): string {
  if (!Number.isFinite(speedBps) || speedBps <= 1024 || remainingBytes <= 0) return '';
  const seconds = Math.ceil(remainingBytes / speedBps);
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}m ${secs}s`;
}

export const ROOM_NAME_MIN_LENGTH = 2;
export const ROOM_NAME_MAX_LENGTH = 24;
const ROOM_NAME_RE = /^[A-Z0-9][A-Z0-9_-]{1,23}$/;

export function normalizeRoomName(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'D')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '-')
    .replace(/[^A-Z0-9_-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, ROOM_NAME_MAX_LENGTH)
    .replace(/^[-_]+|[-_]+$/g, '');
}

export function isValidRoomName(raw: string): boolean {
  return ROOM_NAME_RE.test(normalizeRoomName(raw));
}

export function generateRoomCode(length = 6): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars (power of 2 for unbiased masking)
  let result = '';
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(length);
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < length; i += 1) {
      result += chars.charAt(bytes[i] & 31);
    }
    return result;
  }
  for (let i = 0; i < length; i += 1) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

/**
 * Rolling-window throughput estimator (1.2s window) for responsive, smooth speed readouts.
 */
export class SpeedTracker {
  private readonly windowMs: number;
  private samples: Array<{ time: number; bytes: number }> = [];

  constructor(windowMs = 1200) {
    this.windowMs = windowMs;
  }

  push(totalBytes: number, now = performance.now()): number {
    this.samples.push({ time: now, bytes: totalBytes });
    const cutoff = now - this.windowMs;

    while (this.samples.length > 2 && this.samples[0].time < cutoff) {
      this.samples.shift();
    }

    if (this.samples.length < 2) {
      return 0;
    }

    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    const dtSec = (last.time - first.time) / 1000;
    if (dtSec <= 0.02) return 0;

    const dBytes = Math.max(0, last.bytes - first.bytes);
    return dBytes / dtSec;
  }
}
