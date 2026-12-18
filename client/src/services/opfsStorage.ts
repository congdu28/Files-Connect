import { generateId } from '../utils/device';

const OPFS_TEMP_DIR = 'fc-temp';
const OPFS_MIN_FILE_BYTES = 32 * 1024 * 1024;
const OPFS_QUOTA_HEADROOM_BYTES = 32 * 1024 * 1024;
const MEMORY_COMPACT_THRESHOLD_BYTES = 16 * 1024 * 1024;
const STALE_FILE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const WORKER_RPC_TIMEOUT_MS = 4000;

interface OpfsWritableStream {
  write(data: { type: 'write'; position: number; data: ArrayBuffer }): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

interface OpfsFileHandle {
  getFile(): Promise<File>;
  createWritable?: (options?: { keepExistingData?: boolean }) => Promise<OpfsWritableStream>;
}

interface OpfsDirectoryHandle {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandle>;
  removeEntry(name: string): Promise<void>;
  keys?: () => AsyncIterator<string>;
}

export interface FinalizedFile {
  url: string;
  size: number;
  opfsFileName?: string;
}

export interface PausedSinkState {
  receivedBytes: number;
  opfsFileName?: string;
  memoryParts?: BlobPart[];
}

export interface ResumeSinkOptions {
  offset: number;
  opfsFileName?: string;
  memoryParts?: BlobPart[];
}

export interface FileReceiveSink {
  readonly mode: 'opfs-worker' | 'opfs-writable' | 'memory';
  readonly initialOffset: number;
  writeAt(offset: number, chunk: ArrayBuffer): void;
  pause(): Promise<PausedSinkState>;
  finalize(): Promise<FinalizedFile>;
  abort(): Promise<void>;
}

async function getOpfsTempDir(create = false): Promise<OpfsDirectoryHandle | null> {
  try {
    const storage = (navigator as unknown as {
      storage?: { getDirectory?: () => Promise<OpfsDirectoryHandle> };
    }).storage;
    if (!storage || typeof storage.getDirectory !== 'function') {
      return null;
    }
    const root = await storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_TEMP_DIR, { create });
  } catch {
    return null;
  }
}

export async function deleteOpfsTempFile(fileName: string | undefined): Promise<void> {
  if (!fileName) return;
  try {
    const dir = await getOpfsTempDir(false);
    if (dir) {
      await dir.removeEntry(fileName);
    }
  } catch {
    // ignore missing or unsupported OPFS
  }
}

export async function cleanupStaleOpfsFiles(): Promise<void> {
  try {
    const dir = await getOpfsTempDir(false);
    if (!dir || typeof dir.keys !== 'function') return;

    const now = Date.now();
    const iter = dir.keys();
    while (true) {
      const next = await iter.next();
      if (next.done) break;
      const entryName = next.value;
      const match = /^fc_(\d+)_[a-zA-Z0-9]+\.bin$/.exec(entryName);
      if (match) {
        const createdAt = Number(match[1]);
        if (Number.isFinite(createdAt) && now - createdAt > STALE_FILE_MAX_AGE_MS) {
          await dir.removeEntry(entryName).catch(() => {});
        }
      }
    }
  } catch {
    // ignore cleanup failures
  }
}

