// conduit-takeoff/src/ui/model-visibility.js
// Conduit Takeoff Model -> Visibility viewport controller (1:1 parity with Cable Tray Model tab):
//   - Grid (resolves That Open OBC.Grids world grid reliably)
//   - Wireframe (delegates to viewer-core engine.setWireframe)
//   - Dark Mode (toggles scene background #0a0b0e <-> #f3f4f6)
//   - Floating Tags (projects 3D floating run & marker tags onto the viewport)

import * as OBC from '@thatopen/components';
import * as THREE from 'three';

const FLOATING_TAGS_STORAGE_KEY = 'covillaf:conduitFloatingTagsActive';

function readInitialFloatingState() {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(FLOATING_TAGS_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function createModelVisibility({ state, els, engine, api }) {
  state.isWireframe = Boolean(state.isWireframe);
  state.isDarkMode = state.isDarkMode !== false;
  state.isFloatingLabelsActive = readInitialFloatingState();

  function reportStatus(message) {
    if (els?.statusText) {
      els.statusText.textContent = message;
    }
    api.ribbonApi?.setStatus?.('status-text', message);
  }

  function resolveWorldGrid() {
    try {
      const grids = engine?.components?.get?.(OBC.Grids);
      for (const [worldId, grid] of grids?.list ?? []) {
        if (worldId === engine?.world?.uuid) return grid;
      }
      const first = grids?.list?.values?.().next?.().value;
      if (first) return first;
    } catch {
      /* fallback below */
    }
    return (
      engine?.world?.scene?.three?.children?.find(
        (ch) => ch.name === 'Grid' || ch.isGridHelper || ch.type === 'GridHelper',
      ) ?? null
    );
  }

  function toggleGrid() {
    const grid = resolveWorldGrid();
    if (!grid) return false;
    const current =
      typeof grid.visible === 'boolean'
        ? grid.visible
        : typeof grid.three?.visible === 'boolean'
          ? grid.three.visible
          : true;
    const next = !current;
    if ('visible' in grid) grid.visible = next;
    if (grid.three) grid.three.visible = next;
    reportStatus(next ? 'Grid visible' : 'Grid hidden');
    return next;
  }

  function toggleWireframe() {
    state.isWireframe = !state.isWireframe;
    engine?.setWireframe?.(state.isWireframe);
    reportStatus(state.isWireframe ? 'Wireframe mode enabled' : 'Wireframe mode disabled');
    return state.isWireframe;
  }

  function toggleDarkMode() {
    state.isDarkMode = !state.isDarkMode;
    const bg = new THREE.Color(state.isDarkMode ? '#0a0b0e' : '#f3f4f6');
    if (engine?.world?.scene?.three) {
      engine.world.scene.three.background = bg;
    }
    reportStatus(state.isDarkMode ? 'Dark Mode canvas active' : 'Light Mode canvas active');
    return state.isDarkMode;
  }

  // 3D Floating Run & Marker Tags overlay
  let overlayEl = null;
  let rafPending = false;
  const projVec = new THREE.Vector3();

  function ensureOverlay() {
    if (overlayEl || typeof document === 'undefined' || !els?.viewerContainer) return overlayEl;
    overlayEl = document.createElement('div');
    overlayEl.id = 'conduit-floating-tags-layer';
    overlayEl.style.cssText =
      'position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:22;';
    els.viewerContainer.appendChild(overlayEl);
    return overlayEl;
  }

  function computeRunMidpoint(run) {
    const nodeIds = run?.nodeIds || [];
    if (!nodeIds.length || !state?.backend?.nodeById) return null;
    const pts = nodeIds
      .map((id) => state.backend.nodeById(state.network, id))
      .filter(Boolean);
    if (pts.length === 0) return null;
    if (pts.length === 1) return { x: pts[0].x, y: pts[0].y, z: pts[0].z };

    let totalLen = 0;
    const segLens = [];
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i].x - pts[i - 1].x;
      const dy = pts[i].y - pts[i - 1].y;
      const dz = pts[i].z - pts[i - 1].z;
      const len = Math.hypot(dx, dy, dz);
      segLens.push(len);
      totalLen += len;
    }
    const half = totalLen * 0.5;
    let acc = 0;
    for (let i = 0; i < segLens.length; i++) {
      const seg = segLens[i];
      if (acc + seg >= half && seg > 1e-6) {
        const t = (half - acc) / seg;
        return {
          x: pts[i].x + (pts[i + 1].x - pts[i].x) * t,
          y: pts[i].y + (pts[i + 1].y - pts[i].y) * t + 0.16,
          z: pts[i].z + (pts[i + 1].z - pts[i].z) * t,
        };
      }
      acc += seg;
    }
    const mid = pts[Math.floor(pts.length / 2)];
    return { x: mid.x, y: mid.y + 0.16, z: mid.z };
  }

  function renderFloatingTagsNow() {
    rafPending = false;
    if (!state.isFloatingLabelsActive) {
      if (overlayEl) {
        overlayEl.style.display = 'none';
        overlayEl.innerHTML = '';
      }
      return;
    }

    const layer = ensureOverlay();
    const cam = engine?.world?.camera?.three;
    const container = els?.viewerContainer;
    if (!layer || !cam || !container) return;

    layer.style.display = 'block';
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const runs = Object.values(state.network?.runs || {});
    const markers = state.markerStore?.getAll?.() || [];
    const items = [];

    for (const run of runs) {
      const pt = computeRunMidpoint(run);
      if (!pt) continue;
      const color = state.diameterRegistry?.getColor?.(run.size) || '#38bdf8';
      const label = `${run.name || `Run ${run.id}`} · ${run.size || ''}`.trim();
      items.push({ kind: 'run', id: run.id, pt, color, label, selected: state.selectedRunId === run.id });
    }

    for (const mk of markers) {
      if (!mk?.position) continue;
      items.push({
        kind: 'marker',
        id: mk.id,
        pt: { x: mk.position.x, y: mk.position.y + 0.18, z: mk.position.z },
        color: '#f59e0b',
        label: mk.notes || mk.type || `Box ${mk.id}`,
        selected: false,
      });
    }

    layer.innerHTML = '';
    for (const item of items) {
      projVec.set(item.pt.x, item.pt.y, item.pt.z).project(cam);
      if (projVec.z < -1 || projVec.z > 1) continue;
      const x = (projVec.x * 0.5 + 0.5) * rect.width;
      const y = (-projVec.y * 0.5 + 0.5) * rect.height;
      if (x < -80 || x > rect.width + 80 || y < -40 || y > rect.height + 40) continue;

      const badge = document.createElement('button');
      badge.type = 'button';
      badge.textContent = item.label;
      badge.style.cssText =
        `position:absolute;left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;transform:translate(-50%,-100%);` +
        'pointer-events:auto;cursor:pointer;white-space:nowrap;border-radius:4px;padding:2px 7px;' +
        'font:600 11px/1.3 system-ui,-apple-system,sans-serif;color:#f8fafc;' +
        `background:${item.selected ? '#0284c7' : 'rgba(15,23,42,0.9)'};` +
        `border:1px solid ${item.color};box-shadow:0 3px 10px rgba(0,0,0,0.45);`;

      if (item.kind === 'run') {
        badge.addEventListener('pointerdown', (e) => e.stopPropagation());
        badge.addEventListener('click', (e) => {
          e.stopPropagation();
          state.selectedRunId = item.id;
          api.renderRunsList?.(api.drawingTool);
          api.updatePropertiesPalette?.(item.id);
          scheduleFloatingTagsRefresh();
        });
      }
      layer.appendChild(badge);
    }
  }

  function scheduleFloatingTagsRefresh() {
    if (!state.isFloatingLabelsActive) return;
    if (rafPending) return;
    rafPending = true;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(renderFloatingTagsNow);
    } else {
      renderFloatingTagsNow();
    }
  }

  function setFloatingTagsActive(next) {
    state.isFloatingLabelsActive = Boolean(next);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(FLOATING_TAGS_STORAGE_KEY, String(state.isFloatingLabelsActive));
      } catch {
        /* noop */
      }
    }
    if (state.isFloatingLabelsActive) {
      renderFloatingTagsNow();
      const count = Object.keys(state.network?.runs || {}).length;
      reportStatus(
        count > 0
          ? `Floating Tags ON (${count} conduit run${count === 1 ? '' : 's'})`
          : 'Floating Tags ON (trace conduit runs to see 3D floating tags)',
      );
    } else {
      renderFloatingTagsNow();
      reportStatus('Floating Tags OFF');
    }
    return state.isFloatingLabelsActive;
  }

  function toggleFloatingTags() {
    return setFloatingTagsActive(!state.isFloatingLabelsActive);
  }

  const controls = engine?.world?.camera?.controls;
  controls?.addEventListener?.('update', scheduleFloatingTagsRefresh);
  state.commandStack?.subscribe?.(scheduleFloatingTagsRefresh);
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', scheduleFloatingTagsRefresh);
  }
  if (state.isFloatingLabelsActive) {
    scheduleFloatingTagsRefresh();
  }

  api.resolveWorldGrid = resolveWorldGrid;
  api.toggleGrid = toggleGrid;
  api.toggleWireframe = toggleWireframe;
  api.toggleDarkMode = toggleDarkMode;
  api.toggleFloatingTags = toggleFloatingTags;
  api.setFloatingLabelsActive = setFloatingTagsActive;
  api.refreshFloatingTags = scheduleFloatingTagsRefresh;

  return {
    resolveWorldGrid,
    toggleGrid,
    toggleWireframe,
    toggleDarkMode,
    toggleFloatingTags,
    setFloatingTagsActive,
    refreshFloatingTags: scheduleFloatingTagsRefresh,
  };
}
