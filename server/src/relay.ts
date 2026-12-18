import { Transform } from 'node:stream';
import { Router, type Request, type Response } from 'express';

interface FileMetadata {
  name: string;
  size: number | null;
  type: string;
}

interface PendingRelay {
  key: string;
  timer: NodeJS.Timeout;
  paired: boolean;
  postReq?: Request;
  postRes?: Response;
  getReq?: Request;
  getRes?: Response;
  meta?: FileMetadata;
  cleanupPost?: () => void;
  cleanupGet?: () => void;
}

class LimitExceededError extends Error {
  constructor() {
    super('File exceeds cloud relay limit (4 MB). Please use P2P WebRTC mode.');
    this.name = 'LimitExceededError';
  }
}

const TRANSFER_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const FILE_INDEX_RE = /^\d{1,3}$/;
const MIME_TYPE_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;
const EXECUTABLE_MIME_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/javascript',
  'application/javascript',
  'text/xml',
  'application/xml'
]);
const RENDEZVOUS_TIMEOUT_MS = 45_000;
const MAX_PENDING_RELAYS = 100;

/**
 * Build an RFC 5987 Content-Disposition header so ASCII and UTF-8 (Vietnamese)
 * filenames download properly across desktop and mobile browsers.
 */
function buildContentDisposition(rawName: string): string {
  const cleanName = rawName.replace(/[\r\n"/\\]/g, '_').trim() || 'download';
  const asciiFallback = cleanName.replace(/[^\x20-\x7E]/g, '_') || 'download';
  const encodedUtf8 = encodeURIComponent(cleanName).replace(
    /['()*!]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

function safeDecodeFileName(raw: string | undefined): string {
  if (!raw) return 'file';
  try {
    return decodeURIComponent(raw).slice(0, 255);
  } catch {
    return raw.slice(0, 255);
  }
}

function sanitizeMimeType(raw: string | undefined): string {
  if (!raw) return 'application/octet-stream';
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!MIME_TYPE_RE.test(base) || EXECUTABLE_MIME_TYPES.has(base)) {
    return 'application/octet-stream';
  }
  return base;
}

function parsePositiveInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;
}

function createByteLimitTransform(maxBytes: number): Transform {
  let received = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.byteLength;
      if (received > maxBytes) {
        callback(new LimitExceededError());
        return;
      }
      callback(null, chunk);
    }
  });
}

export interface RelayRouterOptions {
  maxFileBytes?: number | null;
}

/**
 * Creates a zero-buffer HTTP streaming relay router.
 * POST /api/relay/:transferId/:fileIndex pipes directly to GET /api/relay/:transferId/:fileIndex.
 */
