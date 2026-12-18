interface SyncAccessHandleLike {
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  getSize(): number;
  truncate(newSize: number): void;
  flush(): void;
  close(): void;
}

interface WorkerFileHandleLike {
  createSyncAccessHandle?: () => Promise<SyncAccessHandleLike>;
}

interface WorkerDirectoryHandleLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<WorkerDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<WorkerFileHandleLike>;
  removeEntry(name: string): Promise<void>;
}

interface DedicatedWorkerContext {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse): void;
}

type WorkerRequest =
  | {
      id: number;
      op: 'open';
      dirName: string;
      fileName: string;
      resumeOffset?: number;
    }
  | {
      id: number;
      op: 'write';
      offset: number;
      buffer: ArrayBuffer;
    }
  | {
      id: number;
      op: 'pause';
    }
  | {
      id: number;
      op: 'close';
    }
  | {
      id: number;
      op: 'abort';
    };

interface WorkerResponse {
  id: number;
  ok: boolean;
  size?: number;
  error?: string;
}

const workerSelf = globalThis as unknown as DedicatedWorkerContext;

let activeDir: WorkerDirectoryHandleLike | null = null;
let activeFileName: string | null = null;
let syncHandle: SyncAccessHandleLike | null = null;
let writeError: string | null = null;

async function cleanupEntry(): Promise<void> {
  const handle = syncHandle;
  syncHandle = null;
  if (handle) {
    try {
      handle.close();
    } catch {
      // ignore
    }
  }
  if (activeDir && activeFileName) {
    const dir = activeDir;
    const name = activeFileName;
    activeDir = null;
    activeFileName = null;
    try {
      await dir.removeEntry(name);
    } catch {
      // ignore
    }
  } else {
    activeDir = null;
    activeFileName = null;
  }
}

workerSelf.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;

  if (msg.op === 'write') {
    if (writeError || !syncHandle) return;
    try {
      const view = new Uint8Array(msg.buffer);
      syncHandle.write(view, { at: msg.offset });
    } catch (err) {
      writeError = err instanceof Error ? err.message : 'OPFS write failed';
      workerSelf.postMessage({ id: 0, ok: false, error: writeError });
    }
    return;
  }

  if (msg.op === 'open') {
    void (async () => {
      try {
        writeError = null;
        const navStorage = (navigator as unknown as {
          storage?: { getDirectory?: () => Promise<WorkerDirectoryHandleLike> };
        }).storage;
        if (!navStorage || typeof navStorage.getDirectory !== 'function') {
          workerSelf.postMessage({ id: msg.id, ok: false, error: 'no-opfs' });
          return;
        }
        const root = await navStorage.getDirectory();
        const dir = await root.getDirectoryHandle(msg.dirName, { create: true });
        const fileHandle = await dir.getFileHandle(msg.fileName, { create: true });
        if (typeof fileHandle.createSyncAccessHandle !== 'function') {
          await dir.removeEntry(msg.fileName).catch(() => {});
          workerSelf.postMessage({ id: msg.id, ok: false, error: 'no-sync-handle' });
          return;
        }
        const handle = await fileHandle.createSyncAccessHandle();
        const resumeOffset = typeof msg.resumeOffset === 'number' ? msg.resumeOffset : 0;
        if (resumeOffset > 0) {
          const existingSize = handle.getSize();
          if (existingSize < resumeOffset) {
            handle.close();
            workerSelf.postMessage({ id: msg.id, ok: false, error: 'resume-size-mismatch' });
            return;
          }
          handle.truncate(resumeOffset);
        } else {
          handle.truncate(0);
        }
        activeDir = dir;
        activeFileName = msg.fileName;
        syncHandle = handle;
        workerSelf.postMessage({ id: msg.id, ok: true });
      } catch (err) {
        await cleanupEntry();
        const detail = err instanceof Error ? err.message : 'no-sync-handle';
        workerSelf.postMessage({ id: msg.id, ok: false, error: detail });
      }
    })();
    return;
  }

  if (msg.op === 'pause') {
    void (async () => {
      if (writeError) {
        const err = writeError;
        await cleanupEntry();
        workerSelf.postMessage({ id: msg.id, ok: false, error: err });
        return;
      }
      const handle = syncHandle;
      syncHandle = null;
      activeDir = null;
      activeFileName = null;
      try {
        let size = 0;
        if (handle) {
          handle.flush();
          size = handle.getSize();
          handle.close();
        }
        workerSelf.postMessage({ id: msg.id, ok: true, size });
      } catch (err) {
        if (handle) {
          try {
            handle.close();
          } catch {
            // ignore
          }
        }
        workerSelf.postMessage({
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : 'OPFS pause failed'
        });
      }
    })();
    return;
  }

  if (msg.op === 'close') {
    void (async () => {
      if (writeError) {
        const err = writeError;
        await cleanupEntry();
        workerSelf.postMessage({ id: msg.id, ok: false, error: err });
        return;
      }
      const handle = syncHandle;
      syncHandle = null;
      try {
        if (handle) {
          handle.flush();
          handle.close();
        }
        activeDir = null;
        activeFileName = null;
        workerSelf.postMessage({ id: msg.id, ok: true });
      } catch (err) {
        await cleanupEntry();
        workerSelf.postMessage({
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : 'OPFS close failed'
        });
      }
    })();
    return;
  }

  if (msg.op === 'abort') {
    void (async () => {
      await cleanupEntry();
      workerSelf.postMessage({ id: msg.id, ok: true });
    })();
  }
};

export {};