function createMemorySink(
  expectedSize: number,
  mimeType: string,
  initialParts: BlobPart[] = [],
  initialOffset = 0
): FileReceiveSink {
  let parts: BlobPart[] = initialParts.length > 0 ? [...initialParts] : [];
  let uncompactedBytes = 0;
  let nextExpectedOffset = initialOffset;
  const pendingOutOfOrder = new Map<number, ArrayBuffer>();
  let aborted = false;

  const appendContiguous = (chunk: ArrayBuffer) => {
    parts.push(chunk);
    uncompactedBytes += chunk.byteLength;
    nextExpectedOffset += chunk.byteLength;
    if (uncompactedBytes >= MEMORY_COMPACT_THRESHOLD_BYTES) {
      parts = [new Blob(parts)];
      uncompactedBytes = 0;
    }
  };

  return {
    mode: 'memory',
    initialOffset,
    writeAt(offset: number, chunk: ArrayBuffer) {
      if (aborted || chunk.byteLength === 0) return;

      if (offset === nextExpectedOffset) {
        appendContiguous(chunk);
        while (true) {
          const queued = pendingOutOfOrder.get(nextExpectedOffset);
          if (!queued) break;
          pendingOutOfOrder.delete(nextExpectedOffset);
          appendContiguous(queued);
        }
      } else if (offset > nextExpectedOffset) {
        pendingOutOfOrder.set(offset, chunk);
      }
    },
    async pause(): Promise<PausedSinkState> {
      aborted = true;
      pendingOutOfOrder.clear();
      const snapshot = nextExpectedOffset > 0 && parts.length > 0 ? [new Blob(parts)] : [];
      parts = [];
      uncompactedBytes = 0;
      return {
        receivedBytes: nextExpectedOffset,
        memoryParts: snapshot
      };
    },
    async finalize(): Promise<FinalizedFile> {
      if (aborted) {
        throw new Error('Transfer cancelled');
      }
      if (pendingOutOfOrder.size > 0) {
        const remainingOffsets = Array.from(pendingOutOfOrder.keys()).sort((a, b) => a - b);
        for (const off of remainingOffsets) {
          const buf = pendingOutOfOrder.get(off);
          if (buf) parts.push(buf);
        }
        pendingOutOfOrder.clear();
      }
      const blob = new Blob(parts, { type: mimeType || 'application/octet-stream' });
      parts = [];
      uncompactedBytes = 0;
      const url = URL.createObjectURL(blob);
      return {
        url,
        size: expectedSize || blob.size
      };
    },
    async abort(): Promise<void> {
      aborted = true;
      parts = [];
      uncompactedBytes = 0;
      pendingOutOfOrder.clear();
    }
  };
}

async function hasEnoughQuota(expectedSize: number): Promise<boolean> {
  try {
    if (typeof navigator.storage?.estimate !== 'function') {
      return true;
    }
    const estimate = await navigator.storage.estimate();
    if (typeof estimate.quota === 'number' && typeof estimate.usage === 'number') {
      const available = estimate.quota - estimate.usage;
      return available >= expectedSize + OPFS_QUOTA_HEADROOM_BYTES;
    }
    return true;
  } catch {
    return true;
  }
}

interface WorkerAck {
  id: number;
  ok: boolean;
  size?: number;
  error?: string;
}

