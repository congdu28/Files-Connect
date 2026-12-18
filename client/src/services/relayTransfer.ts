import type { DownloadedFileLink, FileMeta } from '../types';
import { SpeedTracker } from '../utils/format';
import { createFileReceiveSink } from './opfsStorage';
import { triggerBrowserDownload, type TransferProgress } from './webrtcTransfer';

const STREAM_TO_DISK_THRESHOLD_BYTES = 250 * 1024 * 1024;
const PARALLEL_FILE_MAX_BYTES = 100 * 1024 * 1024;
const PARALLEL_WORKERS = 3;

class TransientRelayError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function buildRelayUrl(transferId: string, index: number, meta: FileMeta): string {
  const params = new URLSearchParams({
    name: meta.name,
    size: String(meta.size),
    type: meta.type || 'application/octet-stream'
  });
  return `/api/relay/${encodeURIComponent(transferId)}/${index}?${params.toString()}`;
}

function determineConcurrency(sizes: number[]): number {
  if (sizes.length <= 1) return 1;
  const hasHugeFile = sizes.some((s) => s > PARALLEL_FILE_MAX_BYTES);
  return hasHugeFile ? 1 : Math.min(PARALLEL_WORKERS, sizes.length);
}

async function runWithRetry(
  fn: () => Promise<void>,
  abortSignal: AbortSignal
): Promise<void> {
  try {
    await fn();
  } catch (err) {
    if (abortSignal.aborted) throw err;
    const isTransient =
      err instanceof TransientRelayError &&
      (err.status === 0 || err.status === 408 || err.status === 502);
    if (!isTransient) throw err;

    await new Promise((resolve) => window.setTimeout(resolve, 450));
    if (abortSignal.aborted) throw new Error('Transfer cancelled');
    await fn();
  }
}

