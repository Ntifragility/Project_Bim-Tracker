// packages/viewer-core/src/ifc-export-runner.js
// Reusable Web Worker runner for IFC batch export with progress callbacks,
// real AbortSignal cancellation (terminates Worker immediately), and automatic
// in-process fallback when Web Workers are unavailable (e.g., Node tests).

import { applyIfcBatchOperations } from './ifc-batch-exporter.js';

let nextJobId = 1;

/**
 * Executes an IFC batch export job in a Web Worker (or in-process fallback).
 * Never mutates the caller's sourceBytes buffer.
 *
 * @param {object} params
 * @param {Uint8Array|string} params.sourceBytes
 * @param {Array<object>} params.operations
 * @param {string} [params.commentBanner]
 * @param {(progress: { stage: string, percent: number }) => void} [params.onProgress]
 * @param {AbortSignal} [params.signal]
 * @param {boolean} [params.preferWorker=true]
 */
export function runIfcBatchExport({
  sourceBytes,
  operations = [],
  commentBanner = '/* BIM Tracker batch IFC edits */',
  onProgress = null,
  signal = null,
  preferWorker = true,
} = {}) {
  if (signal?.aborted) {
    return Promise.reject(Object.assign(new Error('IFC export cancelled.'), { cancelled: true, code: 'CANCELLED' }));
  }

  const useWorker =
    preferWorker &&
    typeof Worker !== 'undefined' &&
    typeof sourceBytes !== 'string';

  if (!useWorker) {
    return new Promise((resolve, reject) => {
      try {
        const checkCancelled = () => {
          if (signal?.aborted) {
            throw Object.assign(new Error('IFC export cancelled.'), { cancelled: true, code: 'CANCELLED' });
          }
        };
        const result = applyIfcBatchOperations(sourceBytes, operations, {
          commentBanner,
          onProgress,
          checkCancelled,
        });
        resolve(result);
      } catch (err) {
        reject(err);
      }
    });
  }

  return new Promise((resolve, reject) => {
    const jobId = nextJobId++;
    let worker;
    let settled = false;

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (worker) {
        try {
          worker.terminate();
        } catch {
          /* noop */
        }
        worker = null;
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(Object.assign(new Error('IFC export cancelled.'), { cancelled: true, code: 'CANCELLED' }));
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      worker = new Worker(new URL('./ifc-export-worker.js', import.meta.url), { type: 'module' });
    } catch {
      // Fallback gracefully if Worker instantiation is blocked in a restricted context
      cleanup();
      try {
        const result = applyIfcBatchOperations(sourceBytes, operations, {
          commentBanner,
          onProgress,
          checkCancelled: () => {
            if (signal?.aborted) {
              throw Object.assign(new Error('IFC export cancelled.'), { cancelled: true, code: 'CANCELLED' });
            }
          },
        });
        settled = true;
        resolve(result);
      } catch (err) {
        settled = true;
        reject(err);
      }
      return;
    }

    worker.onmessage = (event) => {
      const msg = event.data;
      if (!msg || msg.jobId !== jobId) return;
      if (msg.type === 'progress') {
        onProgress?.(msg.progress);
        return;
      }
      if (settled) return;
      settled = true;
      cleanup();
      if (msg.type === 'error') {
        reject(new Error(msg.error || 'IFC export worker failed.'));
        return;
      }
      const bytes = new Uint8Array(msg.bytesBuffer);
      resolve({
        bytes,
        applied: msg.applied || [],
        skipped: msg.skipped || [],
      });
    };

    worker.onerror = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(err?.message || 'IFC export worker crashed.'));
    };

    // Clone sourceBytes into a transferable ArrayBuffer so caller's sourceIfcBytes stays intact
    const srcView = sourceBytes instanceof Uint8Array ? sourceBytes : new Uint8Array(sourceBytes);
    const copyBuf = srcView.buffer.slice(srcView.byteOffset, srcView.byteOffset + srcView.byteLength);
    // Serialize operations cleanly (convert Set -> Array for structured clone safety)
    const cleanOps = (operations || []).map((op) =>
      op?.nativeTag?.allowedTypes instanceof Set
        ? { ...op, nativeTag: { ...op.nativeTag, allowedTypes: Array.from(op.nativeTag.allowedTypes) } }
        : op,
    );
    worker.postMessage(
      { jobId, sourceBytes: copyBuf, operations: cleanOps, commentBanner },
      [copyBuf],
    );
  });
}