async function tryCreateWorkerOpfsSink(
  dir: OpfsDirectoryHandle,
  tempFileName: string,
  expectedSize: number,
  mimeType: string,
  resumeOffset = 0
): Promise<FileReceiveSink | null> {
  if (typeof Worker === 'undefined') return null;

  let worker: Worker;
  try {
    worker = new Worker(new URL('./opfsWriter.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }

  let nextReqId = 1;
  const pendingRpc = new Map<
    number,
    { resolve: (res: WorkerAck) => void; reject: (err: Error) => void; timer: number }
  >();
  let asyncWriteError: string | null = null;
  let closed = false;
  let writtenBytes = resumeOffset;

  const rejectAllPending = (err: Error) => {
    for (const [id, entry] of pendingRpc.entries()) {
      window.clearTimeout(entry.timer);
      pendingRpc.delete(id);
      entry.reject(err);
    }
  };

  worker.onmessage = (event: MessageEvent<WorkerAck>) => {
    const res = event.data;
    if (res.id === 0 && !res.ok) {
      asyncWriteError = res.error || 'OPFS worker write error';
      return;
    }
    const pending = pendingRpc.get(res.id);
    if (pending) {
      window.clearTimeout(pending.timer);
      pendingRpc.delete(res.id);
      pending.resolve(res);
    }
  };

  worker.onerror = () => {
    asyncWriteError = 'OPFS worker crashed';
    rejectAllPending(new Error(asyncWriteError));
  };

  const callRpc = (payload: Record<string, unknown>, timeoutMs = WORKER_RPC_TIMEOUT_MS): Promise<WorkerAck> =>
    new Promise((resolve, reject) => {
      const id = nextReqId;
      nextReqId += 1;
      const timer = window.setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error('OPFS worker timed out'));
      }, timeoutMs);
      pendingRpc.set(id, { resolve, reject, timer });
      worker.postMessage({ ...payload, id });
    });

  try {
    const openRes = await callRpc({
      op: 'open',
      dirName: OPFS_TEMP_DIR,
      fileName: tempFileName,
      resumeOffset
    });
    if (!openRes.ok) {
      worker.terminate();
      return null;
    }
  } catch {
    worker.terminate();
    await deleteOpfsTempFile(tempFileName);
    return null;
  }

  return {
    mode: 'opfs-worker',
    initialOffset: resumeOffset,
    writeAt(offset: number, chunk: ArrayBuffer) {
      if (closed || asyncWriteError || chunk.byteLength === 0) return;
      const chunkLen = chunk.byteLength;
      if (offset >= writtenBytes) {
        writtenBytes = offset + chunkLen;
      }
      worker.postMessage({ id: 0, op: 'write', offset, buffer: chunk }, [chunk]);
    },
    async pause(): Promise<PausedSinkState> {
      if (closed) {
        return { receivedBytes: writtenBytes, opfsFileName: tempFileName };
      }
      closed = true;
      try {
        if (asyncWriteError) {
          throw new Error(asyncWriteError);
        }
        const pauseRes = await callRpc({ op: 'pause' }, 15_000);
        worker.terminate();
        if (!pauseRes.ok) {
          await deleteOpfsTempFile(tempFileName);
          return { receivedBytes: 0 };
        }
        const verifiedSize =
          typeof pauseRes.size === 'number' ? Math.min(writtenBytes, pauseRes.size) : writtenBytes;
        return {
          receivedBytes: verifiedSize,
          opfsFileName: tempFileName
        };
      } catch {
        worker.terminate();
        await deleteOpfsTempFile(tempFileName);
        return { receivedBytes: 0 };
      }
    },
    async finalize(): Promise<FinalizedFile> {
      if (closed) {
        throw new Error('Transfer cancelled');
      }
      closed = true;
      try {
        if (asyncWriteError) {
          throw new Error(asyncWriteError);
        }
        const closeRes = await callRpc({ op: 'close' }, 30_000);
        if (!closeRes.ok) {
          throw new Error(closeRes.error || 'OPFS flush failed');
        }
        worker.terminate();
        const fileHandle = await dir.getFileHandle(tempFileName, { create: false });
        const diskFile = await fileHandle.getFile();
        const typedSlice = diskFile.slice(0, diskFile.size, mimeType || 'application/octet-stream');
        const url = URL.createObjectURL(typedSlice);
        return {
          url,
          size: expectedSize || typedSlice.size,
          opfsFileName: tempFileName
        };
      } catch (err) {
        worker.terminate();
        await deleteOpfsTempFile(tempFileName);
        throw err;
      }
    },
    async abort(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        await callRpc({ op: 'abort' }, 1500);
      } catch {
        // ignore
      } finally {
        worker.terminate();
        await deleteOpfsTempFile(tempFileName);
      }
    }
  };
}

