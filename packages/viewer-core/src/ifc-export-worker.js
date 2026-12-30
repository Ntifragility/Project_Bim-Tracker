// packages/viewer-core/src/ifc-export-worker.js
// Reusable Web Worker that runs single-pass IFC batch export off the main UI thread.

import { applyIfcBatchOperations } from './ifc-batch-exporter.js';

self.onmessage = (event) => {
  const { jobId, sourceBytes, operations, commentBanner } = event.data || {};
  try {
    const bytesView = sourceBytes instanceof Uint8Array ? sourceBytes : new Uint8Array(sourceBytes);
    const result = applyIfcBatchOperations(bytesView, operations || [], {
      commentBanner,
      onProgress: (progress) => {
        self.postMessage({ type: 'progress', jobId, progress });
      },
    });
    const outBuffer = result.bytes.buffer.slice(
      result.bytes.byteOffset,
      result.bytes.byteOffset + result.bytes.byteLength,
    );
    self.postMessage(
      {
        type: 'done',
        jobId,
        bytesBuffer: outBuffer,
        applied: result.applied,
        skipped: result.skipped,
      },
      [outBuffer],
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      jobId,
      error: err?.message || String(err),
    });
  }
};
