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

const TRANSFER_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const FILE_INDEX_RE = /^\d+$/;
const RENDEZVOUS_TIMEOUT_MS = 45_000;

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
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parsePositiveInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;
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
    if (!TRANSFER_ID_RE.test(transferId) || !FILE_INDEX_RE.test(fileIndex)) {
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

    getRes.status(200);
    getRes.setHeader('Content-Type', meta.type || 'application/octet-stream');
    getRes.setHeader('Content-Disposition', buildContentDisposition(meta.name));
    getRes.setHeader('Cache-Control', 'no-store');
    getRes.setHeader('X-Content-Type-Options', 'nosniff');
    if (meta.size !== null) {
      getRes.setHeader('Content-Length', String(meta.size));
    }

    let finished = false;

    const cleanupStreams = (err?: unknown) => {
      if (finished) return;
      finished = true;

      if (err) {
        if (!postReq.destroyed) postReq.destroy();
        if (!getRes.destroyed) getRes.destroy();
        if (!postRes.headersSent) {
          postRes.status(502).json({ error: 'Transfer interrupted' });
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

    const onPostError = (err: Error) => cleanupStreams(err);
    const onGetError = (err: Error) => cleanupStreams(err);

    getRes.on('close', onGetClose);
    getRes.on('error', onGetError);
    getReq.on('error', onGetError);
    postReq.on('aborted', onPostAborted);
    postReq.on('error', onPostError);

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
    postReq.pipe(getRes);
  }

  router.post('/:transferId/:fileIndex', (req: Request, res: Response) => {
    const key = validateParams(req, res);
    if (!key) return;

    const rawName = req.header('x-file-name') ?? (req.query.name as string | undefined);
    const rawSize = req.header('x-file-size') ?? req.header('content-length') ?? (req.query.size as string | undefined);
    const rawType = req.header('x-file-type') ?? (req.query.type as string | undefined);

    const meta: FileMetadata = {
      name: safeDecodeFileName(rawName),
      size: parsePositiveInt(rawSize),
      type: rawType || 'application/octet-stream'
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
      entry = {
        key,
        paired: false,
        timer: setTimeout(() => {
          if (entry && !entry.paired) {
            removeEntry(entry);
            if (!res.headersSent) {
              res.status(408).json({ error: 'Receiver did not connect in time' });
            }
          }
        }, RENDEZVOUS_TIMEOUT_MS)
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
      const fallbackMeta: FileMetadata = {
        name: safeDecodeFileName(req.query.name as string | undefined),
        size: parsePositiveInt(req.query.size as string | undefined),
        type: (req.query.type as string | undefined) || 'application/octet-stream'
      };

      entry = {
        key,
        paired: false,
        meta: fallbackMeta,
        timer: setTimeout(() => {
          if (entry && !entry.paired) {
            removeEntry(entry);
            if (!res.headersSent) {
              res.status(404).json({ error: 'Sender did not connect in time' });
            }
          }
        }, RENDEZVOUS_TIMEOUT_MS)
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