async function tryCreateWritableOpfsSink(
  dir: OpfsDirectoryHandle,
  tempFileName: string,
  expectedSize: number,
  mimeType: string,
  resumeOffset = 0
): Promise<FileReceiveSink | null> {
  try {
    const fileHandle = await dir.getFileHandle(tempFileName, { create: true });
    if (typeof fileHandle.createWritable !== 'function') {
      if (resumeOffset === 0) {
        await dir.removeEntry(tempFileName).catch(() => {});
      }
      return null;
    }
    if (resumeOffset > 0) {
      const existing = await fileHandle.getFile();
      if (existing.size < resumeOffset) {
        return null;
      }
    }
    const writable = await fileHandle.createWritable(
      resumeOffset > 0 ? { keepExistingData: true } : undefined
    );
    let writeChain: Promise<void> = Promise.resolve();
    let writeError: Error | null = null;
    let closed = false;
    let writtenBytes = resumeOffset;

    return {
      mode: 'opfs-writable',
      initialOffset: resumeOffset,
      writeAt(offset: number, chunk: ArrayBuffer) {
        if (closed || writeError || chunk.byteLength === 0) return;
        const chunkLen = chunk.byteLength;
        if (offset >= writtenBytes) {
          writtenBytes = offset + chunkLen;
        }
        writeChain = writeChain
          .then(() => writable.write({ type: 'write', position: offset, data: chunk }))
          .catch((err) => {
            writeError = err instanceof Error ? err : new Error('OPFS writable error');
          });
      },
      async pause(): Promise<PausedSinkState> {
        if (closed) {
          return { receivedBytes: writtenBytes, opfsFileName: tempFileName };
        }
        closed = true;
        try {
          await writeChain;
          if (writeError) throw writeError;
          await writable.close();
          const diskFile = await fileHandle.getFile();
          return {
            receivedBytes: Math.min(writtenBytes, diskFile.size),
            opfsFileName: tempFileName
          };
        } catch {
          if (writable.abort) {
            await writable.abort().catch(() => {});
          }
          await deleteOpfsTempFile(tempFileName);
          return { receivedBytes: 0 };
        }
      },
      async finalize(): Promise<FinalizedFile> {
        if (closed) {
          throw new Error('Transfer cancelled');
        }
        closed = true;
        try {
          await writeChain;
          if (writeError) {
            throw writeError;
          }
          await writable.close();
          const diskFile = await fileHandle.getFile();
          const typedSlice = diskFile.slice(0, diskFile.size, mimeType || 'application/octet-stream');
          const url = URL.createObjectURL(typedSlice);
          return {
            url,
            size: expectedSize || typedSlice.size,
            opfsFileName: tempFileName
          };
        } catch (err) {
          if (writable.abort) {
            await writable.abort().catch(() => {});
          }
          await deleteOpfsTempFile(tempFileName);
          throw err;
        }
      },
      async abort(): Promise<void> {
        if (closed) return;
        closed = true;
        try {
          await writeChain.catch(() => {});
          if (writable.abort) {
            await writable.abort().catch(() => {});
          }
        } finally {
          await deleteOpfsTempFile(tempFileName);
        }
      }
    };
  } catch {
    if (resumeOffset === 0) {
      await deleteOpfsTempFile(tempFileName);
    }
    return null;
  }
}

export async function createFileReceiveSink(
  expectedSize: number,
  mimeType: string,
  resumeFrom?: ResumeSinkOptions
): Promise<FileReceiveSink> {
  if (resumeFrom && resumeFrom.offset > 0) {
    if (resumeFrom.opfsFileName) {
      const dir = await getOpfsTempDir(true);
      if (dir) {
        const workerResumed = await tryCreateWorkerOpfsSink(
          dir,
          resumeFrom.opfsFileName,
          expectedSize,
          mimeType,
          resumeFrom.offset
        );
        if (workerResumed) return workerResumed;

        const writableResumed = await tryCreateWritableOpfsSink(
          dir,
          resumeFrom.opfsFileName,
          expectedSize,
          mimeType,
          resumeFrom.offset
        );
        if (writableResumed) return writableResumed;
      }
      await deleteOpfsTempFile(resumeFrom.opfsFileName);
    } else if (resumeFrom.memoryParts && resumeFrom.memoryParts.length > 0) {
      return createMemorySink(expectedSize, mimeType, resumeFrom.memoryParts, resumeFrom.offset);
    }
  }

  if (expectedSize <= OPFS_MIN_FILE_BYTES) {
    return createMemorySink(expectedSize, mimeType);
  }

  const enoughQuota = await hasEnoughQuota(expectedSize);
  if (!enoughQuota) {
    return createMemorySink(expectedSize, mimeType);
  }

  const dir = await getOpfsTempDir(true);
  if (!dir) {
    return createMemorySink(expectedSize, mimeType);
  }

  const tempFileName = `fc_${Date.now()}_${generateId(6)}.bin`;

  const workerSink = await tryCreateWorkerOpfsSink(dir, tempFileName, expectedSize, mimeType);
  if (workerSink) {
    return workerSink;
  }

  const writableSink = await tryCreateWritableOpfsSink(dir, tempFileName, expectedSize, mimeType);
  if (writableSink) {
    return writableSink;
  }

  return createMemorySink(expectedSize, mimeType);
}