export function createRelayRouter(options: RelayRouterOptions = {}): Router {
  const router = Router();
  const pending = new Map<string, PendingRelay>();
  const maxFileBytes = options.maxFileBytes ?? null;

  function validateParams(req: Request, res: Response): string | null {
    const transferId = String(req.params.transferId ?? '');
    const fileIndex = String(req.params.fileIndex ?? '');
    const numericIndex = Number(fileIndex);
    if (
      !TRANSFER_ID_RE.test(transferId) ||
      !FILE_INDEX_RE.test(fileIndex) ||
      !Number.isInteger(numericIndex) ||
      numericIndex < 0 ||
      numericIndex > 999
    ) {
      res.status(400).json({ error: 'Invalid transferId or fileIndex' });
      return null;
    }
    return `${transferId}:${fileIndex}`;
  }

  function removeEntry(entry: PendingRelay): void {
    clearTimeout(entry.timer);
    if (pending.get(entry.key) === entry) {
      pending.delete(entry.key);
    }
    entry.cleanupPost?.();
    entry.cleanupGet?.();
  }

  function pairAndStream(entry: PendingRelay): void {
    if (entry.paired || !entry.postReq || !entry.postRes || !entry.getReq || !entry.getRes) {
      return;
    }
    entry.paired = true;
    clearTimeout(entry.timer);
    if (pending.get(entry.key) === entry) {
      pending.delete(entry.key);
    }
    entry.cleanupPost?.();
    entry.cleanupGet?.();

    const { postReq, postRes, getReq, getRes } = entry;
    const meta = entry.meta ?? { name: 'file', size: null, type: 'application/octet-stream' };
    const safeType = sanitizeMimeType(meta.type);

    getRes.status(200);
    getRes.setHeader('Content-Type', safeType);
    getRes.setHeader('Content-Disposition', buildContentDisposition(meta.name));
    getRes.setHeader('Cache-Control', 'no-store');
    getRes.setHeader('X-Content-Type-Options', 'nosniff');
    if (meta.size !== null) {
      getRes.setHeader('Content-Length', String(meta.size));
    }

    let finished = false;
    const limiter = maxFileBytes !== null ? createByteLimitTransform(maxFileBytes) : null;

    const cleanupStreams = (err?: unknown) => {
      if (finished) return;
      finished = true;

      if (err) {
        postReq.unpipe();
        if (limiter && !limiter.destroyed) limiter.destroy();
        if (!postReq.destroyed) postReq.destroy();
        if (!getRes.destroyed) getRes.destroy();

        const isLimit = err instanceof LimitExceededError;
        if (!postRes.headersSent) {
          postRes.status(isLimit ? 413 : 502).json({
            error: isLimit ? err.message : 'Transfer interrupted'
          });
        } else if (!postRes.writableEnded) {
          postRes.end();
        }
      }
    };

    const onGetClose = () => {
      if (!finished && !getRes.writableFinished) {
        cleanupStreams(new Error('Receiver disconnected'));
      }
    };

    const onPostAborted = () => {
      if (!finished) {
        cleanupStreams(new Error('Sender aborted'));
      }
    };

    const onStreamError = (err: Error) => cleanupStreams(err);

    getRes.on('close', onGetClose);
    getRes.on('error', onStreamError);
    getReq.on('error', onStreamError);
    postReq.on('aborted', onPostAborted);
    postReq.on('error', onStreamError);
    limiter?.on('error', onStreamError);

    getRes.on('finish', () => {
      if (finished) return;
      finished = true;
      if (!postRes.headersSent) {
        postRes.status(200).json({ ok: true });
      }
    });

    postReq.socket?.setNoDelay(true);
    getRes.socket?.setNoDelay(true);
    getRes.flushHeaders();
    if (limiter) {
      postReq.pipe(limiter).pipe(getRes);
    } else {
      postReq.pipe(getRes);
    }
  }

  router.post('/:transferId/:fileIndex', (req: Request, res: Response) => {
    const key = validateParams(req, res);
    if (!key) return;

    const rawName = req.header('x-file-name') ?? (req.query.name as string | undefined);
    const rawSize =
      req.header('x-file-size') ?? req.header('content-length') ?? (req.query.size as string | undefined);
    const rawType = req.header('x-file-type') ?? (req.query.type as string | undefined);

    const meta: FileMetadata = {
      name: safeDecodeFileName(rawName),
      size: parsePositiveInt(rawSize),
      type: sanitizeMimeType(rawType)
    };

    if (maxFileBytes !== null && meta.size !== null && meta.size > maxFileBytes) {
      res.status(413).json({
        error: 'File exceeds cloud relay limit (4 MB). Please use P2P WebRTC mode.'
      });
      return;
    }

    let entry = pending.get(key);
    if (entry && (entry.postReq || entry.paired)) {
      res.status(409).json({ error: 'Uploader already connected for this file' });
      return;
    }

    if (!entry) {
      if (pending.size >= MAX_PENDING_RELAYS) {
        res.status(503).json({ error: 'Relay server busy, please try again' });
        return;
      }

      const timer = setTimeout(() => {
        if (entry && !entry.paired) {
          removeEntry(entry);
          if (!res.headersSent) {
            res.status(408).json({ error: 'Receiver did not connect in time' });
          }
        }
      }, RENDEZVOUS_TIMEOUT_MS);
      timer.unref();

      entry = {
        key,
        paired: false,
        timer
      };
      pending.set(key, entry);
    }

    entry.postReq = req;
    entry.postRes = res;
    entry.meta = meta;

    const onEarlyClose = () => {
      if (entry && !entry.paired && !res.writableEnded) {
        removeEntry(entry);
        if (entry.getRes && !entry.getRes.headersSent) {
          entry.getRes.status(499).json({ error: 'Sender cancelled before pairing' });
        }
      }
    };

    req.on('aborted', onEarlyClose);
    res.on('close', onEarlyClose);
    entry.cleanupPost = () => {
      req.off('aborted', onEarlyClose);
      res.off('close', onEarlyClose);
    };

    if (entry.getReq && entry.getRes) {
      pairAndStream(entry);
    }
  });

  router.get('/:transferId/:fileIndex', (req: Request, res: Response) => {
    const key = validateParams(req, res);
    if (!key) return;

    let entry = pending.get(key);
    if (entry && (entry.getRes || entry.paired)) {
      res.status(409).json({ error: 'Downloader already connected for this file' });
      return;
    }

    if (!entry) {
      if (pending.size >= MAX_PENDING_RELAYS) {
        res.status(503).json({ error: 'Relay server busy, please try again' });
        return;
      }

      const fallbackMeta: FileMetadata = {
        name: safeDecodeFileName(req.query.name as string | undefined),
        size: parsePositiveInt(req.query.size as string | undefined),
        type: sanitizeMimeType(req.query.type as string | undefined)
      };

      const timer = setTimeout(() => {
        if (entry && !entry.paired) {
          removeEntry(entry);
          if (!res.headersSent) {
            res.status(404).json({ error: 'Sender did not connect in time' });
          }
        }
      }, RENDEZVOUS_TIMEOUT_MS);
      timer.unref();

      entry = {
        key,
        paired: false,
        meta: fallbackMeta,
        timer
      };
      pending.set(key, entry);
    }

    entry.getReq = req;
    entry.getRes = res;

    const onEarlyClose = () => {
      if (entry && !entry.paired && !res.writableEnded) {
        removeEntry(entry);
        if (entry.postRes && !entry.postRes.headersSent) {
          entry.postRes.status(499).json({ error: 'Receiver cancelled before pairing' });
        }
      }
    };

    res.on('close', onEarlyClose);
    entry.cleanupGet = () => {
      res.off('close', onEarlyClose);
    };

    if (entry.postReq && entry.postRes) {
      pairAndStream(entry);
    }
  });

  return router;
}
