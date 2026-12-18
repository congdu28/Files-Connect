import type { DownloadedFileLink, FileMeta } from '../types';
import { triggerBrowserDownload, type TransferProgress } from './webrtcTransfer';

const STREAM_TO_DISK_THRESHOLD_BYTES = 250 * 1024 * 1024;

function buildRelayUrl(transferId: string, index: number, meta: FileMeta): string {
  const params = new URLSearchParams({
    name: meta.name,
    size: String(meta.size),
    type: meta.type || 'application/octet-stream'
  });
  return `/api/relay/${encodeURIComponent(transferId)}/${index}?${params.toString()}`;
}

export async function sendFilesViaRelay(
  transferId: string,
  files: File[],
  onProgress: (progress: TransferProgress) => void,
  abortSignal: AbortSignal
): Promise<void> {
  const startTime = performance.now();
  let completedBytes = 0;

  for (let i = 0; i < files.length; i += 1) {
    if (abortSignal.aborted) {
      throw new Error('Transfer cancelled');
    }

    const file = files[i];
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const url = `/api/relay/${encodeURIComponent(transferId)}/${i}`;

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
        const loadedInFile = event.lengthComputable ? event.loaded : 0;
        const totalTransferred = completedBytes + loadedInFile;
        const elapsedSec = Math.max((performance.now() - startTime) / 1000, 0.05);
        onProgress({
          transferredBytes: totalTransferred,
          speedBps: totalTransferred / elapsedSec,
          currentFileIndex: i
        });
      };

      xhr.onload = () => {
        abortSignal.removeEventListener('abort', onAbort);
        if (xhr.status >= 200 && xhr.status < 300) {
          completedBytes += file.size;
          const elapsedSec = Math.max((performance.now() - startTime) / 1000, 0.05);
          onProgress({
            transferredBytes: completedBytes,
            speedBps: completedBytes / elapsedSec,
            currentFileIndex: i
          });
          resolve();
        } else {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => {
        abortSignal.removeEventListener('abort', onAbort);
        reject(new Error('Network error during LAN relay upload'));
      };

      xhr.onabort = () => {
        abortSignal.removeEventListener('abort', onAbort);
        reject(new Error('Transfer cancelled'));
      };

      xhr.send(file);
    });
  }
}

export async function receiveFilesViaRelay(
  transferId: string,
  filesMeta: FileMeta[],
  onProgress: (progress: TransferProgress) => void,
  onFileReady: (file: DownloadedFileLink) => void,
  abortSignal: AbortSignal
): Promise<void> {
  const startTime = performance.now();
  let completedBytes = 0;

  for (let i = 0; i < filesMeta.length; i += 1) {
    if (abortSignal.aborted) {
      throw new Error('Transfer cancelled');
    }

    const meta = filesMeta[i];
    const url = buildRelayUrl(transferId, i, meta);

    if (meta.size > STREAM_TO_DISK_THRESHOLD_BYTES) {
      triggerBrowserDownload(url, meta.name);
      onFileReady({ name: meta.name, size: meta.size, url });
      completedBytes += meta.size;
      const elapsedSec = Math.max((performance.now() - startTime) / 1000, 0.05);
      onProgress({
        transferredBytes: completedBytes,
        speedBps: completedBytes / elapsedSec,
        currentFileIndex: i
      });
      await new Promise((r) => window.setTimeout(r, 800));
      continue;
    }

    const response = await fetch(url, { signal: abortSignal });
    if (!response.ok || !response.body) {
      throw new Error(`Download failed (${response.status})`);
    }

    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let fileReceived = 0;
    let lastEmit = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        fileReceived += value.byteLength;
        const now = performance.now();
        if (now - lastEmit >= 100) {
          lastEmit = now;
          const totalTransferred = completedBytes + fileReceived;
          const elapsedSec = Math.max((now - startTime) / 1000, 0.05);
          onProgress({
            transferredBytes: totalTransferred,
            speedBps: totalTransferred / elapsedSec,
            currentFileIndex: i
          });
        }
      }
    }

    completedBytes += fileReceived;
    const elapsedSec = Math.max((performance.now() - startTime) / 1000, 0.05);
    onProgress({
      transferredBytes: completedBytes,
      speedBps: completedBytes / elapsedSec,
      currentFileIndex: i
    });

    const blob = new Blob(chunks, { type: meta.type || 'application/octet-stream' });
    const blobUrl = URL.createObjectURL(blob);
    triggerBrowserDownload(blobUrl, meta.name);
    onFileReady({
      name: meta.name,
      size: meta.size || blob.size,
      url: blobUrl
    });
  }
}
