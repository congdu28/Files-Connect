import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { getLanAddresses } from './network.js';
import { createRelayRouter } from './relay.js';
import { attachSignaling } from './signaling.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDistDir = path.resolve(__dirname, '../../client/dist');

const rawPort = Number(process.env.PORT ?? 3000);
const PORT = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 3000;
const HOST = process.env.HOST ?? '0.0.0.0';

const app = express();
app.disable('x-powered-by');
app.use(cors());

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: Date.now() });
});

app.get('/api/info', (req, res) => {
  const lanAddresses = getLanAddresses();
  const primaryLanIp = lanAddresses[0]?.address ?? null;
  const hostHeader = req.get('host') ?? '';
  const headerPortMatch = hostHeader.match(/:(\d+)$/);
  const effectivePort = headerPortMatch ? Number(headerPortMatch[1]) : PORT;

  res.json({
    hostname: os.hostname(),
    port: effectivePort,
    serverPort: PORT,
    lanAddresses,
    primaryLanIp
  });
});

app.use('/api/relay', createRelayRouter());

if (fs.existsSync(clientDistDir)) {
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
attachSignaling(server);

server.listen(PORT, HOST, () => {
  const lanAddresses = getLanAddresses();
  const primaryLanIp = lanAddresses[0]?.address;

  console.log('\n========================================');
  console.log('  Files Connect Server is running!');
  console.log('========================================');
  console.log(`  Local : http://localhost:${PORT}`);
  if (primaryLanIp) {
    console.log(`  LAN   : http://${primaryLanIp}:${PORT}`);
  }
  if (lanAddresses.length > 1) {
    console.log('  Other interfaces:');
    for (const addr of lanAddresses.slice(1)) {
      console.log(`    - http://${addr.address}:${PORT} (${addr.interfaceName})`);
    }
  }
  console.log(`  Static UI : ${fs.existsSync(clientDistDir) ? 'serving client/dist' : 'API/WS only (run Vite dev server for UI)'}`);
  console.log('========================================\n');
});
