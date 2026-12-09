// packages/viewer-core/src/chunked-panel.js
// Shared SVF2-Lite Chunked Bundle UI panel (works identically in Conduit Takeoff & Cable Tray Viewer).
// Zero regression to single-file .frag / .ifc workflows.

import {
  createLocalFolderTransport,
  createHttpBundleTransport,
  createChunkedModelManager,
} from "./chunked-loader.js";
import { createBundleCache } from "./bundle-cache.js";
import { createZoneGridOverlay } from "./zone-grid-overlay.js";

const RECENT_URLS_STORAGE_KEY = "covillaf:recentBundleUrls";

function loadRecentBundleUrls() {
  try {
    const raw = localStorage.getItem(RECENT_URLS_STORAGE_KEY);
    const arr = JSON.parse(raw || "[]");
    return Array.isArray(arr) ? arr.filter((u) => typeof u === "string" && u.trim()) : [];
  } catch {
    return [];
  }
}

function saveRecentBundleUrl(url) {
  try {
    const clean = String(url || "").trim();
    if (!clean) return;
    const prev = loadRecentBundleUrls().filter((u) => u !== clean);
    localStorage.setItem(RECENT_URLS_STORAGE_KEY, JSON.stringify([clean, ...prev].slice(0, 6)));
  } catch { /* noop */ }
}

function fmtMb(bytes) {
  const mb = (Number(bytes) || 0) / (1024 * 1024);
  return mb < 1 ? `${(mb * 1024).toFixed(0)} KB` : `${mb.toFixed(1)} MB`;
}

