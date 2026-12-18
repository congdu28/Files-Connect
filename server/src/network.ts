import os from 'node:os';

export interface LanAddress {
  address: string;
  interfaceName: string;
  preferred: boolean;
}

const VIRTUAL_IFACE_PATTERN =
  /vethernet|wsl|docker|vmware|virtualbox|vbox|tailscale|zerotier|loopback|hyper-v|tun|tap|hamachi|npcap/i;

const PREFERRED_IFACE_PATTERN = /wi-?fi|wlan|ethernet|eth\d|en\d/i;

/**
 * Score a network interface + IPv4 address so real Wi-Fi/Ethernet adapters
 * rank ahead of virtual adapters (WSL, Docker, Hyper-V, VPNs, etc.).
 */
function scoreInterface(interfaceName: string, address: string): number {
  let score = 0;

  if (VIRTUAL_IFACE_PATTERN.test(interfaceName)) {
    score -= 100;
  } else if (PREFERRED_IFACE_PATTERN.test(interfaceName)) {
    score += 50;
  }

  if (address.startsWith('192.168.')) {
    score += 30;
  } else if (address.startsWith('10.')) {
    score += 20;
  } else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) {
    score += 5;
  }

  return score;
}

/**
 * Discover non-internal IPv4 LAN addresses, excluding link-local (169.254.x.x),
 * ordered from most likely physical LAN adapter to virtual adapters.
 */
export function getLanAddresses(): LanAddress[] {
  const interfaces = os.networkInterfaces();
  const candidates: Array<LanAddress & { score: number }> = [];

  for (const [interfaceName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;

    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (entry.address.startsWith('169.254.')) continue;

      const score = scoreInterface(interfaceName, entry.address);
      candidates.push({
        address: entry.address,
        interfaceName,
        preferred: false,
        score
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));

  return candidates.map((item, idx) => ({
    address: item.address,
    interfaceName: item.interfaceName,
    preferred: idx === 0
  }));
}

/**
 * Normalize an IP address (strip IPv4-mapped IPv6 prefix `::ffff:` and zone IDs).
 */
export function normalizeIp(rawIp: string | undefined): string {
  if (!rawIp) return 'unknown';
  let ip = rawIp.trim();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  return ip;
}

/**
 * Check whether a client IP is a private LAN or loopback address.
 * Used so localhost on the host PC and phones on 192.168.x.x share `lan:local`.
 */
export function isPrivateOrLoopbackIp(rawIp: string): boolean {
  const ip = normalizeIp(rawIp);

  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') {
    return true;
  }

  if (ip.startsWith('10.') || ip.startsWith('192.168.')) {
    return true;
  }

  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) {
    return true;
  }

  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) {
    return true;
  }

  return false;
}

/**
 * Expand compressed IPv6 addresses and extract the first 4 hextets (/64 prefix)
 * so devices on the same home/mobile Wi-Fi IPv6 network share a discovery group.
 */
export function expandIpv6Prefix64(rawIp: string): string | null {
  const ip = normalizeIp(rawIp).toLowerCase();
  if (!ip.includes(':')) return null;

  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];

  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (halves.length === 2 && missing < 0) return null;

  const groups = [
    ...left,
    ...Array.from({ length: Math.max(0, missing) }, () => '0'),
    ...right
  ].map((g) => g.padStart(4, '0'));

  if (groups.length !== 8) return null;
  return groups.slice(0, 4).join(':');
}

/**
 * Compute default discovery group key for a client IP.
 */
export function getNetworkGroupKey(rawIp: string): string {
  const ip = normalizeIp(rawIp);
  if (isPrivateOrLoopbackIp(ip)) {
    return 'lan:local';
  }
  if (ip.includes(':')) {
    const prefix64 = expandIpv6Prefix64(ip);
    if (prefix64) {
      return `net6:${prefix64}`;
    }
  }
  return `net:${ip}`;
}
