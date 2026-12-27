// packages/viewer-core/src/column-sizing.js
// Pure, cached text measurement and exact single-pass column sizing engine
// for Find Tags Search and content-aware right sidebar panes.
// Scans ALL matching rows (no 120-row cap, no 420 px cap), caches glyph widths
// with bounded memory, and supports batched stale-discarding async scans.

import { formatCascadingCellValue } from "./cascading-filter.js";

export const DEFAULT_HEADER_FONT = '700 10.5px "Segoe UI", system-ui, -apple-system, sans-serif';
export const DEFAULT_CELL_FONT = '400 11.5px "Segoe UI", system-ui, -apple-system, sans-serif';
export const DEFAULT_IDENTITY_FONT = "600 11.5px monospace";

function estimateCharWidthPx(text, font = "") {
  const s = String(text ?? "");
  if (!s.length) return 0;
  const isMono = /mono/i.test(font);
  const isBold = /\b(600|700|bold)\b/i.test(font);
  const sizeMatch = /(\d+(?:\.\d+)?)px/i.exec(font);
  const fontSize = sizeMatch ? Number(sizeMatch[1]) : 12;
  const factor = isMono ? 0.62 : (isBold ? 0.60 : 0.56);
  return s.length * fontSize * factor;
}

/**
 * Creates a bounded text width measurer backed by a single offscreen Canvas 2D
 * context in the browser (or an injectable `measureFn` in tests / headless Node).
 */