export function mountChunkedBundlePanel(
  container,
  { engine, onStatus = null, onBundleOpened = null, hideWhenIdle = true } = {},
) {
  if (!container || typeof document === "undefined" || !engine) return null;
  if (container.querySelector("#svf2-chunk-host")) return null;

  const manager = createChunkedModelManager({ engine });
  const sharedCache = createBundleCache();
  const zoneOverlay = createZoneGridOverlay({
    engine,
    manager,
    container,
    onToggleZone: ({ chunkName, loaded }) => {
      onStatus?.(loaded ? `Pinned zone ${chunkName} from 3D grid.` : `Unloaded zone ${chunkName} from 3D grid.`);
    },
  });
  let sessionCacheHits = 0;

  const host = document.createElement("div");
  host.id = "svf2-chunk-host";
  host.style.cssText =
    "position:absolute;left:12px;bottom:12px;z-index:26;max-width:320px;min-width:220px;" +
    "background:rgba(15,23,42,0.88);color:#e2e8f0;border:1px solid rgba(148,163,184,0.3);" +
    "border-radius:8px;font:12px/1.35 system-ui,sans-serif;backdrop-filter:blur(8px);" +
    "box-shadow:0 8px 24px rgba(0,0,0,0.35);overflow:hidden;";

  // Stop canvas pointer events from leaking through the panel
  host.addEventListener("pointerdown", (e) => e.stopPropagation());
  host.addEventListener("wheel", (e) => e.stopPropagation());
  host.addEventListener("contextmenu", (e) => e.stopPropagation());

  const folderInput = document.createElement("input");
  folderInput.type = "file";
  folderInput.multiple = true;
  folderInput.setAttribute("webkitdirectory", "");
  folderInput.setAttribute("directory", "");
  folderInput.style.display = "none";
  host.appendChild(folderInput);

  const header = document.createElement("div");
  header.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;" +
    "background:rgba(30,41,59,0.9);border-bottom:1px solid rgba(148,163,184,0.18);";
  host.appendChild(header);

  const body = document.createElement("div");
  body.style.cssText = "max-height:240px;overflow-y:auto;padding:6px 8px;display:none;";
  host.appendChild(body);

  // Start collapsed as a clean 1-line streaming pill (Revizto/NWD style; zero checkboxes on screen by default)
  let collapsed = true;

  function render(st) {
    header.innerHTML = "";
    if (!st.active) {
      body.style.display = "none";
      if (hideWhenIdle) {
        host.style.display = "none";
        return;
      }
      host.style.display = "block";
      const btnRow = document.createElement("div");
      btnRow.style.cssText = "display:flex;gap:6px;width:100%;";

      const btnOpen = document.createElement("button");
      btnOpen.type = "button";
      btnOpen.textContent = "Open Bundle";
      btnOpen.title = "Open a local or OneDrive-synced .fragbundle folder";
      btnOpen.style.cssText =
        "flex:1;background:#0284c7;color:#f8fafc;border:none;border-radius:5px;" +
        "padding:5px 10px;font-weight:600;font-size:12px;cursor:pointer;";
      btnOpen.addEventListener("click", () => folderInput.click());

      const btnUrl = document.createElement("button");
      btnUrl.type = "button";
      btnUrl.textContent = "Open URL";
      btnUrl.title = "Stream a .fragbundle hosted on Cloudflare R2, S3, SharePoint, or HTTP (with IndexedDB cache)";
      btnUrl.style.cssText =
        "background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:5px;" +
        "padding:5px 10px;font-weight:600;font-size:12px;cursor:pointer;";
      btnUrl.addEventListener("click", () => showOpenUrlModal());

      btnRow.appendChild(btnOpen);
      btnRow.appendChild(btnUrl);
      header.appendChild(btnRow);
      return;
    }

    host.style.display = "block";
    const titleWrap = document.createElement("div");
    titleWrap.style.cssText = "min-width:0;flex:1;";
    const streamStatus = st.totalCount > 1 && st.autoStreamEnabled ? "Streaming" : "Loaded";
    const cacheTag =
      st.transportKind === "http-url"
        ? ` · Cloud${sessionCacheHits > 0 ? ` (${sessionCacheHits} cached)` : ""}`
        : "";
    titleWrap.innerHTML =
      `<div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${st.manifest.sourceName || "Bundle"}">` +
      `${st.manifest.sourceName || "Chunked Bundle"}</div>` +
      `<div style="font-size:10px;opacity:0.8;">${streamStatus}: ${fmtMb(st.loadedCompressedBytes)} / ${fmtMb(st.totalCompressedBytes)}${cacheTag}</div>`;

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:4px;";

    const btnToggle = document.createElement("button");
    btnToggle.type = "button";
    btnToggle.textContent = collapsed ? "⚙" : "▾";
    btnToggle.title = collapsed ? "Streaming options & zones" : "Hide streaming options";
    btnToggle.style.cssText = "background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:4px;padding:2px 6px;cursor:pointer;font-size:11px;";
    btnToggle.addEventListener("click", () => {
      collapsed = !collapsed;
      render(manager.getState());
    });

    const btnClose = document.createElement("button");
    btnClose.type = "button";
    btnClose.textContent = "✕";
    btnClose.title = "Close bundle & free memory";
    btnClose.style.cssText = "background:#1e293b;color:#fca5a5;border:1px solid #334155;border-radius:4px;padding:2px 6px;cursor:pointer;font-size:10px;";
    btnClose.addEventListener("click", async () => {
      await manager.closeBundle();
      onStatus?.("Closed chunked bundle and freed memory.");
    });

    actions.appendChild(btnToggle);
    actions.appendChild(btnClose);
    header.appendChild(titleWrap);
    header.appendChild(actions);

    body.style.display = collapsed ? "none" : "block";
    body.innerHTML = "";

    // Auto-Stream by Camera bar (only shown when bundle has > 1 chunk)
    if (st.totalCount > 1) {
      const autoBar = document.createElement("div");
      autoBar.style.cssText =
        "display:flex;flex-direction:column;gap:3px;padding:5px 6px;margin-bottom:5px;" +
        "border-radius:6px;background:rgba(30,41,59,0.75);border:1px solid rgba(148,163,184,0.18);";

      const topRow = document.createElement("div");
      topRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";

      const autoLabel = document.createElement("span");
      autoLabel.style.cssText = "font-size:11px;font-weight:600;color:#e2e8f0;";
      autoLabel.textContent = "Auto-Stream (Camera)";
      autoLabel.title =
        "Automatically loads up to 2 detail zones closest to your camera when zoomed in, " +
        "and unloads far zones to save RAM. OFF = Principal Structure only.";

      const autoBtn = document.createElement("button");
      autoBtn.type = "button";
      autoBtn.dataset.testid = "svf2-autostream-toggle";
      autoBtn.textContent = st.autoStreamEnabled ? "ON" : "OFF";
      autoBtn.style.cssText = st.autoStreamEnabled
        ? "background:#0ea5e9;color:#082f49;border:1px solid #38bdf8;border-radius:999px;padding:1px 10px;font-size:10px;font-weight:700;cursor:pointer;"
        : "background:#1e293b;color:#94a3b8;border:1px solid #475569;border-radius:999px;padding:1px 10px;font-size:10px;font-weight:700;cursor:pointer;";
      autoBtn.addEventListener("click", async () => {
        const next = !st.autoStreamEnabled;
        onStatus?.(
          next
            ? "Auto-Stream ON — detail zones near camera will load automatically."
            : "Auto-Stream OFF — unloaded auto-streamed detail zones.",
        );
        await manager.setAutoStream(next);
      });

      topRow.appendChild(autoLabel);
      topRow.appendChild(autoBtn);
      autoBar.appendChild(topRow);

      // 3D Zone Grid overlay toggle (OFF by default)
      const gridRow = document.createElement("div");
      gridRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:2px;";

      const gridLabel = document.createElement("span");
      gridLabel.style.cssText = "font-size:11px;color:#cbd5e1;";
      gridLabel.textContent = "3D Zone Grid";
      gridLabel.title = "Show clickable floor outlines and A1/B2 labels for each zone (cyan = auto, green = pinned)";

      const gridOn = zoneOverlay.isVisible();
      const gridBtn = document.createElement("button");
      gridBtn.type = "button";
      gridBtn.dataset.testid = "svf2-zonegrid-toggle";
      gridBtn.textContent = gridOn ? "ON" : "OFF";
      gridBtn.style.cssText = gridOn
        ? "background:#16a34a;color:#052e16;border:1px solid #4ade80;border-radius:999px;padding:1px 10px;font-size:10px;font-weight:700;cursor:pointer;"
        : "background:#1e293b;color:#94a3b8;border:1px solid #475569;border-radius:999px;padding:1px 10px;font-size:10px;font-weight:700;cursor:pointer;";
      gridBtn.addEventListener("click", () => {
        const next = zoneOverlay.toggle();
        onStatus?.(next ? "3D Zone Grid ON — click any floor box to pin or unload that zone." : "3D Zone Grid OFF.");
        render(manager.getState());
      });

      gridRow.appendChild(gridLabel);
      gridRow.appendChild(gridBtn);
      autoBar.appendChild(gridRow);

      const hint = document.createElement("div");
      hint.style.cssText = "font-size:10px;color:#94a3b8;line-height:1.25;";
      if (!st.autoStreamEnabled) {
        hint.textContent = "OFF — Principal Structure only (fastest for conduit tracing)";
      } else if (st.autoStreamZoomedOut) {
        hint.textContent = "Zoomed out — Principal only (zoom in to stream bay details)";
      } else if (st.autoActiveNames.length > 0) {
        hint.textContent = `Streaming near camera: ${st.autoActiveNames.join(", ")}`;
      } else {
        hint.textContent = `Watching camera (max ${st.maxActiveDetailChunks} detail zones)`;
      }
      autoBar.appendChild(hint);
      body.appendChild(autoBar);
    }

    for (const ch of st.chunks) {
      const row = document.createElement("div");
      row.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 4px;" +
        "border-radius:4px;border-bottom:1px solid rgba(148,163,184,0.1);";

      const left = document.createElement("label");
      left.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;flex:1;min-width:0;";

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = ch.loaded;
      cb.disabled = ch.loading;
      cb.addEventListener("change", async () => {
        try {
          onStatus?.(cb.checked ? `Loading chunk ${ch.name} (${fmtMb(ch.compressedBytes)})…` : `Unloading ${ch.name}…`);
          await manager.toggleChunk(ch.id);
          onStatus?.(cb.checked ? `Loaded ${ch.name} (${ch.elements} elements).` : `Unloaded ${ch.name} (RAM freed).`);
        } catch (err) {
          console.error("[chunked-panel] toggleChunk error:", err);
          onStatus?.(`Chunk error: ${err?.message || err}`);
        }
      });

      const nameSpan = document.createElement("span");
      nameSpan.style.cssText = "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px;";
      nameSpan.textContent = ch.loading ? `${ch.name} (loading…)` : ch.name;
      nameSpan.title = `${ch.name} — ${ch.elements} elements, ${fmtMb(ch.compressedBytes)}`;

      left.appendChild(cb);
      left.appendChild(nameSpan);

      const right = document.createElement("div");
      right.style.cssText = "display:flex;align-items:center;gap:4px;flex-shrink:0;";

      if (ch.autoLoaded && ch.loaded) {
        const autoTag = document.createElement("span");
        autoTag.textContent = "AUTO";
        autoTag.title = "Auto-loaded by camera proximity (unloads automatically when you fly away)";
        autoTag.style.cssText =
          "font-size:9px;font-weight:700;padding:1px 4px;border-radius:3px;" +
          "background:rgba(14,165,233,0.22);color:#38bdf8;border:1px solid rgba(56,189,248,0.4);";
        right.appendChild(autoTag);
      } else if (st.autoStreamEnabled && ch.pinned && ch.loaded && !ch.isPrincipal) {
        const pinTag = document.createElement("span");
        pinTag.textContent = "📌";
        pinTag.title = "Pinned manually (won't be auto-unloaded by camera)";
        pinTag.style.cssText = "font-size:10px;";
        right.appendChild(pinTag);
      }

      const sizeBadge = document.createElement("span");
      sizeBadge.style.cssText = "font-size:10px;opacity:0.75;font-variant-numeric:tabular-nums;";
      sizeBadge.textContent = fmtMb(ch.compressedBytes);

      const focusBtn = document.createElement("button");
      focusBtn.type = "button";
      focusBtn.textContent = "🔍";
      focusBtn.title = `Focus camera on ${ch.name}`;
      focusBtn.style.cssText = "background:transparent;border:none;cursor:pointer;font-size:11px;padding:0 2px;";
      focusBtn.addEventListener("click", () => manager.focusChunk(ch.id));

      right.appendChild(sizeBadge);
      right.appendChild(focusBtn);

      row.appendChild(left);
      row.appendChild(right);
      body.appendChild(row);
    }
  }

  async function openWithTransport(transport) {
    sessionCacheHits = 0;
    const { manifest } = await manager.openBundle(transport);
    collapsed = true;
    onBundleOpened?.({ manifest, transport, manager });
    onStatus?.(`Opened bundle '${manifest.sourceName}' (${manifest.chunks.length} chunks). Loading first chunk…`);
    if (manifest.chunks.length > 0) {
      await manager.loadChunk(manifest.chunks[0].id);
      if (manifest.chunks.length > 1) {
        await manager.setAutoStream(true);
        onStatus?.(`Loaded '${manifest.chunks[0].name}' with Auto-Stream ON (nearest zones load automatically).`);
      } else {
        onStatus?.(`Loaded '${manifest.chunks[0].name}'.`);
      }
    }
    return manifest;
  }

  async function openBundleFromUrl(url) {
    const transport = createHttpBundleTransport(url, {
      cache: sharedCache,
      onCacheHit: () => {
        sessionCacheHits++;
      },
    });
    const manifest = await openWithTransport(transport);
    saveRecentBundleUrl(transport.baseUrl);
    render(manager.getState());
    return manifest;
  }

  function showOpenUrlModal() {
    const existing = document.getElementById("svf2-url-modal-backdrop");
    if (existing) existing.remove();
    const recent = loadRecentBundleUrls();

    const backdrop = document.createElement("div");
    backdrop.id = "svf2-url-modal-backdrop";
    backdrop.style.cssText =
      "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;" +
      "background:rgba(2,6,23,0.72);backdrop-filter:blur(4px);font:13px/1.4 system-ui,sans-serif;color:#e2e8f0;";

    const card = document.createElement("div");
    card.style.cssText =
      "width:min(460px,92vw);background:#0f172a;border:1px solid #334155;" +
      "border-radius:8px;padding:16px 18px;box-shadow:0 16px 40px rgba(0,0,0,0.5);";

    card.innerHTML =
      `<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">` +
        `<div style="font-size:14px;font-weight:600;color:#f8fafc;">Open Cloud Bundle URL</div>` +
        `<button type="button" data-action="close" style="background:transparent;border:none;color:#94a3b8;font-size:15px;cursor:pointer;">✕</button>` +
      `</div>` +
      `<p style="margin:0 0 10px;font-size:12px;color:#94a3b8;">Paste a <code>.fragbundle</code> folder URL (Cloudflare R2, S3, or HTTP). Chunks are cached locally in IndexedDB.</p>` +
      `<input type="url" data-role="url-input" placeholder="https://example.r2.dev/Plant.fragbundle" value="${recent[0] || ""}" style="width:100%;box-sizing:border-box;background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:5px;padding:7px 10px;font-size:12px;margin-bottom:10px;" />` +
      (recent.length > 0
        ? `<div style="margin-bottom:12px;"><div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Recent URLs</div><div data-role="recent-list" style="display:flex;flex-direction:column;gap:4px;"></div></div>`
        : "") +
      `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">` +
        `<button type="button" data-action="clear-cache" style="background:transparent;color:#94a3b8;border:1px solid #334155;padding:5px 9px;border-radius:5px;font-size:11px;cursor:pointer;">Clear Cache</button>` +
        `<div style="display:flex;gap:8px;">` +
          `<button type="button" data-action="close" style="background:transparent;color:#94a3b8;border:1px solid #334155;padding:6px 10px;border-radius:5px;font-size:12px;cursor:pointer;">Cancel</button>` +
          `<button type="button" data-action="load" style="background:#0284c7;color:#f8fafc;border:none;font-weight:600;padding:6px 14px;border-radius:5px;font-size:12px;cursor:pointer;">Stream Bundle</button>` +
        `</div>` +
      `</div>`;

    const close = () => backdrop.remove();
    backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
    card.querySelectorAll('[data-action="close"]').forEach((b) => b.addEventListener("click", close));

    const input = card.querySelector('[data-role="url-input"]');
    const recentList = card.querySelector('[data-role="recent-list"]');
    if (recentList) {
      for (const u of recent) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = u;
        btn.style.cssText =
          "text-align:left;background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:4px;" +
          "padding:4px 8px;font-size:11px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
        btn.addEventListener("click", () => { input.value = u; });
        recentList.appendChild(btn);
      }
    }

    card.querySelector('[data-action="clear-cache"]')?.addEventListener("click", async () => {
      await sharedCache.clear();
      sessionCacheHits = 0;
      onStatus?.("Cleared local IndexedDB chunk cache.");
      close();
    });

    const submit = async () => {
      const url = input.value.trim();
      if (!url) return;
      close();
      try {
        await openBundleFromUrl(url);
      } catch (err) {
        console.error("[chunked-panel] openBundleFromUrl error:", err);
        onStatus?.(`Cloud bundle error: ${err?.message || err}`);
        alert(`Could not open cloud bundle: ${err?.message || err}`);
      }
    };
    card.querySelector('[data-action="load"]')?.addEventListener("click", submit);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });

    backdrop.appendChild(card);
    document.body.appendChild(backdrop);
    input.focus();
  }

  folderInput.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;
    try {
      const transport = createLocalFolderTransport(files);
      await openWithTransport(transport);
    } catch (err) {
      console.error("[chunked-panel] openBundle error:", err);
      onStatus?.(`Bundle error: ${err?.message || err}`);
      alert(`Could not open chunked bundle: ${err?.message || err}`);
    }
  });

  manager.subscribe(render);
  render(manager.getState());
  container.appendChild(host);

  // Support zero-click deep links: ?bundle=https://.../Plant.fragbundle
  try {
    const bundleParam = new URLSearchParams(window.location.search).get("bundle");
    if (bundleParam) {
      openBundleFromUrl(bundleParam).catch((err) => {
        console.error("[chunked-panel] deep-link ?bundle= error:", err);
        onStatus?.(`Deep-link bundle error: ${err?.message || err}`);
      });
    }
  } catch { /* noop */ }

  return {
    manager,
    cache: sharedCache,
    zoneOverlay,
    openPicker() {
      folderInput.click();
    },
    openUrlModal() {
      showOpenUrlModal();
    },
    async clearCache() {
      await sharedCache.clear();
      sessionCacheHits = 0;
      onStatus?.("Cleared cached cloud .fragbundle chunks.");
    },
    openBundleFromUrl,
    dispose() {
      zoneOverlay.dispose();
      manager.closeBundle();
      host.remove();
    },
  };
}

