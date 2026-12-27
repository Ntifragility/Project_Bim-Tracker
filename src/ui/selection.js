// Selection handling for the tray viewer.
//
// Owns the highlighter select/clear event wiring, multi-selection header
// navigation, orbit-pivot/zoom helpers, and the tray-member highlight/isolate
// actions. Extracted verbatim from `src/main.js` (behaviour unchanged per
// R1); cross-panel refreshes go through the shared `api` object populated
// by the other feature modules at bootstrap.

import * as THREE from 'three';
import * as OBC from '@thatopen/components';
import { readElementIdentity, getAssignmentKey } from './helpers.js';

/**
 * @param {object} ctx app context (`src/ui/context.js`)
 * @param {object} dom DOM handles (`src/ui/dom.js`)
 * @param {object} api shared runtime API (populated by feature modules)
 */
export function initSelection(ctx, dom, api) {
  function cloneModelIdMap(modelIdMap = {}) {
    const clone = {};
    for (const [modelId, ids] of Object.entries(modelIdMap || {})) {
      const values = ids instanceof Set ? Array.from(ids) : Array.isArray(ids) ? ids : [];
      if (values.length) clone[modelId] = new Set(values.map(Number));
    }
    return clone;
  }

  function countModelIdMapItems(modelIdMap = {}) {
    return Object.values(modelIdMap).reduce((sum, ids) => {
      if (ids instanceof Set) return sum + ids.size;
      if (Array.isArray(ids)) return sum + ids.length;
      return sum;
    }, 0);
  }

  function areModelIdMapsEqual(a = {}, b = {}) {
    const aKeys = Object.keys(a).filter((key) => countModelIdMapItems({ [key]: a[key] }) > 0).sort();
    const bKeys = Object.keys(b).filter((key) => countModelIdMapItems({ [key]: b[key] }) > 0).sort();
    if (aKeys.length !== bKeys.length) return false;
    for (let i = 0; i < aKeys.length; i++) {
      const key = aKeys[i];
      if (key !== bKeys[i]) return false;
      const aValues = a[key] instanceof Set ? Array.from(a[key]) : Array.isArray(a[key]) ? a[key] : [];
      const bValues = b[key] instanceof Set ? Array.from(b[key]) : Array.isArray(b[key]) ? b[key] : [];
      if (aValues.length !== bValues.length) return false;
      const bSet = new Set(bValues.map(Number));
      if (aValues.some((id) => !bSet.has(Number(id)))) return false;
    }
    return true;
  }

  function getSelectedModelIdMap() {
    return cloneModelIdMap(ctx.currentSelectionMap);
  }

  function invalidateSelection() {
    ctx.selectionRevision = (ctx.selectionRevision || 0) + 1;
    ctx.pendingOrbitTarget = null;
    ctx.selectedIfcElement = null;
    ctx.multiSelectionElements = [];
    ctx.multiSelectionIndex = -1;
    ctx._lastRevitPaletteArgs = null;
    ctx.traySelection.clear();
    if (dom.multiSelectHeader) dom.multiSelectHeader.style.display = 'none';
    ctx.currentSelectionMap = {};
    return ctx.selectionRevision;
  }

  function addModelIdMapItems(target, source) {
    for (const [modelId, ids] of Object.entries(source || {})) {
      const values = ids instanceof Set ? Array.from(ids) : Array.isArray(ids) ? ids : [];
      if (!values.length) continue;
      if (!target[modelId]) target[modelId] = new Set();
      for (const id of values) target[modelId].add(Number(id));
    }
  }

  function removeModelIdMapItems(target, source) {
    for (const [modelId, ids] of Object.entries(source || {})) {
      if (!target[modelId]) continue;
      const values = ids instanceof Set ? Array.from(ids) : Array.isArray(ids) ? ids : [];
      for (const id of values) target[modelId].delete(Number(id));
      if (target[modelId].size === 0) delete target[modelId];
    }
  }

  function findLoadedModelEntry(modelId) {
    const direct = ctx.loadedModels.find((entry) =>
      entry.model?.modelId === modelId ||
      entry.model?.uuid === modelId ||
      entry.uuid === modelId
    );
    if (direct) return direct;
    // Fallback for chunked .fragbundle models loaded via FragmentsManager
    const fragModel =
      ctx.fragments?.list?.get?.(modelId) ||
      ctx.engine?.fragments?.list?.get?.(modelId) ||
      ctx.engine?.fragments?.core?.models?.list?.get?.(modelId);
    if (fragModel) {
      return {
        uuid: modelId,
        name: fragModel.name || modelId,
        model: fragModel,
        visible: true,
        existingProjectTags: new Map(),
      };
    }
    return null;
  }

  async function getElementsFromModelIdMap(modelIdMap) {
    const elements = [];
    for (const [modelId, ids] of Object.entries(modelIdMap || {})) {
      const modelEntry = findLoadedModelEntry(modelId);
      if (!modelEntry) continue;
      const values = ids instanceof Set ? Array.from(ids) : Array.isArray(ids) ? ids : [];
      for (const localId of values) {
        elements.push(await readElementIdentity(modelEntry.model, Number(localId), modelEntry.name));
      }
    }
    return elements;
  }

  async function getCurrentSelectionElements() {
    if (!selectionConfirmed()) return [];
    const revision = ctx.selectionRevision;
    const selection = getSelectedModelIdMap();
    const rows = await getElementsFromModelIdMap(selection);
    if (!selectionConfirmed() || revision !== ctx.selectionRevision || !areModelIdMapsEqual(selection, getSelectedModelIdMap()) ||
        rows.length !== countModelIdMapItems(selection)) return [];
    return rows;
  }

  // Make an IFC element the pivot for the next left-mouse orbit gesture.
  // The pending center is stored, NOT applied: calling setOrbitPoint here
  // would recompute target + focal offset in the same frame (camera-controls
  // 3.1.2: moveTo(center) + setFocalOffset), which re-aims the camera and is
  // perceived as a jump on plain click. The pending pivot is applied on the
  // next rotate-type controlstart instead, so plain clicks move nothing and
  // the first orbit drag rotates around the selected element.
  function isRotateStart(controls) {
    if (!controls) return true;
    const ACTION = controls.constructor?.ACTION;
    if (!ACTION) return true; // Unknown controls flavor: apply pending pivot for safety.
    const current = controls.currentAction ?? controls._state;
    if (typeof current !== 'number') return true;
    return (
      (current & ACTION.ROTATE) === ACTION.ROTATE ||
      (current & ACTION.TOUCH_ROTATE) === ACTION.TOUCH_ROTATE ||
      (current & ACTION.TOUCH_DOLLY_ROTATE) === ACTION.TOUCH_DOLLY_ROTATE ||
      (current & ACTION.TOUCH_ZOOM_ROTATE) === ACTION.TOUCH_ZOOM_ROTATE
    );
  }

  function applyPendingOrbitTarget() {
    const pending = ctx.pendingOrbitTarget;
    if (!pending) return;
    ctx.pendingOrbitTarget = null;
    try {
      ctx.world.camera.controls.setOrbitPoint(pending.x, pending.y, pending.z);
    } catch (error) {
      console.warn('[Camera Orbit] Could not apply the pending pivot:', error);
    }
  }

  function ensurePendingOrbitListener() {
    if (ctx.orbitPivotListenerBound) return;
    try {
      ctx.world.camera.controls?.addEventListener?.('controlstart', () => {
        if (!ctx.pendingOrbitTarget) return;
        if (!isRotateStart(ctx.world.camera.controls)) return;
        applyPendingOrbitTarget();
      });
      ctx.orbitPivotListenerBound = true;
    } catch {
      // Headless/smoke contexts may lack controls; clicks stay no-ops there.
    }
  }

  async function setOrbitTargetToElement(model, expressId) {
    if (!model) return;
    const revision = ctx.selectionRevision;
    ensurePendingOrbitListener();
    const bboxer = ctx.components.get(OBC.BoundingBoxer);
    try {
      bboxer.list.clear();
      const modelId = model.modelId || model.uuid;
      await bboxer.addFromModelIdMap({ [modelId]: new Set([Number(expressId)]) });
      if (revision !== ctx.selectionRevision) return;
      const box = bboxer.get();
      if (box && !box.isEmpty()) {
        const center = new THREE.Vector3();
        box.getCenter(center);
        // Deferred pivot (Option A): store for the next orbit-start.
        // Zero camera mutation here — plain click selection must not move.
        ctx.pendingOrbitTarget = { x: center.x, y: center.y, z: center.z };
      }
    } catch (error) {
      console.warn('[Camera Orbit] Could not store the selected element as pivot:', error);
    } finally {
      if (revision === ctx.selectionRevision) bboxer.list.clear();
    }
  }

  // Helper: Zoom to a specific Express ID inside a specific model
  async function zoomToElementInModel(model, expressId) {
    if (!model) return;
    try {
      const modelId = model.modelId || model.uuid;
      const targetMap = { [modelId]: new Set([Number(expressId)]) };
      if (typeof ctx.engine?.focusOnSelection === 'function') {
        const focused = await ctx.engine.focusOnSelection(targetMap);
        if (focused) return;
      }
      const bboxer = ctx.components.get(OBC.BoundingBoxer);
      bboxer.list.clear();
      await bboxer.addFromModelIdMap(targetMap);
      const box = bboxer.get();
      if (box && !box.isEmpty()) {
        const sphere = new THREE.Sphere();
        box.getBoundingSphere(sphere);
        if (sphere.radius < 0.5) sphere.radius = 1.0;
        ctx.world.camera.controls.fitToSphere(sphere, true);
      }
      bboxer.list.clear();
    } catch (e) {
      console.warn('zoomToElementInModel failed:', e);
    }
  }

  // Helper: Zoom to a specific Express ID inside activeModel
  async function zoomToElement(expressId) {
    await zoomToElementInModel(ctx.activeModel, expressId);
  }

  async function highlightTrayMembers(members, message) {
    if (!members.length) return false;
    const firstMember = members[0];
    const firstModelEntry = ctx.loadedModels.find((entry) =>
      entry.model?.modelId === firstMember.modelId || entry.model?.uuid === firstMember.modelId
    );
    if (!firstModelEntry) return false;

    const fragmentMap = {};
    for (const member of members) {
      const modelEntry = ctx.loadedModels.find((entry) =>
        entry.model?.modelId === member.modelId || entry.model?.uuid === member.modelId
      );
      if (!modelEntry) continue;
      if (!modelEntry.visible) {
        modelEntry.visible = true;
        const modelObject = modelEntry.model.object || modelEntry.model;
        if (modelObject) modelObject.visible = true;
      }
      if (!fragmentMap[member.modelId]) fragmentMap[member.modelId] = new Set();
      fragmentMap[member.modelId].add(Number(member.localId));
    }
    api.refreshLoadedModelsList();

    const ok = await applySelectionMap(fragmentMap, { source: 'system', zoom: true });
    if (ok) api.updateTagAssignmentUi(message);
    return ok;
  }

  async function isolateTrayMembers(members, message) {
    if (!members.length) return false;
    const fragmentMap = {};
    for (const member of members) {
      if (!fragmentMap[member.modelId]) fragmentMap[member.modelId] = new Set();
      fragmentMap[member.modelId].add(Number(member.localId));
    }

    try {
      api.ensureModelObjectsVisible(fragmentMap);
      if (ctx.engine?.isolation?.hardIsolate) {
        await ctx.engine.isolation.hardIsolate(fragmentMap);
      } else {
        await ctx.hider.isolate(fragmentMap);
      }
      ctx.isolationActive = true;
      ctx.lastIsolatedSelectionMap = cloneModelIdMap(fragmentMap);
      api.updateTagAssignmentUi(message || `Isolated ${members.length} tray-system component${members.length === 1 ? '' : 's'}.`, 'success');
      return true;
    } catch (error) {
      console.warn('[Tray Systems] Member isolation failed:', error);
      api.updateTagAssignmentUi('Warning: the tray-system elements could not be isolated.', 'warning');
      return false;
    }
  }

  async function selectElementFromUi(modelId, localId, { source = 'ui', additive = false, zoom = false } = {}) {
    const modelEntry = findLoadedModelEntry(modelId);
    if (!modelEntry?.model) return false;
    const expressId = Number(localId);
    if (!Number.isInteger(expressId)) return false;

    modelId = modelEntry.model.modelId || modelEntry.model.uuid || modelId;
    const ok = await enqueueSelection(() => ({ [modelId]: new Set([expressId]) }), { source, additive });
    if (ok && zoom) await zoomToElementInModel(modelEntry.model, expressId);
    return ok;
  }

  // Highlighter.highlightByID clears asynchronously before merging into a live
  // map. Never overlap writers or publish the intermediate clear/merge events.
  let tail = Promise.resolve();
  let latest = 0;
  let replacement = 0;
  let desired = {};
  let writing = false;
  function selectionConfirmed() {
    return !ctx.selectionPending && areModelIdMapsEqual(ctx.currentSelectionMap,
      ctx.highlighter.selection?.select ?? ctx.currentSelectionMap);
  }

  function enqueueSelection(resolveMap, {source = 'ui', zoom = false, additive = false, toggle = false} = {}) {
    const id = ++latest;
    if (!additive) replacement = id;
    // Retain the requested map for queued Ctrl additions, even when a skipped
    // replacement never needed to paint an intermediate highlight.
    if (!ctx.selectionPending) desired = getSelectedModelIdMap();
    ctx.selectionPending = true;
    ctx.selectionRevision = (ctx.selectionRevision || 0) + 1;
    ctx.pendingOrbitTarget = null;
    const run = async () => {
      if (id < replacement) return false;
      try {
        const incoming = await resolveMap();
        if (id < replacement) return false;
        const next = additive ? cloneModelIdMap(desired) : {};
        for (const [key, ids] of Object.entries(incoming)) {
          const entry = findLoadedModelEntry(key);
          if (!entry?.visible) throw new Error('Model unavailable for selection');
          const modelId = entry.model.modelId || entry.model.uuid || key;
          const set = next[modelId] ??= new Set();
          for (const localId of ids) {
            if (!Number.isInteger(localId)) throw new Error('Invalid local ID');
            if (additive && set.has(localId)) set.delete(localId);
            else set.add(localId);
          }
          if (!set.size) delete next[modelId];
        }
        desired = toggle && !additive && areModelIdMapsEqual(next, desired) ? {} : next;
        if (id !== latest) return false;
        writing = true;
        if (countModelIdMapItems(desired)) {
          await ctx.highlighter.highlightByID('select', cloneModelIdMap(desired), true, zoom);
        } else await ctx.highlighter.clear('select');
        if (id !== latest) return false;
        const actual = ctx.highlighter.selection?.select;
        if (!actual || !areModelIdMapsEqual(desired, actual) ||
            Object.keys(desired).some(key => !findLoadedModelEntry(key)?.visible)) {
          throw new Error('Highlight did not match requested selection');
        }
        ctx.selectionPending = false;
        if (countModelIdMapItems(desired)) void publishSelection(desired, source);
        else publishClear();
        return true;
      } catch (err) {
        if (id === latest) {
          writing = true;
          try { await ctx.highlighter.clear('select'); } catch { /* edits remain guarded */ }
          if (id === latest) {
            ctx.selectionPending = false;
            publishClear();
            api.updateTagAssignmentUi('Selection failed. Select again.', 'warning');
          }
        }
        console.warn('[Selection] Request failed:', err);
        return false;
      } finally {
        writing = false;
      }
    };
    const result = tail.then(run);
    tail = result.catch(() => false);
    return result;
  }

  function applySelectionMap(modelIdMap = {}, options = {}) {
    const snapshot = cloneModelIdMap(modelIdMap);
    return enqueueSelection(() => snapshot, options);
  }

  api.selectionConfirmed = selectionConfirmed;
  api.pickViewport = (pick, additive) => enqueueSelection(async () => {
    const hit = await pick();
    if (hit?.localId == null || !hit.fragments?.modelId) return {};
    return { [hit.fragments.modelId]: new Set([Number(hit.localId)]) };
  }, {source:'viewport', additive, toggle:true});

  async function publishSelection(fragmentMap, selectionSource) {
    try {
      const revision = invalidateSelection();
      const current = () => revision === ctx.selectionRevision;
      const visibleSelectionMap = {};
      for (const [key, ids] of Object.entries(fragmentMap || {})) {
        const entry = findLoadedModelEntry(key);
        if (!entry?.visible) continue;
        const modelId = entry.model?.modelId || entry.model?.uuid || key;
        const target = visibleSelectionMap[modelId] ??= new Set();
        for (const id of ids || []) if (Number.isInteger(Number(id))) target.add(Number(id));
      }
      ctx.currentSelectionMap = cloneModelIdMap(visibleSelectionMap);
      if (ctx.batchPreviewAssignments.length) api.clearBatchPreview('Selection changed. Preview the current selection again.');
      api.reconcileSelectionOrder(ctx.currentSelectionMap);
      const viewportSelection = Object.entries(visibleSelectionMap).flatMap(([modelId, ids]) =>
        Array.from(ids, localId => ({ modelId, localId })));
      const selectedModelId = viewportSelection[0]?.modelId;
      const selectedExpressId = viewportSelection[0]?.localId ?? null;

      if (viewportSelection.length > 0) {
        const identities = [];
        for (const selected of viewportSelection) {
          const modelEntry = findLoadedModelEntry(selected.modelId);
          if (!modelEntry || !modelEntry.model) continue;
          try {
            const identity = await readElementIdentity(modelEntry.model, selected.localId, modelEntry.name);
            if (!current() || findLoadedModelEntry(selected.modelId)?.model !== modelEntry.model) return;
            identities.push(identity);
          } catch (err) {
            console.warn('[onHighlight] Identity read failed for', selected.localId, err);
          }
        }
        if (!current()) return;
        if (identities.length !== viewportSelection.length) {
          api.clearElementProperties();
          api.updateTagAssignmentUi('Could not read selection. Select again to retry.', 'warning');
          return;
        }
        ctx.multiSelectionElements = identities;
        if (viewportSelection.length > 1) {
          ctx.traySelection.clear();
          identities.forEach((identity) => ctx.traySelection.set(getAssignmentKey(identity.modelId, identity.localId), identity));
        }
      } else {
        api.clearElementProperties();
        ctx.routingController.setSelectedElement(null, null);
        api.tagFinder?.refresh?.();
      }

      if (selectedExpressId !== null) {
        const expressIdNum = Number(selectedExpressId);

        // Sync viewport selection back to active model state and Loaded Models sidebar list
        const foundModelEntry = findLoadedModelEntry(selectedModelId);

        if (foundModelEntry && !foundModelEntry.visible) {
          console.debug(`[Selection] Discarded pick on hidden model "${foundModelEntry.name}" (element #${expressIdNum}).`);
          return;
        }

        if (foundModelEntry) {
          ctx.activeModel = foundModelEntry.model;
          ctx.routingController.setSelectedElement(foundModelEntry.model, expressIdNum);

          // Set selectedIfcElement immediately and fire fast Click-to-Tag (<15 ms)
          // before heavy async orbit bounding-box and IFC Pset tree queries.
          ctx.selectedIfcElement = ctx.multiSelectionElements[0];
          api.onElementSelectedForTagging?.(ctx.selectedIfcElement, ctx.multiSelectionElements, {
            source: selectionSource,
          });

          try {
            await setOrbitTargetToElement(foundModelEntry.model, expressIdNum);
          } catch (err) {
            console.warn('[onHighlight] setOrbitTargetToElement failed:', err);
          }

          if (!current() || findLoadedModelEntry(selectedModelId)?.model !== foundModelEntry.model) return;
          // Display properties asynchronously without blocking Click-to-Tag
          if (ctx.multiSelectionElements.length > 1) {
            ctx.multiSelectionIndex = -1; // Combined View
            await api.displayCombinedProperties(ctx.multiSelectionElements);
          } else {
            ctx.multiSelectionIndex = -1;
            if (dom.multiSelectHeader) dom.multiSelectHeader.style.display = 'none';
            await api.displayElementProperties(foundModelEntry.model, expressIdNum, foundModelEntry.name);
          }

          if (!current()) return;
          api.updateTagAssignmentUi();
          api.taggingAuxBar?.syncUi?.();
          api.tagFinder?.refresh?.();
          api.navisworks?.syncSelection?.(
            viewportSelection.map((s) => `${s.modelId}:${s.localId}`),
            { reveal: selectionSource === 'viewport' },
          );
          api.refreshLoadedModelsList();
        }
      }
    } catch (handlerErr) {
      console.error('[onHighlight] Selection handler failed:', handlerErr);
    }
  }

  function publishClear() {
    invalidateSelection();
    ctx.activeModel = null;
    ctx.selectionOrderKeys = [];
    api.reconcileSelectionOrder({});
    api.clearBatchPreview('Select one or more IFC elements to begin.');
    ctx.routingController.setSelectedElement(null, null);
    api.updateTagAssignmentUi();
    api.taggingAuxBar?.syncUi?.();
    api.tagFinder?.refresh?.();
    api.navisworks?.syncSelection?.([]);
    ctx.autoRotateActive = false;
    if (dom.orbitIndicator) {
      dom.orbitIndicator.style.display = 'none';
    }

    // Reset element properties panel
    api.clearElementProperties();

    api.refreshLoadedModelsList();
  }

  function wireSelectionEvents() {
    ctx.highlighter.events.select.onHighlight.add(map => {
      if (!writing && !ctx.selectionPending) return publishSelection(map, ctx.highlighter.isProgrammaticSelect ? 'bridge' : 'viewport');
    });
    ctx.highlighter.events.select.onClear.add(() => {
      if (!writing && !ctx.selectionPending) publishClear();
    });
    async function showPage(index) {
      const rows = ctx.multiSelectionElements;
      if (!selectionConfirmed() || rows.length < 2 || index < -1 || index >= rows.length) return;
      const target = rows[Math.max(0,index)];
      const entry = findLoadedModelEntry(target.modelId);
      if (!entry?.visible) return;
      ctx.selectionRevision++;
      ctx.multiSelectionIndex = index;
      ctx.selectedIfcElement = target;
      ctx.activeModel = entry.model;
      ctx.routingController.setSelectedElement(entry.model, target.localId);
      api.renderMultiSelectHeader();
      if (index === -1) await api.displayCombinedProperties(rows);
      else await api.displayElementProperties(entry.model, target.localId, entry.name);
    }
    dom.btnMultiCombined?.addEventListener('click', () => showPage(-1));
    dom.btnMultiNext?.addEventListener('click', () => showPage(ctx.multiSelectionIndex + 1));
    dom.btnMultiPrev?.addEventListener('click', () => showPage(ctx.multiSelectionIndex - 1));
  }

  api.invalidateSelection = invalidateSelection;
  api.cloneModelIdMap = cloneModelIdMap;
  api.countModelIdMapItems = countModelIdMapItems;
  api.areModelIdMapsEqual = areModelIdMapsEqual;
  api.getSelectedModelIdMap = getSelectedModelIdMap;
  api.addModelIdMapItems = addModelIdMapItems;
  api.removeModelIdMapItems = removeModelIdMapItems;
  api.findLoadedModelEntry = findLoadedModelEntry;
  api.getElementsFromModelIdMap = getElementsFromModelIdMap;
  api.getCurrentSelectionElements = getCurrentSelectionElements;
  api.setOrbitTargetToElement = setOrbitTargetToElement;
  api.zoomToElement = zoomToElement;
  api.zoomToElementInModel = zoomToElementInModel;
  api.highlightTrayMembers = highlightTrayMembers;
  api.isolateTrayMembers = isolateTrayMembers;
  api.selectElementFromUi = selectElementFromUi;
  api.applySelectionMap = applySelectionMap;

  return {
    cloneModelIdMap,
    countModelIdMapItems,
    areModelIdMapsEqual,
    getSelectedModelIdMap,
    addModelIdMapItems,
    removeModelIdMapItems,
    findLoadedModelEntry,
    getElementsFromModelIdMap,
    getCurrentSelectionElements,
    setOrbitTargetToElement,
    zoomToElement,
    zoomToElementInModel,
    highlightTrayMembers,
    isolateTrayMembers,
    wireSelectionEvents,
  };
}
