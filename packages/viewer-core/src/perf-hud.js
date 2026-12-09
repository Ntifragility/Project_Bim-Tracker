// packages/viewer-core/src/perf-hud.js
// Live Hardware Resources & Loaded % Telemetry HUD for side-by-side Edge/Chrome comparison
// (Full monolithic .frag vs. SVF2-Lite Chunked .fragbundle).

function fmtMb(bytes) {
  const mb = (Number(bytes) || 0) / (1024 * 1024);
  return mb < 1 && mb > 0 ? `${(mb * 1024).toFixed(0)} KB` : `${mb.toFixed(1)} MB`;
}

function fmtCount(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(v);
}

function estimateSceneGpuBytes(scene) {
  if (!scene || typeof scene.traverse !== "function") return 0;
  const seen = new Set();
  let total = 0;
  scene.traverse((obj) => {
    const geo = obj?.geometry;
    if (!geo || seen.has(geo)) return;
    seen.add(geo);
    if (geo.index?.array?.byteLength) total += geo.index.array.byteLength;
    const attrs = geo.attributes || {};
    for (const k of Object.keys(attrs)) {
      const len = attrs[k]?.array?.byteLength;
      if (len) total += len;
    }
  });
  return total;
}

function readStoredVisibility(storageKey, fallback) {
  if (!storageKey || typeof localStorage === "undefined") return Boolean(fallback);
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch { /* noop */ }
  return Boolean(fallback);
}

function writeStoredVisibility(storageKey, visible) {
  if (!storageKey || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(storageKey, visible ? "1" : "0");
  } catch { /* noop */ }
}

/**
 * Pure vertical offset solver so `#svf2-perf-hud` always sits `gapPx` below the
 * bottom edge of the horizontal main ribbon (whether expanded or collapsed),
 * and moves straight to the top (`gapPx`) when no ribbon is present or visible.
 */
export function computePerfHudTopOffset({
  containerTop = 0,
  ribbonBottom = null,
  ribbonHeight = null,
  gapPx = 12,
} = {}) {
  const safeGap = Math.max(0, Number(gapPx) || 12);
  if (
    ribbonBottom === null ||
    ribbonBottom === undefined ||
    !Number.isFinite(Number(ribbonBottom)) ||
    (ribbonHeight !== null && ribbonHeight !== undefined && Number(ribbonHeight) <= 0)
  ) {
    return safeGap;
  }
  const overlap = Math.max(0, Math.ceil(Number(ribbonBottom) - Number(containerTop || 0)));
  return overlap + safeGap;
}

function resolveRibbonElements(doc) {
  if (!doc) return { hostEl: null, barEl: null };
  const byId = doc.getElementById?.("ribbon") || null;
  const rcRibbon = doc.querySelector?.("#ribbon .rc-ribbon, .rc-ribbon") || null;
  return {
    hostEl: byId || rcRibbon?.parentElement || null,
    barEl: rcRibbon || byId || null,
  };
}