/**
 * Shared modal explaining the hybrid Small-IFC (in-browser) / Large-IFC (ifc2frag.exe) workflow.
 * Works on any static host with zero backend dependency.
 */
export function showDesktopCompilerModal({
  onOpenBundle = null,
  downloadUrl = "",
} = {}) {
  if (typeof document === "undefined") return null;
  const existing = document.getElementById("svf2-compiler-modal-backdrop");
  if (existing) existing.remove();

  const isLocalHost =
    typeof window !== "undefined" &&
    /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location?.hostname || "");
  const resolvedUrl =
    downloadUrl ||
    (typeof import.meta !== "undefined" && import.meta.env?.VITE_COMPILER_DOWNLOAD_URL) ||
    (isLocalHost
      ? "/covillaf/downloads/ifc2frag.exe"
      : "https://github.com/Ntifragility/Project_Bim-Tracker/releases/latest");
  const isDirectDownload = resolvedUrl.endsWith(".exe");

  const backdrop = document.createElement("div");
  backdrop.id = "svf2-compiler-modal-backdrop";
  backdrop.style.cssText =
    "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;" +
    "background:rgba(2,6,23,0.72);backdrop-filter:blur(4px);font:13px/1.45 system-ui,sans-serif;color:#e2e8f0;";

  const card = document.createElement("div");
  card.style.cssText =
    "width:min(420px,92vw);background:#0f172a;border:1px solid #334155;" +
    "border-radius:8px;padding:16px 18px;box-shadow:0 16px 40px rgba(0,0,0,0.5);";

  card.innerHTML =
    `<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">` +
      `<div style="font-size:14px;font-weight:600;color:#f8fafc;">IFC Desktop Compiler</div>` +
      `<button type="button" data-action="close" aria-label="Close" style="background:transparent;border:none;color:#94a3b8;font-size:15px;cursor:pointer;padding:2px 4px;">✕</button>` +
    `</div>` +
    `<p style="margin:0 0 12px;font-size:12px;color:#94a3b8;">Convert IFC files over 200 MB into <code>.fragbundle</code> folders before loading.</p>` +
    `<div style="background:#1e293b;border:1px solid #334155;border-radius:6px;padding:10px 12px;margin-bottom:14px;font-size:12px;color:#cbd5e1;display:flex;flex-direction:column;gap:6px;">` +
      `<div><strong style="color:#f1f5f9;">&lt; 200 MB:</strong> Load directly with <em>Open Native IFC</em>.</div>` +
      `<div><strong style="color:#f1f5f9;">&ge; 200 MB:</strong> Run <code>ifc2frag.exe</code> on your <code>.ifc</code> file.</div>` +
      `<div><strong style="color:#f1f5f9;">Open:</strong> Select the output <code>.fragbundle</code> folder via <em>Open Chunked Bundle</em>.</div>` +
    `</div>` +
    `<div style="display:flex;gap:8px;justify-content:flex-end;">` +
      `<a href="${resolvedUrl}" ${isDirectDownload ? 'download="ifc2frag.exe"' : 'target="_blank" rel="noopener noreferrer"'} style="text-decoration:none;background:#0284c7;color:#f8fafc;font-weight:600;padding:6px 12px;border-radius:5px;font-size:12px;">Download ifc2frag.exe</a>` +
      (typeof onOpenBundle === "function"
        ? `<button type="button" data-action="open-bundle" style="background:#1e293b;color:#e2e8f0;border:1px solid #475569;font-weight:500;padding:6px 12px;border-radius:5px;font-size:12px;cursor:pointer;">Open Bundle</button>`
        : "") +
      `<button type="button" data-action="close" style="background:transparent;color:#94a3b8;border:1px solid #334155;padding:6px 10px;border-radius:5px;font-size:12px;cursor:pointer;">Close</button>` +
    `</div>`;

  const close = () => backdrop.remove();
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  card.querySelectorAll('[data-action="close"]').forEach((btn) => btn.addEventListener("click", close));
  const openBtn = card.querySelector('[data-action="open-bundle"]');
  if (openBtn && typeof onOpenBundle === "function") {
    openBtn.addEventListener("click", () => {
      close();
      onOpenBundle();
    });
  }

  backdrop.appendChild(card);
  document.body.appendChild(backdrop);
  return { close };
}
