import crypto from 'node:crypto';

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface IceServersResponse {
  iceServers: IceServerConfig[];
  hasTurn: boolean;
  ttlSeconds: number;
}

const DEFAULT_STUN_SERVERS: IceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' }
];

const DEFAULT_TTL_SECONDS = 3600;
const CF_CACHE_TTL_MS = 1800 * 1000;

let cfCache: { expiresAt: number; servers: IceServerConfig[] } | null = null;

export function clearIceServersCache(): void {
  cfCache = null;
}

function parseTurnUrls(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function fetchCloudflareTurnServers(): Promise<IceServerConfig[] | null> {
  const keyId = process.env.CF_TURN_KEY_ID?.trim();
  const apiToken = process.env.CF_TURN_API_TOKEN?.trim();
  if (!keyId || !apiToken) return null;

  if (cfCache && Date.now() < cfCache.expiresAt) {
    return cfCache.servers;
  }

  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ ttl: DEFAULT_TTL_SECONDS }),
        signal: AbortSignal.timeout(5000)
      }
    );
    if (!res.ok) return null;

    const data = (await res.json()) as { iceServers?: unknown };
    const rawList = Array.isArray(data.iceServers)
      ? data.iceServers
      : isPlainObject(data.iceServers)
        ? [data.iceServers]
        : [];

    const valid: IceServerConfig[] = [];
    for (const entry of rawList) {
      if (!isPlainObject(entry)) continue;
      const urls = entry.urls;
      const validUrls =
        typeof urls === 'string' ||
        (Array.isArray(urls) && urls.every((u) => typeof u === 'string'));
      if (!validUrls) continue;

      const server: IceServerConfig = { urls: urls as string | string[] };
      if (typeof entry.username === 'string') server.username = entry.username;
      if (typeof entry.credential === 'string') server.credential = entry.credential;
      valid.push(server);
    }

    if (valid.length === 0) return null;

    cfCache = {
      expiresAt: Date.now() + CF_CACHE_TTL_MS,
      servers: valid
    };
    return valid;
  } catch {
    return null;
  }
}

export async function getIceServers(): Promise<IceServersResponse> {
  const servers: IceServerConfig[] = [...DEFAULT_STUN_SERVERS];
  let hasTurn = false;

  // 1. Cloudflare Calls TURN (cached)
  const cfTurn = await fetchCloudflareTurnServers();
  if (cfTurn && cfTurn.length > 0) {
    servers.push(...cfTurn);
    hasTurn = true;
  }

  // 2. Coturn Ephemeral HMAC Shared Secret or Static TURN Credentials
  const turnUrls = parseTurnUrls(process.env.TURN_URLS ?? process.env.TURN_URL);
  const sharedSecret = process.env.TURN_SHARED_SECRET?.trim();

  if (turnUrls.length > 0 && sharedSecret) {
    const expiry = Math.floor(Date.now() / 1000) + DEFAULT_TTL_SECONDS;
    const username = `${expiry}:fc`;
    const credential = crypto.createHmac('sha1', sharedSecret).update(username).digest('base64');
    servers.push({
      urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls,
      username,
      credential
    });
    hasTurn = true;
  } else if (turnUrls.length > 0) {
    const username = process.env.TURN_USERNAME?.trim();
    const credential = process.env.TURN_CREDENTIAL?.trim();
    const staticEntry: IceServerConfig = {
      urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls
    };
    if (username) staticEntry.username = username;
    if (credential) staticEntry.credential = credential;
    servers.push(staticEntry);
    hasTurn = true;
  }

  return {
    iceServers: servers,
    hasTurn,
    ttlSeconds: DEFAULT_TTL_SECONDS
  };
}