export async function sendFilesViaRelay(
  transferId: string,
  files: File[],
  onProgress: (progress: TransferProgress) => void,
  abortSignal: AbortSignal
): Promise<void> {
  const speedTracker = new SpeedTracker();
  const loadedPerFile = new Array<number>(files.length).fill(0);
  let lastEmit = 0;

  const emitProgress = (currentFileIndex: number, force = false) => {
    const now = performance.now();
    const totalTransferred = loadedPerFile.reduce((sum, v) => sum + v, 0);
    const speedBps = speedTracker.push(totalTransferred, now);
    if (!force && now - lastEmit < 90) return;
    lastEmit = now;
    onProgress({
      transferredBytes: totalTransferred,
      speedBps,
      currentFileIndex
    });
  };

  const uploadOne = async (index: number): Promise<void> => {
    const file = files[index];
    await runWithRetry(
      () =>
        new Promise<void>((resolve, reject) => {
          if (abortSignal.aborted) {
            reject(new Error('Transfer cancelled'));
            return;
          }

          const xhr = new XMLHttpRequest();
          const url = `/api/relay/${encodeURIComponent(transferId)}/${index}`;

          const onAbort = () => {
            xhr.abort();
            reject(new Error('Transfer cancelled'));
          };
          abortSignal.addEventListener('abort', onAbort, { once: true });

          xhr.open('POST', url, true);
          xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
          xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
          xhr.setRequestHeader('X-File-Size', String(file.size));
          xhr.setRequestHeader('X-File-Type', file.type || 'application/octet-stream');

          xhr.upload.onprogress = (event) => {
            const loaded = event.lengthComputable ? event.loaded : 0;
            loadedPerFile[index] = Math.max(loadedPerFile[index], loaded);
            emitProgress(index);
          };

          xhr.onload = () => {
            abortSignal.removeEventListener('abort', onAbort);
            if (xhr.status >= 200 && xhr.status < 300) {
              loadedPerFile[index] = file.size;
              emitProgress(index, true);
              resolve();
            } else {
              let detail = '';
              try {
                const parsed = JSON.parse(xhr.responseText || '{}') as { error?: string };
                if (typeof parsed.error === 'string' && parsed.error) detail = parsed.error;
              } catch {
                // ignore parse error
              }
              if (xhr.status === 413) {
                reject(new Error(detail || 'Tệp vượt quá giới hạn Relay (4 MB). Vui lòng dùng P2P.'));
              } else if (xhr.status === 408 || xhr.status === 502) {
                reject(new TransientRelayError(detail || `Upload failed (${xhr.status})`, xhr.status));
              } else if (xhr.status === 503) {
                reject(new Error(detail || 'Máy chủ Relay đang bận, vui lòng thử lại'));
              } else {
                reject(new Error(detail || `Upload failed (${xhr.status})`));
              }
            }
          };

          xhr.onerror = () => {
            abortSignal.removeEventListener('abort', onAbort);
            reject(new TransientRelayError('Network error during LAN relay upload', 0));
          };

          xhr.onabort = () => {
            abortSignal.removeEventListener('abort', onAbort);
            reject(new Error('Transfer cancelled'));
          };

          xhr.send(file);
        }),
      abortSignal
    );
  };

  const concurrency = determineConcurrency(files.map((f) => f.size));
  let cursor = 0;

  const worker = async () => {
    while (!abortSignal.aborted) {
      const idx = cursor;
      cursor += 1;
      if (idx >= files.length) break;
      await uploadOne(idx);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

export async function receiveFilesViaRelay(
  transferId: string,
  filesMeta: FileMeta[],
  onProgress: (progress: TransferProgress) => void,
  onFileReady: (file: DownloadedFileLink) => void,
  abortSignal: AbortSignal
): Promise<void> {
  const speedTracker = new SpeedTracker();
  const loadedPerFile = new Array<number>(filesMeta.length).fill(0);
  let lastEmit = 0;

  const emitProgress = (currentFileIndex: number, force = false) => {
    const now = performance.now();
    const totalTransferred = loadedPerFile.reduce((sum, v) => sum + v, 0);
    const speedBps = speedTracker.push(totalTransferred, now);
    if (!force && now - lastEmit < 90) return;
    lastEmit = now;
    onProgress({
      transferredBytes: totalTransferred,
      speedBps,
      currentFileIndex
    });
  };

  const downloadOne = async (index: number): Promise<void> => {
    if (abortSignal.aborted) {
      throw new Error('Transfer cancelled');
    }

    const meta = filesMeta[index];
    const url = buildRelayUrl(transferId, index, meta);

    if (meta.size > STREAM_TO_DISK_THRESHOLD_BYTES) {
      triggerBrowserDownload(url, meta.name);
      onFileReady({ name: meta.name, size: meta.size, url });
      loadedPerFile[index] = meta.size;
      emitProgress(index, true);
      await new Promise((r) => window.setTimeout(r, 800));
      return;
    }

    await runWithRetry(async () => {
      let response: Response;
      try {
        response = await fetch(url, { signal: abortSignal });
      } catch (err) {
        if (abortSignal.aborted) throw new Error('Transfer cancelled');
        throw new TransientRelayError(
          err instanceof Error ? err.message : 'Network error',
          0
        );
      }

      if (!response.ok || !response.body) {
        let detail = '';
        try {
          const parsed = (await response.json()) as { error?: string };
          if (typeof parsed.error === 'string' && parsed.error) detail = parsed.error;
        } catch {
          // ignore parse error
        }
        if (response.status === 408 || response.status === 502) {
          throw new TransientRelayError(detail || `Download failed (${response.status})`, response.status);
        }
        if (response.status === 503) {
          throw new Error(detail || 'Máy chủ Relay đang bận, vui lòng thử lại');
        }
        throw new Error(detail || `Download failed (${response.status})`);
      }

      const reader = response.body.getReader();
      const sink = await createFileReceiveSink(
        meta.size,
        meta.type || 'application/octet-stream'
      );
      let fileReceived = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            const chunkLen = value.byteLength;
            let exactBuffer: ArrayBuffer;
            if (
              value.byteOffset === 0 &&
              value.byteLength === value.buffer.byteLength &&
              value.buffer instanceof ArrayBuffer
            ) {
              exactBuffer = value.buffer;
            } else {
              exactBuffer = new ArrayBuffer(value.byteLength);
              new Uint8Array(exactBuffer).set(value);
            }

            sink.writeAt(fileReceived, exactBuffer);
            fileReceived += chunkLen;
            loadedPerFile[index] = Math.max(loadedPerFile[index], fileReceived);
            emitProgress(index);
          }
        }

        loadedPerFile[index] = Math.max(loadedPerFile[index], fileReceived);
        emitProgress(index, true);

        const finalized = await sink.finalize();
        triggerBrowserDownload(finalized.url, meta.name);
        onFileReady({
          name: meta.name,
          size: finalized.size,
          url: finalized.url,
          opfsFileName: finalized.opfsFileName
        });
      } catch (err) {
        await sink.abort();
        throw err;
      }
    }, abortSignal);
  };

  const concurrency = determineConcurrency(filesMeta.map((f) => f.size));
  let cursor = 0;

  const worker = async () => {
    while (!abortSignal.aborted) {
      const idx = cursor;
      cursor += 1;
      if (idx >= filesMeta.length) break;
      await downloadOne(idx);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}
