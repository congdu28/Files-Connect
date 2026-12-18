import type { DeviceType } from '../types';

const STORAGE_NAME_KEY = 'files_connect_device_name';

const ADJECTIVES = [
  'Blue',
  'Swift',
  'Silver',
  'Bright',
  'Amber',
  'Crisp',
  'Solar',
  'Coral',
  'Nordic',
  'Cobalt'
];

const NOUNS = [
  'Falcon',
  'Otter',
  'Fox',
  'Lynx',
  'Comet',
  'Cedar',
  'Wave',
  'Spark',
  'Hawk',
  'Breeze'
];

/**
 * Generates an HTTP-safe random ID without relying on crypto.randomUUID(),
 * which is unavailable in non-HTTPS contexts such as http://192.168.x.x.
 */
export function generateId(byteLength = 12): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function detectDeviceProfile(): {
  deviceType: DeviceType;
  os: string;
  browser: string;
} {
  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';

  let os = 'Desktop';
  if (/iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    os = 'iOS';
  } else if (/Android/i.test(ua)) {
    os = 'Android';
  } else if (/Windows/i.test(ua)) {
    os = 'Windows';
  } else if (/Mac OS X|Macintosh/i.test(ua)) {
    os = 'macOS';
  } else if (/Linux/i.test(ua)) {
    os = 'Linux';
  }

  let deviceType: DeviceType = 'desktop';
  if (/iPad|Tablet/i.test(ua) || (os === 'iOS' && navigator.maxTouchPoints > 1 && !/iPhone/i.test(ua))) {
    deviceType = 'tablet';
  } else if (/Mobile|iPhone|Android/i.test(ua)) {
    deviceType = /Android/i.test(ua) && !/Mobile/i.test(ua) ? 'tablet' : 'mobile';
  }

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) {
    browser = 'Edge';
  } else if (/OPR\/|Opera/i.test(ua)) {
    browser = 'Opera';
  } else if (/CriOS|Chrome/i.test(ua)) {
    browser = 'Chrome';
  } else if (/FxiOS|Firefox/i.test(ua)) {
    browser = 'Firefox';
  } else if (/Safari/i.test(ua)) {
    browser = 'Safari';
  }

  return { deviceType, os, browser };
}

function createFriendlyName(os: string): string {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
  return `${adj} ${noun} (${os})`;
}

export function getStoredDeviceName(os: string): string {
  try {
    const saved = localStorage.getItem(STORAGE_NAME_KEY);
    if (saved && saved.trim()) {
      return saved.trim().slice(0, 40);
    }
    const generated = createFriendlyName(os);
    localStorage.setItem(STORAGE_NAME_KEY, generated);
    return generated;
  } catch {
    return createFriendlyName(os);
  }
}

export function saveDeviceName(name: string): string {
  const clean = name.trim().slice(0, 40) || 'Thiết bị của tôi';
  try {
    localStorage.setItem(STORAGE_NAME_KEY, clean);
  } catch {
    // ignore storage errors
  }
  return clean;
}

/**
 * Copies text safely on both HTTPS and plain HTTP LAN origins.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to textarea fallback
    }
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