export function mountPerfHud(
  container,
  {
    engine,
    chunkedManager = null,
    defaultOpen = true,
    defaultVisible = false,
    storageKey = "covillaf:perfHudVisible",
    onVisibilityChange = null,
  } = {},
) {
  if (!container || typeof document === "undefined" || !engine) return null;
  if (container.querySelector("#svf2-perf-hud")) return null;

  let visible = readStoredVisibility(storageKey, defaultVisible);

  const host = document.createElement("div");
  host.id = "svf2-perf-hud";
  host.style.cssText =
    "position:absolute;top:var(--svf2-perf-top, var(--svf2-perf-ribbon-fallback, 12px));right:12px;" +
    "z-index:48;min-width:225px;max-width:265px;" +
    `display:${visible ? "block" : "none"};` +
    "transition:top 0.14s ease;" +
    "background:rgba(15,23,42,0.88);color:#e2e8f0;border:1px solid rgba(148,163,184,0.3);" +
    "border-radius:8px;font:11px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;" +
    "backdrop-filter:blur(8px);box-shadow:0 8px 24px rgba(0,0,0,0.35);overflow:hidden;";

  const doc = container.ownerDocument || (typeof document !== "undefined" ? document : null);

  function syncTopPosition() {
    ensureRibbonObservers();
    const cRect = typeof container.getBoundingClientRect === "function"
      ? container.getBoundingClientRect()
      : { top: 0 };
    const { hostEl, barEl } = resolveRibbonElements(doc);
    if (!hostEl && !barEl) {
      host.style.setProperty("--svf2-perf-top", "12px");
      return 12;
    }

    if (hostEl?.hidden) {
      host.style.setProperty("--svf2-perf-top", "12px");
      return 12;
    }

    const measureEl = barEl || hostEl;
    if (measureEl && typeof measureEl.getBoundingClientRect === "function") {
      const rRect = measureEl.getBoundingClientRect();
      if (rRect.height > 0) {
        const topPx = computePerfHudTopOffset({
          containerTop: cRect?.top || 0,
          ribbonBottom: rRect.bottom,
          ribbonHeight: rRect.height,
          gapPx: 12,
        });
        host.style.setProperty("--svf2-perf-top", `${topPx}px`);
        return topPx;
      }

      if (typeof getComputedStyle === "function") {
        try {
          if (getComputedStyle(measureEl).display === "none") {
            host.style.setProperty("--svf2-perf-top", "12px");
            return 12;
          }
        } catch { /* noop */ }
      }
    }

    // Layout not yet painted (height === 0 while visible): defer to CSS --svf2-perf-ribbon-fallback
    host.style.removeProperty("--svf2-perf-top");
    return null;
  }

  host.addEventListener("pointerdown", (e) => e.stopPropagation());
  host.addEventListener("wheel", (e) => e.stopPropagation());
  host.addEventListener("contextmenu", (e) => e.stopPropagation());

  const header = document.createElement("div");
  header.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;" +
    "background:rgba(30,41,59,0.92);border-bottom:1px solid rgba(148,163,184,0.18);cursor:pointer;user-select:none;";

  const titleEl = document.createElement("span");
  titleEl.style.cssText = "font-weight:700;color:#38bdf8;";
  titleEl.textContent = "Perf & Resources";

  const rightWrap = document.createElement("div");
  rightWrap.style.cssText = "display:flex;align-items:center;gap:5px;";

  const modeBadge = document.createElement("span");
  modeBadge.style.cssText =
    "font-size:10px;padding:1px 5px;border-radius:4px;background:#1e293b;color:#94a3b8;border:1px solid #334155;";
  modeBadge.textContent = "IDLE";

  const minBtn = document.createElement("button");
  minBtn.type = "button";
  minBtn.title = defaultOpen ? "Minimize Perf & Resources" : "Expand Perf & Resources";
  minBtn.textContent = defaultOpen ? "−" : "+";
  minBtn.style.cssText =
    "background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:4px;" +
    "width:18px;height:18px;line-height:14px;text-align:center;cursor:pointer;font-weight:700;padding:0;";

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.title = "Hide Perf & Resources (re-enable anytime in Settings)";
  closeBtn.textContent = "×";
  closeBtn.style.cssText =
    "background:#1e293b;color:#94a3b8;border:1px solid #334155;border-radius:4px;" +
    "width:18px;height:18px;line-height:14px;text-align:center;cursor:pointer;font-weight:700;padding:0;";

  rightWrap.appendChild(modeBadge);
  rightWrap.appendChild(minBtn);
  rightWrap.appendChild(closeBtn);

  header.appendChild(titleEl);
  header.appendChild(rightWrap);
  host.appendChild(header);

  const body = document.createElement("div");
  body.style.cssText = `padding:7px 9px;display:${defaultOpen ? "block" : "none"};`;
  host.appendChild(body);

  let open = Boolean(defaultOpen);
  function toggleOpen() {
    open = !open;
    body.style.display = open ? "block" : "none";
    minBtn.textContent = open ? "−" : "+";
    minBtn.title = open ? "Minimize Perf & Resources" : "Expand Perf & Resources";
    host.style.minWidth = open ? "225px" : "auto";
    if (open) updateHud();
  }
  minBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleOpen();
  });
  header.addEventListener("click", toggleOpen);

  // Rolling FPS tracker & interval loop (suspended completely whenever visible === false)
  const frameTimes = [];
  let rafId = null;
  let timerId = null;
  let lastFrameTs = performance.now();
  function onFrame(now) {
    if (!visible) {
      rafId = null;
      return;
    }
    const dt = now - lastFrameTs;
    lastFrameTs = now;
    if (dt > 0 && dt < 2000) {
      frameTimes.push(dt);
      if (frameTimes.length > 30) frameTimes.shift();
    }
    rafId = requestAnimationFrame(onFrame);
  }

  let cachedGpuBytes = 0;
  let lastGpuScanAt = 0;

  function updateHud() {
    if (visible) {
      syncTopPosition();
    }
    const chunkState = chunkedManager?.getState?.();
    const mono = engine.getLastLoadStats?.() || null;

    let modeLabel = "IDLE";
    let modeColor = "#94a3b8";
    let loadedPct = 0;
    let loadedBytes = 0;
    let totalBytes = 0;
    let loadTimeMs = 0;
    let detailLabel = "No model loaded";

    if (chunkState?.active) {
      modeLabel = `CHUNKED ${chunkState.loadedCount}/${chunkState.totalCount}`;
      modeColor = "#34d399";
      loadedBytes = chunkState.loadedCompressedBytes;
      totalBytes = chunkState.totalCompressedBytes;
      loadedPct = totalBytes > 0 ? Math.min(100, (loadedBytes * 100) / totalBytes) : 0;
      loadTimeMs = mono?.lastChunkMs || 0;
      detailLabel = `${chunkState.manifest?.sourceName || "Bundle"}`;
    } else if (mono && mono.bytes > 0) {
      modeLabel = "FULL .FRAG";
      modeColor = "#f59e0b";
      loadedBytes = mono.bytes;
      totalBytes = mono.bytes;
      loadedPct = 100;
      loadTimeMs = mono.elapsedMs || 0;
      detailLabel = mono.name || "model.frag";
    }

    modeBadge.textContent = modeLabel;
    modeBadge.style.color = modeColor;

    if (!open) return;

    const avgDt = frameTimes.length > 0
      ? frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length
      : 0;
    const fps = avgDt > 0 ? 1000 / avgDt : 0;

    const rInfo = engine.world?.renderer?.three?.info;
    const drawCalls = rInfo?.render?.calls ?? 0;
    const triangles = rInfo?.render?.triangles ?? 0;
    const geoCount = rInfo?.memory?.geometries ?? 0;
    const texCount = rInfo?.memory?.textures ?? 0;

    const now = performance.now();
    if (now - lastGpuScanAt >= 1200) {
      lastGpuScanAt = now;
      cachedGpuBytes = estimateSceneGpuBytes(engine.world?.scene?.three);
    }

    const mem = performance?.memory;
    const heapStr = mem
      ? `${fmtMb(mem.usedJSHeapSize)} / ${fmtMb(mem.jsHeapSizeLimit)}`
      : "N/A (non-Chromium)";

    body.innerHTML =
      `<div style="margin-bottom:6px;">` +
      `  <div style="display:flex;justify-content:space-between;margin-bottom:2px;">` +
      `    <span style="opacity:0.8;">Loaded File</span>` +
      `    <strong style="color:${modeColor};">${loadedPct.toFixed(1)}%</strong>` +
      `  </div>` +
      `  <div style="height:5px;background:#1e293b;border-radius:3px;overflow:hidden;margin-bottom:3px;">` +
      `    <div style="height:100%;width:${loadedPct.toFixed(1)}%;background:${modeColor};transition:width 0.2s;"></div>` +
      `  </div>` +
      `  <div style="font-size:10px;opacity:0.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${detailLabel}">` +
      `    ${fmtMb(loadedBytes)} / ${fmtMb(totalBytes)}${loadTimeMs ? ` • ${Math.round(loadTimeMs)} ms` : ""}` +
      `  </div>` +
      `</div>` +
      `<div style="display:grid;grid-template-columns:1fr auto;gap:2px 8px;border-top:1px solid rgba(148,163,184,0.16);padding-top:5px;">` +
      `  <span style="opacity:0.75;">FPS / Frame</span><strong>${fps.toFixed(0)} fps (${avgDt.toFixed(1)} ms)</strong>` +
      `  <span style="opacity:0.75;">Triangles</span><strong>${fmtCount(triangles)}</strong>` +
      `  <span style="opacity:0.75;">Draw Calls</span><strong>${drawCalls}</strong>` +
      `  <span style="opacity:0.75;">GPU Buffers</span><strong>${fmtMb(cachedGpuBytes)} (${geoCount}g/${texCount}t)</strong>` +
      `  <span style="opacity:0.75;">JS Heap RAM</span><strong>${heapStr}</strong>` +
      `</div>` +
      `<div style="margin-top:5px;font-size:9px;opacity:0.6;border-top:1px solid rgba(148,163,184,0.12);padding-top:4px;">` +
      `  Tip: Press Shift+Esc in Edge/Chrome for full Worker + GPU process RAM.` +
      `</div>`;
  }

  function startPolling() {
    if (timerId == null) {
      timerId = setInterval(updateHud, 400);
    }
    if (rafId == null && typeof requestAnimationFrame === "function") {
      lastFrameTs = performance.now();
      frameTimes.length = 0;
      rafId = requestAnimationFrame(onFrame);
    }
  }

  function stopPolling() {
    if (timerId != null) {
      clearInterval(timerId);
      timerId = null;
    }
    if (rafId != null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function setVisible(next) {
    const target = Boolean(next);
    if (visible === target) return visible;
    visible = target;
    writeStoredVisibility(storageKey, visible);
    host.style.display = visible ? "block" : "none";
    if (visible) {
      syncTopPosition();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(syncTopPosition);
      }
      startPolling();
      updateHud();
    } else {
      stopPolling();
    }
    onVisibilityChange?.(visible);
    return visible;
  }

  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setVisible(false);
  });

  let resizeObserver = null;
  let ribbonMutationObserver = null;
  let observedHost = null;
  let observedBar = null;

  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => syncTopPosition());
    try {
      resizeObserver.observe(container);
    } catch { /* noop */ }
  }

  function ensureRibbonObservers() {
    const { hostEl, barEl } = resolveRibbonElements(doc);
    if (hostEl && hostEl !== observedHost) {
      ribbonMutationObserver?.disconnect?.();
      observedHost = hostEl;
      if (resizeObserver) {
        try {
          resizeObserver.observe(observedHost);
        } catch { /* noop */ }
      }
      if (typeof MutationObserver === "function") {
        ribbonMutationObserver = new MutationObserver(() => {
          syncTopPosition();
          if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(syncTopPosition);
          }
        });
        try {
          ribbonMutationObserver.observe(observedHost, {
            attributes: true,
            attributeFilter: ["data-rc-collapsed", "style", "class", "hidden"],
          });
        } catch { /* noop */ }
      }
    }
    if (barEl && barEl !== observedBar) {
      observedBar = barEl;
      if (resizeObserver) {
        try {
          resizeObserver.observe(observedBar);
        } catch { /* noop */ }
      }
    }
  }

  ensureRibbonObservers();

  if (typeof window !== "undefined") {
    window.addEventListener("resize", syncTopPosition);
    window.addEventListener("rc:ribbon-collapse-changed", syncTopPosition);
  }

  const unsub = chunkedManager?.subscribe?.(() => {
    if (visible) updateHud();
  });
  container.appendChild(host);
  syncTopPosition();
  if (visible) {
    startPolling();
    updateHud();
  }

  return {
    isVisible: () => visible,
    setVisible,
    toggleVisible: () => setVisible(!visible),
    syncPosition: syncTopPosition,
    dispose() {
      stopPolling();
      resizeObserver?.disconnect?.();
      ribbonMutationObserver?.disconnect?.();
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", syncTopPosition);
        window.removeEventListener("rc:ribbon-collapse-changed", syncTopPosition);
      }
      unsub?.();
      host.remove();
    },
  };
}
