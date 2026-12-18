import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Express } from 'express';
import type { WebSocketServer } from 'ws';
import { getIceServers } from './ice.js';
import { getLanAddresses } from './network.js';
import { createRelayRouter } from './relay.js';
import { attachSignaling } from './signaling.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDistDir = path.resolve(__dirname, '../../client/dist');

const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' ws: wss:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'"
].join('; ');

export interface CreateAppServerOptions {
  serveStatic?: boolean;
  port?: number;
  graceHoldMs?: number;
}

export interface AppServerBundle {
  app: Express;
  server: http.Server;
  wss: WebSocketServer;
  hasClientDist: boolean;
}

function isSameOriginHeader(originHeader: string | undefined, hostHeader: string | undefined): boolean {
  if (!originHeader) return true;
  if (!hostHeader) return false;
  try {
    const parsedOrigin = new URL(originHeader);
    return parsedOrigin.host.toLowerCase() === hostHeader.trim().toLowerCase();
  } catch {
    return false;
  }
}

export function createAppServer(options: CreateAppServerOptions = {}): AppServerBundle {
  const isVercel = Boolean(process.env.VERCEL);
  const port = options.port ?? 3000;
  const maxRelayLimit = isVercel ? Math.floor(4.2 * 1024 * 1024) : null;

  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', CSP_POLICY);
    next();
  });

  app.use((req, res, next) => {
    const hostHeader = req.get('x-forwarded-host') ?? req.get('host');
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, false);
          return;
        }
        callback(null, isSameOriginHeader(origin, hostHeader));
      },
      methods: ['GET', 'POST', 'OPTIONS']
    })(req, res, next);
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      mode: isVercel ? 'vercel' : 'local',
      timestamp: Date.now()
    });
  });

  app.get('/api/info', (req, res) => {
    const lanAddresses = isVercel ? [] : getLanAddresses();
    const primaryLanIp = isVercel ? null : (lanAddresses[0]?.address ?? null);
    const hostHeader = req.get('host') ?? '';
    const headerPortMatch = hostHeader.match(/:(\d+)$/);
    const effectivePort = headerPortMatch ? Number(headerPortMatch[1]) : port;

    res.json({
      port: effectivePort,
      serverPort: port,
      lanAddresses,
      primaryLanIp,
      deploymentMode: isVercel ? 'vercel' : 'local',
      maxRelayFileBytes: isVercel ? 4 * 1024 * 1024 : null
    });
  });

  app.get('/api/ice-servers', async (_req, res) => {
    try {
      const payload = await getIceServers();
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.json(payload);
    } catch {
      res.status(500).json({ error: 'Unable to load ICE configuration' });
    }
  });

  app.use('/api/relay', createRelayRouter({ maxFileBytes: maxRelayLimit }));

  const hasClientDist = Boolean(options.serveStatic && fs.existsSync(clientDistDir));
  if (hasClientDist) {
    app.use(express.static(clientDistDir));

    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;

  const wss = attachSignaling(server, { graceHoldMs: options.graceHoldMs });

  return { app, server, wss, hasClientDist };
}