export function createTextMeasurer({ maxEntries = 8000, measureFn = null } = {}) {
  const cache = new Map();
  let canvasCtx = null;
  let canvasChecked = false;

  function getCanvasCtx() {
    if (canvasChecked) return canvasCtx;
    canvasChecked = true;
    try {
      if (typeof document !== "undefined" && typeof document.createElement === "function") {
        const canvas = document.createElement("canvas");
        if (canvas && typeof canvas.getContext === "function") {
          canvasCtx = canvas.getContext("2d");
        }
      }
    } catch {
      canvasCtx = null;
    }
    return canvasCtx;
  }

  function measureRaw(text, font) {
    const str = String(text ?? "");
    if (!str.length) return 0;
    if (typeof measureFn === "function") {
      return Number(measureFn(str, font)) || 0;
    }
    const ctx = getCanvasCtx();
    if (ctx) {
      ctx.font = font;
      return ctx.measureText(str).width;
    }
    return estimateCharWidthPx(str, font);
  }

  function measure(text, font = DEFAULT_CELL_FONT) {
    const str = String(text ?? "");
    if (!str.length) return 0;
    const key = `${font}\0${str}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;

    const width = Math.ceil(measureRaw(str, font));
    if (cache.size >= maxEntries) {
      // Evict oldest ~10% to keep memory strictly bounded
      const evictCount = Math.max(1, Math.floor(maxEntries * 0.1));
      let n = 0;
      for (const k of cache.keys()) {
        cache.delete(k);
        n += 1;
        if (n >= evictCount) break;
      }
    }
    cache.set(key, width);
    return width;
  }

  return {
    measure,
    clear() {
      cache.clear();
    },
    size() {
      return cache.size;
    },
  };
}

/**
 * Single-pass exact column layout over ALL matching rows (including offscreen rows).
 * - Never distributes spare panel space across Auto columns.
 * - Never caps Auto columns at 420 px or truncates scan at row 120.
 * - Respects per-field manual overrides (`manualWidths` Map keyed by canonical `colId`).
 */
export function computeTableColumnLayout({
  columns = [],
  records = null,
  fallbackItems = null,
  manualWidths = null,
  measurer = null,
  headerFont = DEFAULT_HEADER_FONT,
  cellFont = DEFAULT_CELL_FONT,
  identityFont = DEFAULT_IDENTITY_FONT,
  headerChromePx = 24,
  cellChromePx = 16,
  tableChromePx = 34,
  minControlsWidth = 260,
  emptyControlsWidth = 276,
  uppercaseHeaders = true,
} = {}) {
  const m = measurer || createTextMeasurer();
  const rowSource = Array.isArray(records) ? records : (Array.isArray(fallbackItems) ? fallbackItems : []);
  const usingRecords = Array.isArray(records);

  const autoWidths = columns.map((col) => {
    const minW = Math.max(64, Number(col.minWidth) || 80);
    const headerText = uppercaseHeaders ? String(col.label || "").toUpperCase() : String(col.label || "");
    const headerW = m.measure(headerText, headerFont) + headerChromePx;
    return Math.ceil(Math.max(minW, headerW));
  });

  for (let r = 0; r < rowSource.length; r += 1) {
    const rec = usingRecords ? rowSource[r] : null;
    const item = usingRecords ? null : rowSource[r];
    for (let c = 0; c < columns.length; c += 1) {
      const col = columns[c];
      const text = formatCascadingCellValue(rec, col, item);
      if (!text || text === "-") continue;
      const font = col.isIdentity ? identityFont : cellFont;
      const needed = m.measure(text, font) + cellChromePx;
      if (needed > autoWidths[c]) autoWidths[c] = Math.ceil(needed);
    }
  }

  return finalizeColumnLayout({
    columns,
    autoWidths,
    manualWidths,
    rowCount: rowSource.length,
    tableChromePx,
    minControlsWidth,
    emptyControlsWidth,
  });
}

/**
 * Applies manual overrides on top of already-computed `autoWidths` without
 * rescanning rows. Used on pointer resize, double-click Auto restore, and
 * column reorder.
 */
export function finalizeColumnLayout({
  columns = [],
  autoWidths = [],
  manualWidths = null,
  rowCount = 0,
  tableChromePx = 34,
  minControlsWidth = 260,
  emptyControlsWidth = 276,
} = {}) {
  const widths = columns.map((col, idx) => {
    const minW = Math.max(64, Number(col.minWidth) || 80);
    const autoW = Math.max(minW, Math.ceil(Number(autoWidths[idx]) || minW));
    if (manualWidths && manualWidths.has(col.colId)) {
      return Math.max(minW, Math.ceil(Number(manualWidths.get(col.colId)) || minW));
    }
    return autoW;
  });

  const totalTableWidth = widths.reduce((sum, w) => sum + w, 0);
  const baseMin = rowCount === 0 ? emptyControlsWidth : minControlsWidth;
  const preferredPanelWidth = rowCount === 0
    ? Math.ceil(Math.max(baseMin, Math.min(totalTableWidth + tableChromePx, emptyControlsWidth + 80)))
    : Math.ceil(Math.max(baseMin, totalTableWidth + tableChromePx));

  return {
    widths,
    autoWidths: autoWidths.slice(),
    totalTableWidth,
    preferredPanelWidth,
    rowCount,
  };
}

/**
 * Batched async column sizer that computes small sets synchronously and scans
 * large sets in chunks while discarding stale generations whenever inputs change.
 */
export function createAsyncColumnSizer({ batchSize = 400, measurer = null } = {}) {
  const m = measurer || createTextMeasurer();
  let generation = 0;
  let timerId = null;

  function cancel() {
    generation += 1;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  }

  function schedule(params, onComplete) {
    cancel();
    const myGen = generation;
    const {
      columns = [],
      records = null,
      fallbackItems = null,
      manualWidths = null,
      headerFont = DEFAULT_HEADER_FONT,
      cellFont = DEFAULT_CELL_FONT,
      identityFont = DEFAULT_IDENTITY_FONT,
      headerChromePx = 24,
      cellChromePx = 16,
      tableChromePx = 34,
      minControlsWidth = 260,
      emptyControlsWidth = 276,
      uppercaseHeaders = true,
    } = params || {};

    const rowSource = Array.isArray(records) ? records : (Array.isArray(fallbackItems) ? fallbackItems : []);
    const usingRecords = Array.isArray(records);

    // Small/medium sets: compute synchronously in one pass
    if (rowSource.length <= batchSize) {
      const layout = computeTableColumnLayout({
        columns,
        records,
        fallbackItems,
        manualWidths,
        measurer: m,
        headerFont,
        cellFont,
        identityFont,
        headerChromePx,
        cellChromePx,
        tableChromePx,
        minControlsWidth,
        emptyControlsWidth,
        uppercaseHeaders,
      });
      onComplete?.(layout, myGen);
      return myGen;
    }

    // Large sets: scan in chunks and discard stale generations
    const autoWidths = columns.map((col) => {
      const minW = Math.max(64, Number(col.minWidth) || 80);
      const headerText = uppercaseHeaders ? String(col.label || "").toUpperCase() : String(col.label || "");
      const headerW = m.measure(headerText, headerFont) + headerChromePx;
      return Math.ceil(Math.max(minW, headerW));
    });

    let cursor = 0;
    function step() {
      timerId = null;
      if (myGen !== generation) return;
      const end = Math.min(rowSource.length, cursor + batchSize);
      for (let r = cursor; r < end; r += 1) {
        const rec = usingRecords ? rowSource[r] : null;
        const item = usingRecords ? null : rowSource[r];
        for (let c = 0; c < columns.length; c += 1) {
          const col = columns[c];
          const text = formatCascadingCellValue(rec, col, item);
          if (!text || text === "-") continue;
          const font = col.isIdentity ? identityFont : cellFont;
          const needed = m.measure(text, font) + cellChromePx;
          if (needed > autoWidths[c]) autoWidths[c] = Math.ceil(needed);
        }
      }
      cursor = end;
      if (cursor < rowSource.length) {
        timerId = setTimeout(step, 0);
      } else if (myGen === generation) {
        const layout = finalizeColumnLayout({
          columns,
          autoWidths,
          manualWidths,
          rowCount: rowSource.length,
          tableChromePx,
          minControlsWidth,
          emptyControlsWidth,
        });
        onComplete?.(layout, myGen);
      }
    }

    step();
    return myGen;
  }

  return {
    measurer: m,
    schedule,
    cancel,
    getGeneration: () => generation,
  };
}
