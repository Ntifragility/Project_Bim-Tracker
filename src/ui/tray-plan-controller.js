// src/ui/tray-plan-controller.js
// Session controller for Cable Tray Plan View (Phase 1).
// Owns lifecycle, single-capture 3D snapshot, monotonic generation counter,
// true orthographic top-down camera, reversible horizontal section clipping,
// plan-only tag overlay, and safe restoration on exit / model unload.

import * as THREE from 'three';
import * as OBF from '@thatopen/components-front';
import { isEligibleTrayElement } from '../tagging/tag-sync.js';
import {
  computeClippedAnchorPoint,
  filterPlanCandidates,
  formatPlanTagText,
  formatSignedMetres,
  transformRangeToWorldY,
  validatePlanRangeInput,
  verifyCommonProjectReference,
} from './tray-plan-range.js';

const DEFAULT_DRAFT = Object.freeze({
  elevation: '',
  below: '0.500',
  above: '0.500',
  tagMode: 'unique',
});

export function createTrayPlanController(ctx, dom, api) {
  let phase = 'idle'; // 'idle' | 'editing' | 'applying' | 'active' | 'restoring'
  let draft = { ...DEFAULT_DRAFT };
  let applied = null;
  let snapshot = null;
  let generation = 0;
  let lastError = '';
  let lastWarning = '';

  const listeners = new Set();
  const planMarkerKeys = new Map(); // `${modelId}:${localId}` -> OBF.Marker id
  const cleanupHandles = [];

  function emit() {
    const st = getState();
    for (const cb of listeners) {
      try {
        cb(st);
      } catch (err) {
        console.warn('[TrayPlanView] listener error:', err);
      }
    }
    api.refreshRibbon?.();
  }

  function isActive() {
    return phase === 'active' || phase === 'applying';
  }

  function isPanelRelevant() {
    return phase !== 'idle';
  }

  function hasUnappliedDraftChanges() {
    if (!applied) return Boolean(String(draft.elevation ?? '').trim());
    const parsed = validatePlanRangeInput(draft);
    if (!parsed.ok) return true;
    return (
      Math.abs(parsed.elevationM - applied.elevationM) > 1e-9 ||
      Math.abs(parsed.belowM - applied.belowM) > 1e-9 ||
      Math.abs(parsed.aboveM - applied.aboveM) > 1e-9
    );
  }

  function getState() {
    const preview = validatePlanRangeInput(draft);
    const coordMode = api.getCoordMode?.() || 'project';
    return {
      phase,
      active: isActive(),
      coordMode,
      datumRequiresSwitch: coordMode !== 'project',
      draft: { ...draft },
      draftPreview: preview.ok
        ? `${formatSignedMetres(preview.lowerM)} to ${formatSignedMetres(preview.upperM)} m`
        : null,
      draftError: preview.ok ? '' : preview.error,
      unappliedChanges: hasUnappliedDraftChanges(),
      applied: applied ? { ...applied } : null,
      error: lastError,
      warning: lastWarning,
      canFit: Boolean(applied?.hasVisibleGeometry && isActive()),
      markerCount: planMarkerKeys.size,
    };
  }

  function clearPlanMarkers() {
    const markers = ctx.components?.get?.(OBF.Marker);
    if (markers) {
      for (const markerId of planMarkerKeys.values()) {
        try {
          markers.delete(markerId);
        } catch {
          /* noop */
        }
      }
      try {
        if (typeof markers.resetMarkers === 'function') markers.resetMarkers();
      } catch {
        /* noop */
      }
    }
    planMarkerKeys.clear();
  }

  function captureSnapshotOnce() {
    if (snapshot) return snapshot;
    const world = ctx.world;
    const camObj = world?.camera;
    const threeCam = camObj?.three;
    const controls = camObj?.controls;

    const target = new THREE.Vector3(0, 0, 0);
    if (controls?.getTarget) {
      try {
        controls.getTarget(target);
      } catch {
        /* noop */
      }
    }

    const pos = threeCam?.position ? threeCam.position.toArray() : [12, 12, 12];
    const mouseButtons = controls?.mouseButtons ? { ...controls.mouseButtons } : null;

    snapshot = {
      projection: camObj?.projection?.current || (threeCam?.isOrthographicCamera ? 'Orthographic' : 'Perspective'),
      position: pos,
      target: target.toArray(),
      zoom: threeCam?.zoom ?? 1,
      controls: controls
        ? {
            mouseButtons,
            minPolarAngle: controls.minPolarAngle,
            maxPolarAngle: controls.maxPolarAngle,
            minAzimuthAngle: controls.minAzimuthAngle,
            maxAzimuthAngle: controls.maxAzimuthAngle,
            enabled: controls.enabled,
          }
        : null,
      autoOrbitActive: Boolean(ctx.engine?.autoOrbit?.isActive?.()),
      cursorOrbitPivot: Boolean(ctx.engine?.cameraNav?.getState?.()?.cursorOrbitPivot ?? true),
      normalLabelsVisible: Boolean(ctx.tagLabelManager?.isActive?.() ?? ctx.isFloatingLabelsActive),
      clickToTagWasActive: Boolean(api.taggingAuxBar?.isClickToTagActive?.()),
    };
    return snapshot;
  }

  function applyOrthographicTopCamera({ preserveFraming = false, fitBox = null } = {}) {
    const camObj = ctx.world?.camera;
    const controls = camObj?.controls;
    if (!camObj || !controls) {
      throw new Error('Viewer camera or controls are unavailable.');
    }
    if (!camObj.projection || typeof camObj.projection.set !== 'function') {
      throw new Error('True orthographic projection is not supported by the active viewer camera.');
    }

    // Preserve horizontal center & zoom when changing elevation while already in Plan View
    const prevTarget = new THREE.Vector3();
    let prevZoom = camObj.three?.zoom ?? 1;
    if (preserveFraming && controls.getTarget) {
      controls.getTarget(prevTarget);
    }

    // Switch to true Orthographic projection (updates camera.three, controls, raycaster, renderer)
    if (camObj.projection.current !== 'Orthographic') {
      camObj.projection.set('Orthographic');
    }

    const orthoCam = camObj.three;
    if (orthoCam && !orthoCam.isOrthographicCamera) {
      throw new Error('Camera failed to switch into Orthographic projection.');
    }

    // Suspend orbit/tilt & lock straight-down world -Y orientation (north-up, consistent with Top View)
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = 0.0001;
    controls.minAzimuthAngle = 0;
    controls.maxAzimuthAngle = 0;

    const ACTION = controls.constructor?.ACTION;
    if (ACTION && controls.mouseButtons) {
      controls.mouseButtons.left = ACTION.TRUCK;
      controls.mouseButtons.middle = ACTION.TRUCK;
      controls.mouseButtons.right = ACTION.TRUCK;
    }

    ctx.engine?.autoOrbit?.stop?.();
    ctx.engine?.cameraNav?.setCursorOrbitPivotEnabled?.(false);

    const midY = applied ? (applied.worldMinY + applied.worldMaxY) * 0.5 : 0;
    const camHeight = Math.max(50, (applied ? applied.worldMaxY : 0) + 120);

    if (preserveFraming) {
      controls.setLookAt(prevTarget.x, camHeight, prevTarget.z, prevTarget.x, midY, prevTarget.z, false);
      if (orthoCam && Number.isFinite(prevZoom) && prevZoom > 0) {
        orthoCam.zoom = prevZoom;
        orthoCam.updateProjectionMatrix?.();
        controls.zoomTo?.(prevZoom, false);
      }
    } else if (fitBox && !fitBox.isEmpty()) {
      const center = fitBox.getCenter(new THREE.Vector3());
      const size = fitBox.getSize(new THREE.Vector3());
      const span = Math.max(size.x, size.z, 2);
      controls.setLookAt(center.x, camHeight, center.z, center.x, midY, center.z, false);
      if (typeof controls.fitToBox === 'function') {
        try {
          controls.fitToBox(fitBox, false, { paddingLeft: 1.5, paddingRight: 1.5, paddingTop: 1.5, paddingBottom: 1.5 });
        } catch {
          /* fallback below */
        }
      } else if (orthoCam && orthoCam.top > 0) {
        const halfH = Math.max(span * 0.65, 1);
        const zoom = Math.max(0.01, (orthoCam.top - orthoCam.bottom) / (2 * halfH));
        orthoCam.zoom = zoom;
        orthoCam.updateProjectionMatrix?.();
      }
    } else {
      controls.setLookAt(0, camHeight, 0, 0, midY, 0, false);
    }

    try {
      ctx.fragments?.core?.update?.(true);
    } catch {
      /* noop */
    }
  }

  function isElementVisibleInScene(modelId, localId) {
    const entry = api.findLoadedModelEntry?.(modelId);
    if (!entry || entry.visible === false) return false;
    if (entry.model?.object && entry.model.object.visible === false) return false;

    const vis = ctx.engine?.visibility;
    if (vis && typeof vis.isItemVisible === 'function') {
      if (!vis.isItemVisible(modelId, Number(localId))) return false;
    }

    const iso = ctx.engine?.isolation;
    const isoMode = typeof iso?.getMode === 'function' ? iso.getMode() : 'none';
    if (isoMode === 'hard' || isoMode === 'ghost') {
      const isoMap = iso.getIsolatedElements?.() || {};
      const set = isoMap[modelId];
      if (!set) return false;
      const has = set instanceof Set ? set.has(Number(localId)) : Array.isArray(set) && set.includes(Number(localId));
      if (!has) return false;
    }
    return true;
  }

  async function computeInRangeGeometryAndBounds(worldMinY, worldMaxY, gen) {
    const unionBox = new THREE.Box3();
    let hasVisibleGeometry = false;
    const visibleModels = (ctx.loadedModels || []).filter(
      (m) => m?.visible !== false && (!m.model?.object || m.model.object.visible !== false),
    );

    // Check model-level bounds first for fast empty-range detection
    for (const entry of visibleModels) {
      if (gen !== generation) return null;
      const rawBox = entry.model?.coreBox || entry.model?.box;
      if (rawBox && !rawBox.isEmpty()) {
        if (rawBox.max.y >= worldMinY - 1e-4 && rawBox.min.y <= worldMaxY + 1e-4) {
          hasVisibleGeometry = true;
          const clippedMin = new THREE.Vector3(rawBox.min.x, Math.max(rawBox.min.y, worldMinY), rawBox.min.z);
          const clippedMax = new THREE.Vector3(rawBox.max.x, Math.min(rawBox.max.y, worldMaxY), rawBox.max.z);
          unionBox.expandByPoint(clippedMin);
          unionBox.expandByPoint(clippedMax);
        }
      }
    }

    // Refine bounds from in-range tray/fitting candidates when available
    const modelIndex = ctx.engine?.modelIndex;
    const records = modelIndex?.getRecords?.({ visibleOnly: true }) || [];
    const trayBoxes = new THREE.Box3();
    let trayCandidateCount = 0;

    // Batch box lookup per model for eligible visible trays/fittings
    const byModel = new Map();
    for (const rec of records) {
      if (!rec?.modelId || !Number.isFinite(Number(rec.localId))) continue;
      if (!isEligibleTrayElement(rec)) continue;
      if (!isElementVisibleInScene(rec.modelId, rec.localId)) continue;
      if (!byModel.has(rec.modelId)) byModel.set(rec.modelId, []);
      byModel.get(rec.modelId).push(rec);
    }

    const candidateBoxesByKey = new Map();
    for (const [modelId, recs] of byModel.entries()) {
      if (gen !== generation) return null;
      const entry = api.findLoadedModelEntry?.(modelId);
      const model = entry?.model;
      if (!model || typeof model.getBoxes !== 'function') continue;
      const ids = recs.map((r) => Number(r.localId));
      let boxes = [];
      try {
        boxes = await model.getBoxes(ids);
      } catch {
        boxes = [];
      }
      if (gen !== generation) return null;
      for (let i = 0; i < recs.length; i++) {
        const b = boxes?.[i];
        if (!b || b.isEmpty?.() || !b.min || !b.max) continue;
        if (b.max.y >= worldMinY - 1e-4 && b.min.y <= worldMaxY + 1e-4) {
          trayCandidateCount += 1;
          hasVisibleGeometry = true;
          const key = `${modelId}:${Number(recs[i].localId)}`;
          candidateBoxesByKey.set(key, b);
          trayBoxes.expandByPoint(new THREE.Vector3(b.min.x, Math.max(b.min.y, worldMinY), b.min.z));
          trayBoxes.expandByPoint(new THREE.Vector3(b.max.x, Math.min(b.max.y, worldMaxY), b.max.z));
        }
      }
    }

    const fitBox = !trayBoxes.isEmpty() ? trayBoxes : !unionBox.isEmpty() ? unionBox : null;
    return { hasVisibleGeometry, trayCandidateCount, fitBox, candidateBoxesByKey };
  }

  async function refreshPlanLabels(gen, candidateBoxesByKey = null) {
    clearPlanMarkers();
    if (!applied || !isActive() || draft.tagMode === 'off') return 0;

    const markers = ctx.components?.get?.(OBF.Marker);
    if (!markers || !ctx.world) return 0;

    const effective = typeof api.getEffectiveTaggedElements === 'function'
      ? api.getEffectiveTaggedElements()
      : [];
    if (!Array.isArray(effective) || effective.length === 0) return 0;

    // Filter to eligible visible trays/fittings that have text for the current tagMode
    const eligible = [];
    const byModelMissingBox = new Map();
    for (const elem of effective) {
      if (!elem?.modelId || !Number.isFinite(Number(elem.localId))) continue;
      const key = `${elem.modelId}:${Number(elem.localId)}`;
      const rec = ctx.engine?.modelIndex?.getRecord?.(elem.modelId, Number(elem.localId)) || elem;
      if (!isEligibleTrayElement(rec)) continue;
      if (!isElementVisibleInScene(elem.modelId, elem.localId)) continue;

      const labelText = formatPlanTagText({
        uniqueTag: elem.elementTag || '',
        systemTag: elem.systemTag || '',
        tagMode: draft.tagMode,
      });
      if (!labelText) continue;

      eligible.push({ elem, key, labelText });
      if (!candidateBoxesByKey?.has(key)) {
        if (!byModelMissingBox.has(elem.modelId)) byModelMissingBox.set(elem.modelId, []);
        byModelMissingBox.get(elem.modelId).push(Number(elem.localId));
      }
    }

    const resolvedBoxes = new Map(candidateBoxesByKey || []);
    for (const [modelId, ids] of byModelMissingBox.entries()) {
      if (gen !== generation) return 0;
      const entry = api.findLoadedModelEntry?.(modelId);
      const model = entry?.model;
      if (!model || typeof model.getBoxes !== 'function') continue;
      try {
        const boxes = await model.getBoxes(ids);
        if (gen !== generation) return 0;
        for (let i = 0; i < ids.length; i++) {
          const b = boxes?.[i];
          if (b && !b.isEmpty?.() && b.min && b.max) {
            resolvedBoxes.set(`${modelId}:${ids[i]}`, b);
          }
        }
      } catch {
        /* ignore */
      }
    }

    // Apply pure inclusive overlap filter
    const rawCandidates = [];
    for (const item of eligible) {
      const box = resolvedBoxes.get(item.key);
      if (!box) continue;
      rawCandidates.push({
        modelId: item.elem.modelId,
        localId: Number(item.elem.localId),
        globalId: item.elem.globalId || '',
        labelText: item.labelText,
        minY: box.min.y,
        maxY: box.max.y,
        box,
      });
    }

    const inRange = filterPlanCandidates(rawCandidates, {
      worldMinY: applied.worldMinY,
      worldMaxY: applied.worldMaxY,
      isVisible: isElementVisibleInScene,
    });

    for (const cand of inRange) {
      if (gen !== generation) return 0;
      const anchor = computeClippedAnchorPoint({
        boxMin: cand.box.min,
        boxMax: cand.box.max,
        worldMinY: applied.worldMinY,
        worldMaxY: applied.worldMaxY,
        allowBoxCenter: true,
      });
      if (!anchor) continue;

      const el = document.createElement('div');
      el.className = 'tray-plan-tag-marker';
      el.style.cssText =
        'pointer-events:none;user-select:none;background:rgba(15,23,42,0.88);color:#f8fafc;' +
        'border:1px solid #38bdf8;border-radius:3px;padding:1px 5px;font:600 10.5px/1.25 "Segoe UI",system-ui,sans-serif;' +
        'white-space:pre;text-align:center;box-shadow:0 2px 6px rgba(0,0,0,0.35);';
      el.textContent = cand.labelText;
      el.dataset.modelId = cand.modelId;
      el.dataset.localId = String(cand.localId);
      if (cand.globalId) el.dataset.globalId = cand.globalId;

      try {
        const markerId = markers.create(ctx.world, el, new THREE.Vector3(anchor.x, anchor.y, anchor.z));
        if (markerId) planMarkerKeys.set(cand.key, markerId);
      } catch (err) {
        console.warn('[TrayPlanView] Marker create failed:', err);
      }
    }

    return planMarkerKeys.size;
  }

  function enter() {
    if (phase === 'idle') {
      phase = 'editing';
      lastError = '';
      lastWarning = '';
      emit();
    }
    return getState();
  }

  function updateDraft(patch = {}) {
    draft = { ...draft, ...patch };
    lastError = '';
    emit();
    return getState();
  }

  async function apply(nextDraft = null) {
    if (nextDraft && typeof nextDraft === 'object') {
      draft = { ...draft, ...nextDraft };
    }

    // 1. Validate datum mode (Phase 1 requires Project Base Point)
    const coordMode = api.getCoordMode?.() || 'project';
    if (coordMode !== 'project') {
      lastError = 'Plan View requires Project Base Point. Switch coordinate mode before applying.';
      emit();
      return { ok: false, error: lastError };
    }

    // 2. Validate model availability & common Project Base Point reference
    const refCheck = verifyCommonProjectReference(ctx.loadedModels, ctx.engine?.coordinates);
    if (!refCheck.ok) {
      lastError = refCheck.error;
      emit();
      return { ok: false, error: lastError };
    }

    // 3. Validate numeric inputs
    const parsed = validatePlanRangeInput(draft);
    if (!parsed.ok) {
      lastError = parsed.error;
      emit();
      return { ok: false, error: lastError };
    }

    // 4. Transform both limits via Project Base Point transform
    const coords = ctx.engine?.coordinates;
    const worldRange = transformRangeToWorldY({
      lowerM: parsed.lowerM,
      upperM: parsed.upperM,
      projectToWorldY: (z) => coords.toScene({ x: 0, y: 0, z }).y,
    });
    if (!worldRange.ok) {
      lastError = worldRange.error;
      emit();
      return { ok: false, error: lastError };
    }

    const gen = ++generation;
    const wasActive = isActive();
    const prevApplied = applied ? { ...applied } : null;

    phase = 'applying';
    lastError = '';
    lastWarning = '';
    emit();

    try {
      // Snapshot prior 3D state ONCE on first valid Apply
      if (!wasActive) {
        captureSnapshotOnce();
        // Temporarily suppress ordinary floating labels without writing user preferences
        ctx.tagLabelManager?.setVisible?.(false);
        // Visibly suspend Click-to-Tag ON without mutating saved toolbar preference
        api.taggingAuxBar?.setPlanViewSuspended?.(true);
      }

      // Apply reversible horizontal clipping slab
      ctx.engine?.section?.beginScopedHorizontalRange?.(worldRange.worldMinY, worldRange.worldMaxY);

      const geom = await computeInRangeGeometryAndBounds(worldRange.worldMinY, worldRange.worldMaxY, gen);
      if (gen !== generation || !geom) {
        return { ok: false, stale: true };
      }

      applied = {
        elevationM: parsed.elevationM,
        belowM: parsed.belowM,
        aboveM: parsed.aboveM,
        lowerM: parsed.lowerM,
        upperM: parsed.upperM,
        datum: 'project',
        worldMinY: worldRange.worldMinY,
        worldMaxY: worldRange.worldMaxY,
        hasVisibleGeometry: geom.hasVisibleGeometry,
        candidateCount: geom.trayCandidateCount,
        fitBox: geom.fitBox,
      };

      applyOrthographicTopCamera({
        preserveFraming: wasActive,
        fitBox: wasActive ? null : geom.fitBox,
      });

      phase = 'active';
      const labelCount = await refreshPlanLabels(gen, geom.candidateBoxesByKey);
      if (gen !== generation) return { ok: false, stale: true };

      if (!geom.hasVisibleGeometry) {
        lastWarning = 'No visible geometry in this range. Adjust elevation or check visibility.';
      } else if (draft.tagMode !== 'off' && labelCount === 0 && geom.trayCandidateCount > 0) {
        lastWarning = 'Geometry found in range, but no matching tags for the selected tag mode.';
      } else {
        lastWarning = '';
      }

      emit();
      return { ok: true, state: getState() };
    } catch (err) {
      console.error('[TrayPlanView] Apply failed:', err);
      lastError = `Plan View failed: ${err?.message || err}`;
      if (wasActive && prevApplied) {
        applied = prevApplied;
        phase = 'active';
        try {
          ctx.engine?.section?.updateScopedHorizontalRange?.(prevApplied.worldMinY, prevApplied.worldMaxY);
        } catch {
          /* noop */
        }
      } else {
        await exit({ silent: true });
      }
      emit();
      return { ok: false, error: lastError };
    }
  }

  async function setTagMode(mode) {
    const valid = ['unique', 'system', 'both', 'off'].includes(mode) ? mode : 'unique';
    draft = { ...draft, tagMode: valid };
    if (isActive()) {
      const gen = ++generation;
      const count = await refreshPlanLabels(gen);
      if (gen === generation) {
        if (!applied?.hasVisibleGeometry) {
          lastWarning = 'No visible geometry in this range. Adjust elevation or check visibility.';
        } else if (valid !== 'off' && count === 0 && applied.candidateCount > 0) {
          lastWarning = 'Geometry found in range, but no matching tags for the selected tag mode.';
        } else {
          lastWarning = '';
        }
        emit();
      }
    } else {
      emit();
    }
    return getState();
  }

  function fit() {
    if (!isActive() || !applied?.hasVisibleGeometry || !applied?.fitBox) return false;
    try {
      applyOrthographicTopCamera({ preserveFraming: false, fitBox: applied.fitBox });
      return true;
    } catch {
      return false;
    }
  }

  async function exit({ silent = false, modelUnloaded = false } = {}) {
    if (phase === 'idle' && !snapshot) return getState();
    generation += 1;
    phase = 'restoring';

    clearPlanMarkers();

    // Restore reversible section clipping
    try {
      ctx.engine?.section?.endScopedHorizontalRange?.();
    } catch {
      /* noop */
    }

    // Restore camera, controls, labels, and tagging toolbar from snapshot
    const snap = snapshot;
    snapshot = null;
    applied = null;
    lastError = '';
    lastWarning = '';

    if (snap) {
      const camObj = ctx.world?.camera;
      const controls = camObj?.controls;
      try {
        if (camObj?.projection && snap.projection && camObj.projection.current !== snap.projection) {
          camObj.projection.set(snap.projection);
        }
        if (controls && snap.controls) {
          controls.minPolarAngle = snap.controls.minPolarAngle ?? 0;
          controls.maxPolarAngle = snap.controls.maxPolarAngle ?? Math.PI;
          controls.minAzimuthAngle = snap.controls.minAzimuthAngle ?? -Infinity;
          controls.maxAzimuthAngle = snap.controls.maxAzimuthAngle ?? Infinity;
          if (snap.controls.mouseButtons && controls.mouseButtons) {
            Object.assign(controls.mouseButtons, snap.controls.mouseButtons);
          }
          controls.enabled = snap.controls.enabled !== false;
        }
        if (!modelUnloaded && controls?.setLookAt) {
          const [px, py, pz] = snap.position;
          const [tx, ty, tz] = snap.target;
          await controls.setLookAt(px, py, pz, tx, ty, tz, false);
          if (camObj?.three && Number.isFinite(snap.zoom)) {
            camObj.three.zoom = snap.zoom;
            camObj.three.updateProjectionMatrix?.();
          }
        } else if (modelUnloaded && typeof api.fitModelsToView === 'function') {
          api.fitModelsToView();
        }
      } catch (err) {
        console.warn('[TrayPlanView] Camera restore warning:', err);
      }

      try {
        ctx.engine?.cameraNav?.setCursorOrbitPivotEnabled?.(snap.cursorOrbitPivot);
        if (snap.autoOrbitActive) ctx.engine?.autoOrbit?.start?.();
      } catch {
        /* noop */
      }

      // Restore Click-to-Tag toolbar state
      try {
        api.taggingAuxBar?.setPlanViewSuspended?.(false);
      } catch {
        /* noop */
      }

      // Restore ordinary floating labels using current tag data without touching preferences
      try {
        if (snap.normalLabelsVisible && ctx.tagLabelManager) {
          await ctx.tagLabelManager.setVisible(true, ctx.loadedModels);
          await api.refreshFloatingLabels?.();
        }
      } catch {
        /* noop */
      }
    }

    phase = 'idle';
    if (!silent) emit();
    return getState();
  }

  function onModelChanged() {
    if (isActive()) {
      void exit({ modelUnloaded: true });
    }
  }

  function onTagDataChanged() {
    if (isActive()) {
      const gen = ++generation;
      void refreshPlanLabels(gen).then(() => {
        if (gen === generation) emit();
      });
    }
  }

  function onVisibilityChanged() {
    if (isActive() && applied) {
      const gen = ++generation;
      void computeInRangeGeometryAndBounds(applied.worldMinY, applied.worldMaxY, gen).then(async (geom) => {
        if (gen !== generation || !geom || !applied) return;
        applied = {
          ...applied,
          hasVisibleGeometry: geom.hasVisibleGeometry,
          candidateCount: geom.trayCandidateCount,
          fitBox: geom.fitBox,
        };
        await refreshPlanLabels(gen, geom.candidateBoxesByKey);
        if (gen === generation) emit();
      });
    }
  }

  // Subscribe to visibility changes so hidden/isolated elements never leak plan labels
  if (typeof ctx.engine?.visibility?.onStateChange === 'function') {
    cleanupHandles.push(ctx.engine.visibility.onStateChange(onVisibilityChanged));
  }

  function dispose() {
    for (const unsub of cleanupHandles.splice(0)) {
      try {
        unsub();
      } catch {
        /* noop */
      }
    }
    void exit({ silent: true });
    listeners.clear();
  }

  return {
    enter,
    updateDraft,
    apply,
    setTagMode,
    fit,
    exit,
    dispose,
    getState,
    isActive,
    isPanelRelevant,
    onModelChanged,
    onTagDataChanged,
    onStateChange(cb) {
      listeners.add(cb);
      try {
        cb(getState());
      } catch {
        /* noop */
      }
      return () => listeners.delete(cb);
    },
  };
}
