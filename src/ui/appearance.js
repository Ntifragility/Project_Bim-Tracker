// Appearance controls for the tray viewer.
//
// Owns selection-highlight color, appearance color maps, continuity group
// highlights, tagged-tray automatic highlighting and floating labels.
// Extracted verbatim from `src/main.js` (behaviour unchanged per R1); cross-
// panel refreshes arrive through the shared `api` object.

import { createViewerPreferences } from 'ribbon-chrome';
import * as THREE from 'three';
import { TagLabelManager } from '../tag-label-manager.js';
import { normalizeHexColor } from './helpers.js';

/**
 * @param {object} ctx app context (`src/ui/context.js`)
 * @param {object} dom DOM handles (`src/ui/dom.js`)
 * @param {object} api shared runtime API (populated by feature modules)
 */
export function initAppearance(ctx, dom, api) {
  function setSelectionHighlightStyle(color) {
    ctx.selectionHighlightColor = ctx.engine.setSelectionColor(normalizeHexColor(color) || '#6366f1');
    if (dom.selectionHighlightColorInput) dom.selectionHighlightColorInput.value = ctx.selectionHighlightColor;
    if (dom.selectionHighlightHex) dom.selectionHighlightHex.value = ctx.selectionHighlightColor.toUpperCase();
    api.syncUserPreferencesToDb?.();
  }

  async function applySelectionHighlightSetting(color) {
    setSelectionHighlightStyle(color);
    const selection = api.getSelectedModelIdMap();
    if (api.countModelIdMapItems(selection) === 0) return;

    try {
      await ctx.highlighter.updateColors();
    } catch (error) {
      console.warn('[Selection Highlight] Could not refresh selected element color:', error);
      api.updateTagAssignmentUi('Warning: selected element highlight color could not be refreshed.', 'warning');
    }
  }

  async function reapplyAppearanceColors() {
    await ctx.engine.paintGroups(ctx.appearanceColorMaps);
  }

  async function applyAppearanceColorToCurrentSelection() {
    const selection = api.getSelectedModelIdMap();
    if (api.countModelIdMapItems(selection) === 0) return;
    try {
      for (const [, modelIdMap] of ctx.appearanceColorMaps) {
        api.removeModelIdMapItems(modelIdMap, selection);
      }
      if (!ctx.appearanceColorMaps.has(ctx.selectedAppearanceColor)) {
        ctx.appearanceColorMaps.set(ctx.selectedAppearanceColor, {});
      }
      api.addModelIdMapItems(ctx.appearanceColorMaps.get(ctx.selectedAppearanceColor), selection);
      await reapplyAppearanceColors();
      if (!api.areModelIdMapsEqual(selection, api.getSelectedModelIdMap())) return;
      const transparency = Math.min(100, Math.max(0, Number(dom.ifcEditTransparency?.value) || 0)) / 100;
      if (dom.ifcEditColor) dom.ifcEditColor.value = ctx.selectedAppearanceColor;
      api.stageColorForSelection(ctx.selectedAppearanceColor, transparency);
    } catch (error) {
      console.warn('[Appearance Color] Could not color selected elements:', error);
      api.updateTagAssignmentUi('Warning: selected elements could not be colored.', 'warning');
    }
  }

  async function clearContinuityGroupHighlights() {
    for (const styleName of ctx.continuityHighlightStyleNames) {
      await ctx.highlighter.clear(styleName);
    }
    ctx.continuityHighlightStyleNames.clear();
  }

  async function applyContinuityGroupHighlights(groups = []) {
    await clearContinuityGroupHighlights();
    try {
      for (let index = 0; index < groups.length; index += 1) {
        const group = groups[index];
        const color = ctx.continuityGroupColors[index % ctx.continuityGroupColors.length];
        const styleName = `continuity-group-${index + 1}`;
        const fragmentMap = {};
        for (const member of group.members || []) {
          if (!fragmentMap[member.modelId]) fragmentMap[member.modelId] = new Set();
          fragmentMap[member.modelId].add(Number(member.localId));
        }
        if (api.countModelIdMapItems(fragmentMap) === 0) continue;
        ctx.highlighter.styles.set(styleName, {
          color: new THREE.Color(color),
          opacity: 0.85,
          transparent: true,
        });
        ctx.continuityHighlightStyleNames.add(styleName);
        await ctx.highlighter.highlightByID(styleName, fragmentMap, false, false);
      }
    } catch (error) {
      console.warn('[Tray Systems] Continuity group highlight failed:', error);
      api.updateTagAssignmentUi('Warning: continuity groups could not be colored in the viewer.', 'warning');
    }
  }

  // ──────────────────────────────────────────────
  //  TAGGED TRAY SYSTEM AUTOMATIC HIGHLIGHTING
  // ──────────────────────────────────────────────

  let rendering;
  let requested = false;
  function refreshTaggedTrayHighlights() {
    requested = true;
    if (!rendering) {
      rendering = Promise.resolve().then(async () => {
        try {
          while (requested) {
            requested = false;
            try { await renderTaggedTrays(); }
            catch (error) { console.warn('[Tagged Tray Highlight] Refresh failed:', error); }
          }
        } finally {
          rendering = null;
        }
      });
    }
    return rendering;
  }

  async function renderTaggedTrays() {
    const taggedElements = typeof api.getEffectiveTaggedElements === 'function' ? api.getEffectiveTaggedElements() : [];
    const count = taggedElements.length;

    if (dom.taggedHighlightCountBadge) {
      dom.taggedHighlightCountBadge.textContent = `${count} tagged`;
    }
    if (dom.toggleHighlightTagged) {
      dom.toggleHighlightTagged.checked = ctx.isTaggedHighlightActive;
    }
    if (dom.toggleHighlightTaggedSidebar) {
      dom.toggleHighlightTaggedSidebar.checked = ctx.isTaggedHighlightActive;
    }
    if (dom.taggedHighlightColorInput) {
      dom.taggedHighlightColorInput.value = ctx.taggedHighlightColor;
    }
    if (dom.taggedHighlightHexInput) {
      dom.taggedHighlightHexInput.value = ctx.taggedHighlightColor.toUpperCase();
    }

    try { await refreshFloatingLabels(); }
    catch (error) { console.warn('[Tagged Tray Highlight] Labels failed:', error); }

    if (!ctx.isTaggedHighlightActive) {
      try {
        await ctx.highlighter.clear(ctx.taggedTrayHighlightStyle);
      } catch (err) {
        console.warn('[Tagged Tray Highlight] Clear failed:', err);
      }
      return;
    }

    const fragmentMap = {};
    for (const elem of taggedElements) {
      if (!elem.modelId) continue;
      if (!fragmentMap[elem.modelId]) fragmentMap[elem.modelId] = new Set();
      fragmentMap[elem.modelId].add(Number(elem.localId));
    }

    try {
      await ctx.highlighter.clear(ctx.taggedTrayHighlightStyle);
      if (api.countModelIdMapItems(fragmentMap) > 0) {
        ctx.highlighter.styles.set(ctx.taggedTrayHighlightStyle, {
          color: new THREE.Color(ctx.taggedHighlightColor),
          opacity: 0.85,
          transparent: true,
        });
        await ctx.highlighter.highlightByID(ctx.taggedTrayHighlightStyle, fragmentMap, false, false);
      }
    } catch (error) {
      console.warn('[Tagged Tray Highlight] Highlight failed:', error);
    }
  }

  function setTaggedHighlightActive(active) {
    ctx.isTaggedHighlightActive = Boolean(active);
    api.syncUserPreferencesToDb?.();
    if (dom.toggleHighlightTagged) dom.toggleHighlightTagged.checked = ctx.isTaggedHighlightActive;
    if (dom.toggleHighlightTaggedSidebar) dom.toggleHighlightTaggedSidebar.checked = ctx.isTaggedHighlightActive;
    refreshTaggedTrayHighlights();
  }

  async function refreshFloatingLabels() {
    if (api.planView?.isActive?.()) {
      api.planView.onTagDataChanged?.();
      return;
    }
    if (!ctx.tagLabelManager) return;
    await ctx.tagLabelManager.refreshLabels(api.getEffectiveTaggedElements(), ctx.loadedModels);
  }

  const preferences = createViewerPreferences({
    app: 'cable-tray',
    getUserId: () => api.supabaseSync?.getSession?.()?.user?.id,
  });

  function restoreFloatingLabels() {
    return setFloatingLabelsActive(preferences.get('appearance', 'floatingLabels', false), { restore: true });
  }

  async function setFloatingLabelsActive(active, { restore = false } = {}) {
    ctx.isFloatingLabelsActive = Boolean(active);
    if (!restore) {
      preferences.set('appearance', 'floatingLabels', ctx.isFloatingLabelsActive);
      api.syncUserPreferencesToDb?.();
    }
    if (dom.toggleFloatingLabels) dom.toggleFloatingLabels.checked = ctx.isFloatingLabelsActive;
    if (dom.toggleFloatingLabelsSidebar) dom.toggleFloatingLabelsSidebar.checked = ctx.isFloatingLabelsActive;
    if (!ctx.tagLabelManager) return;

    await ctx.tagLabelManager.setVisible(ctx.isFloatingLabelsActive, ctx.loadedModels);
    if (ctx.isFloatingLabelsActive) await refreshFloatingLabels();
    api.taggingAuxBar?.syncUi?.();
  }

  function setTaggedHighlightColorValue(color) {
    const normalized = normalizeHexColor(color);
    if (!normalized) return;
    ctx.taggedHighlightColor = normalized;
    api.syncUserPreferencesToDb?.();
    if (dom.taggedHighlightColorInput) dom.taggedHighlightColorInput.value = ctx.taggedHighlightColor;
    if (dom.taggedHighlightHexInput) dom.taggedHighlightHexInput.value = ctx.taggedHighlightColor.toUpperCase();
    if (ctx.isTaggedHighlightActive) {
      refreshTaggedTrayHighlights();
    }
  }

  function initTagLabelManager() {
    ctx.tagLabelManager = new TagLabelManager(ctx.components, ctx.world, {
      clusterThreshold: 45,
      yOffset: 0.25,
      getHighlightColor: () => ctx.taggedHighlightColor,
      findModelEntry: (modelId) => api.findLoadedModelEntry?.(modelId),
      isElementVisible: (modelId, localId) =>
        ctx.engine?.visibility?.isItemVisible
          ? ctx.engine.visibility.isItemVisible(modelId, localId)
          : true,
      onClick: async (modelId, localId, _elem, event) => {
        const additive = Boolean(event?.ctrlKey || event?.metaKey || event?.shiftKey);
        await api.selectElementFromUi?.(modelId, Number(localId), {
          source: 'floating-tag',
          additive,
          zoom: false,
        });
      },
      onDoubleClick: async (modelId, localId) => {
        await api.selectElementFromUi?.(modelId, Number(localId), {
          source: 'floating-tag',
          additive: false,
          zoom: true,
        });
      },
    });

    // Keep floating tags automatically in sync whenever visibility or isolation changes
    ctx.engine?.visibility?.onStateChange?.(() => {
      if (ctx.isFloatingLabelsActive) {
        void refreshFloatingLabels();
      }
    });
  }

  function wireHighlightToggles() {
    dom.toggleHighlightTagged?.addEventListener('change', (e) => {
      setTaggedHighlightActive(e.target.checked);
    });

    dom.toggleHighlightTaggedSidebar?.addEventListener('change', (e) => {
      setTaggedHighlightActive(e.target.checked);
    });

    dom.toggleFloatingLabels?.addEventListener('change', (e) => {
      void setFloatingLabelsActive(e.target.checked);
    });

    dom.toggleFloatingLabelsSidebar?.addEventListener('change', (e) => {
      void setFloatingLabelsActive(e.target.checked);
    });

    dom.taggedHighlightColorInput?.addEventListener('input', (e) => {
      setTaggedHighlightColorValue(e.target.value);
    });

    dom.taggedHighlightHexInput?.addEventListener('change', (e) => {
      setTaggedHighlightColorValue(e.target.value);
    });

    dom.selectionHighlightColorInput?.addEventListener('input', async () => {
      await applySelectionHighlightSetting(dom.selectionHighlightColorInput.value);
    });

    dom.selectionHighlightHex?.addEventListener('change', async () => {
      const normalized = normalizeHexColor(dom.selectionHighlightHex.value);
      if (!normalized) {
        dom.selectionHighlightHex.value = ctx.selectionHighlightColor.toUpperCase();
        return;
      }
      await applySelectionHighlightSetting(normalized);
    });
  }

  api.setSelectionHighlightStyle = setSelectionHighlightStyle;
  api.applySelectionHighlightSetting = applySelectionHighlightSetting;
  api.reapplyAppearanceColors = reapplyAppearanceColors;
  api.applyAppearanceColorToCurrentSelection = applyAppearanceColorToCurrentSelection;
  api.clearContinuityGroupHighlights = clearContinuityGroupHighlights;
  api.applyContinuityGroupHighlights = applyContinuityGroupHighlights;
  api.refreshTaggedTrayHighlights = refreshTaggedTrayHighlights;
  api.updateTaggedElementsHighlight = refreshTaggedTrayHighlights;
  api.setTaggedHighlightActive = setTaggedHighlightActive;
  api.restoreFloatingLabels = restoreFloatingLabels;
  api.setFloatingLabelsActive = setFloatingLabelsActive;
  api.refreshFloatingLabels = refreshFloatingLabels;
  api.updateFloatingTagLabels = refreshFloatingLabels;

  return {
    setSelectionHighlightStyle,
    applySelectionHighlightSetting,
    reapplyAppearanceColors,
    applyAppearanceColorToCurrentSelection,
    clearContinuityGroupHighlights,
    applyContinuityGroupHighlights,
    refreshTaggedTrayHighlights,
    setTaggedHighlightActive,
    restoreFloatingLabels,
    setFloatingLabelsActive,
    refreshFloatingLabels,
    initTagLabelManager,
    wireHighlightToggles,
  };
}
