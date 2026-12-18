import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Express } from 'express';
import type { WebSocketServer } from 'ws';
import { getLanAddresses } from './network.js';
import { createRelayRouter } from './relay.js';
import { attachSignaling } from './signaling.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDistDir = path.resolve(__dirname, '../../client/dist');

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

export function createAppServer(options: CreateAppServerOptions = {}): AppServerBundle {
  const isVercel = Boolean(process.env.VERCEL);
  const port = options.port ?? 3000;
  const maxRelayLimit = isVercel ? Math.floor(4.2 * 1024 * 1024) : null;

  const app = express();
  app.disable('x-powered-by');
  app.use(cors());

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
      hostname: isVercel ? 'vercel-cloud' : os.hostname(),
      port: effectivePort,
      serverPort: port,
      lanAddresses,
      primaryLanIp,
      deploymentMode: isVercel ? 'vercel' : 'local',
      maxRelayFileBytes: isVercel ? 4 * 1024 * 1024 : null
    });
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
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;

  const wss = attachSignaling(server, { graceHoldMs: options.graceHoldMs });

  return { app, server, wss, hasClientDist };
}
