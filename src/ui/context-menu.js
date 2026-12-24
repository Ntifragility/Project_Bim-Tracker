// Right-click context menu service for the tray viewer.
//
// Owns the single canonical `#viewer-context-menu` surface (focus, hide,
// isolate, ghost isolate, section box, appearance color, show all) shared by
// the 3D viewport and UI panels such as the Find Tags sidebar (Navisworks /
// Revizto unified object context menu model).

import { normalizeHexColor } from './helpers.js';
import { exportSelectedElementsAsIndividualIfcs } from './unified-export.js';

/**
 * @param {object} ctx app context (`src/ui/context.js`)
 * @param {object} dom DOM handles (`src/ui/dom.js`)
 * @param {object} api shared runtime API (populated by feature modules)
 */
export function initContextMenu(ctx, dom, api) {
  let fallbackSelectionMap = null;

  function closeViewerContextMenu() {
    fallbackSelectionMap = null;
    if (dom.viewerContextMenu) {
      dom.viewerContextMenu.hidden = true;
    }
  }

  function getMenuSelection() {
    const selection = api.getSelectedModelIdMap?.() || {};
    if (api.countModelIdMapItems?.(selection) > 0) return selection;
    if (fallbackSelectionMap && api.countModelIdMapItems?.(fallbackSelectionMap) > 0) {
      return api.cloneModelIdMap ? api.cloneModelIdMap(fallbackSelectionMap) : fallbackSelectionMap;
    }
    return selection;
  }

  function resolveSingleSelectedElement(selection, fallbackElement) {
    for (const [modelId, ids] of Object.entries(selection || {})) {
      const values = ids instanceof Set ? Array.from(ids) : Array.isArray(ids) ? ids : [];
      if (values.length > 0) {
        return { modelId, localId: Number(values[0]) };
      }
    }
    return fallbackElement ? { ...fallbackElement } : null;
  }

  function setFocusButtonLabel(selectionCount) {
    if (!dom.contextFocusItem) return;
    const label = selectionCount > 1 ? `Focus on ${selectionCount} Items` : 'Focus on Item';
    const iconSpan = dom.contextFocusItem.querySelector?.('span[aria-hidden="true"]');
    if (iconSpan && dom.contextFocusItem.lastChild && dom.contextFocusItem.lastChild !== iconSpan) {
      dom.contextFocusItem.lastChild.textContent = ` ${label}`;
    } else if (!iconSpan) {
      dom.contextFocusItem.textContent = `◎ ${label}`;
    }
  }

  function ensureModelObjectsVisible(modelIdMap) {
    for (const modelId of Object.keys(modelIdMap || {})) {
      const modelEntry = (ctx.loadedModels || []).find((entry) =>
        entry.model?.modelId === modelId ||
        entry.model?.uuid === modelId ||
        entry.uuid === modelId
      );
      if (!modelEntry) continue;
      modelEntry.visible = true;
      const modelObject = modelEntry.model.object || modelEntry.model;
      if (modelObject) modelObject.visible = true;
    }
    api.refreshLoadedModelsList?.();
  }

  function updateContextMenuActions() {
    const selection = getMenuSelection();
    const selectionCount = api.countModelIdMapItems(selection);
    const hiddenCount = ctx.engine?.visibility?.getHiddenCount?.() ?? 0;
    const isIsolated = ctx.engine?.isolation?.isIsolated?.() ?? ctx.isolationActive;
    const currentSelectionIsAlreadyIsolated = isIsolated && api.areModelIdMapsEqual(selection, ctx.lastIsolatedSelectionMap);

    dom.contextFocusItem.hidden = selectionCount === 0 && !ctx.selectedIfcElement;
    setFocusButtonLabel(selectionCount);
    if (dom.contextSelectSame) {
      dom.contextSelectSame.hidden = selectionCount === 0 && !ctx.selectedIfcElement;
    }
    if (dom.contextHideItem) {
      dom.contextHideItem.hidden = selectionCount === 0;
      dom.contextHideItem.textContent = selectionCount > 1
        ? `🙈 Hide ${selectionCount} Selected`
        : '🙈 Hide Selected';
    }
    if (dom.contextUnhideAll) {
      dom.contextUnhideAll.hidden = hiddenCount === 0;
      dom.contextUnhideAll.textContent = `👁 Unhide All (${hiddenCount})`;
    }
    dom.contextIsolateItem.hidden = selectionCount === 0 || currentSelectionIsAlreadyIsolated;
    dom.contextIsolateItem.textContent = selectionCount > 1
      ? `◌ Isolate ${selectionCount} Selected`
      : '◌ Isolate Selected';
    if (dom.contextIsolateGhost) {
      dom.contextIsolateGhost.hidden = selectionCount === 0;
      dom.contextIsolateGhost.textContent = selectionCount > 1
        ? `◈ Ghost Isolate ${selectionCount}`
        : '◈ Isolate in Transparency';
    }
    if (dom.contextSectionBox) {
      dom.contextSectionBox.hidden = selectionCount === 0;
    }
    dom.contextColorControl.hidden = selectionCount === 0;
    dom.contextSelectionColor.value = ctx.selectedAppearanceColor;
    dom.contextColorHex.value = ctx.selectedAppearanceColor.toUpperCase();
    if (dom.contextExportElements) {
      dom.contextExportElements.hidden = selectionCount === 0;
      dom.contextExportElements.textContent = selectionCount > 1
        ? `⬇ Export ${selectionCount} Individual IFCs (.zip)`
        : '⬇ Export Selected IFC';
    }
    dom.contextShowAll.hidden = !isIsolated && hiddenCount === 0;
  }

  /**
   * Opens the canonical viewer context menu at screen coordinates `(clientX, clientY)`.
   * Shared by the 3D viewport and floating/docked UI panels (e.g. Find Tags).
   *
   * @param {number} clientX
   * @param {number} clientY
   * @param {{ fallbackSelection?: Record<string, Set<number>> | null }} [options]
   * @returns {boolean} true if the menu was opened
   */
  function openViewerContextMenu(clientX, clientY, { fallbackSelection = null } = {}) {
    if (!dom.viewerContextMenu) return false;
    closeViewerContextMenu();
    if (fallbackSelection && api.countModelIdMapItems?.(fallbackSelection) > 0) {
      fallbackSelectionMap = api.cloneModelIdMap
        ? api.cloneModelIdMap(fallbackSelection)
        : fallbackSelection;
    }
    updateContextMenuActions();
    if (
      dom.contextFocusItem.hidden &&
      (dom.contextHideItem?.hidden ?? true) &&
      (dom.contextUnhideAll?.hidden ?? true) &&
      dom.contextIsolateItem.hidden &&
      (dom.contextIsolateGhost?.hidden ?? true) &&
      (dom.contextSectionBox?.hidden ?? true) &&
      dom.contextColorControl.hidden &&
      (dom.contextExportElements?.hidden ?? true) &&
      dom.contextShowAll.hidden
    ) {
      fallbackSelectionMap = null;
      return false;
    }

    dom.viewerContextMenu.hidden = false;
    const menuRect = dom.viewerContextMenu.getBoundingClientRect?.() || { width: 0, height: 0 };
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    dom.viewerContextMenu.style.left = `${Math.max(8, Math.min(clientX, vw - menuRect.width - 8))}px`;
    dom.viewerContextMenu.style.top = `${Math.max(8, Math.min(clientY, vh - menuRect.height - 8))}px`;
    const firstVisibleAction = [
      dom.contextFocusItem,
      dom.contextHideItem,
      dom.contextUnhideAll,
      dom.contextIsolateItem,
      dom.contextIsolateGhost,
      dom.contextSectionBox,
      dom.contextColorControl.hidden ? null : dom.contextSelectionColor,
      dom.contextExportElements,
      dom.contextShowAll,
    ].filter(Boolean).find((item) => !item.hidden);
    firstVisibleAction?.focus?.();
    return true;
  }

  function wireContextMenu() {
    ctx.engine?.visibility?.onChange?.((visState) => {
      ctx.isolationActive = visState.isolateMode !== 'none';
    });

    let rightDownPos = null;
    dom.container.addEventListener('pointerdown', (event) => {
      if (event.button === 2) {
        rightDownPos = { x: event.clientX, y: event.clientY };
      }
    });

    dom.container.addEventListener('contextmenu', (event) => {
      const moved = rightDownPos ? Math.hypot(event.clientX - rightDownPos.x, event.clientY - rightDownPos.y) : 0;
      rightDownPos = null;
      if (moved > 4) {
        event.preventDefault();
        return; // Right-drag orbit gesture — do not pop menu
      }
      if (openViewerContextMenu(event.clientX, event.clientY)) {
        event.preventDefault();
      }
    });

    dom.contextSelectSame?.addEventListener('click', (ev) => {
      const x = ev.clientX || parseFloat(dom.viewerContextMenu.style.left) || 320;
      const y = ev.clientY || parseFloat(dom.viewerContextMenu.style.top) || 180;
      closeViewerContextMenu();
      api.navisworks?.openSelectSameMenu?.({ clientX: x, clientY: y });
    });

    dom.contextHideItem?.addEventListener('click', async () => {
      const selection = getMenuSelection();
      const selectionCount = api.countModelIdMapItems(selection);
      closeViewerContextMenu();
      if (!selectionCount || !ctx.engine?.visibility) return;
      const newly = await ctx.engine.visibility.hideSelection(selection);
      api.updateTagAssignmentUi(`Hid ${newly} element${newly === 1 ? '' : 's'}.`, 'success');
    });

    dom.contextUnhideAll?.addEventListener('click', async () => {
      closeViewerContextMenu();
      if (!ctx.engine?.visibility) return;
      await ctx.engine.visibility.unhideAll();
      api.updateTagAssignmentUi('Restored all hidden elements.', 'success');
    });

    dom.contextIsolateGhost?.addEventListener('click', async () => {
      const selection = getMenuSelection();
      const selectionCount = api.countModelIdMapItems(selection);
      closeViewerContextMenu();
      if (!selectionCount || !ctx.engine?.isolation) return;
      ensureModelObjectsVisible(selection);
      await ctx.engine.isolation.ghostIsolate(selection);
      ctx.isolationActive = true;
      ctx.lastIsolatedSelectionMap = api.cloneModelIdMap(selection);
      api.updateTagAssignmentUi(`Ghost isolated ${selectionCount} element${selectionCount === 1 ? '' : 's'}.`, 'success');
    });

    dom.contextSectionBox?.addEventListener('click', async () => {
      const selection = getMenuSelection();
      const selectionCount = api.countModelIdMapItems(selection);
      closeViewerContextMenu();
      if (!selectionCount || !ctx.engine?.section) return;
      ensureModelObjectsVisible(selection);
      await ctx.engine.section.setBoxToSelection(selection);
      api.updateTagAssignmentUi('Section Box fitted to selection.', 'success');
    });

    dom.contextSelectionColor.addEventListener('input', async () => {
      ctx.selectedAppearanceColor = dom.contextSelectionColor.value.toLowerCase();
      dom.contextColorHex.value = ctx.selectedAppearanceColor.toUpperCase();
      await api.applyAppearanceColorToCurrentSelection();
    });

    dom.contextColorHex.addEventListener('change', async () => {
      const normalized = normalizeHexColor(dom.contextColorHex.value);
      if (!normalized) {
        dom.contextColorHex.value = ctx.selectedAppearanceColor.toUpperCase();
        return;
      }
      ctx.selectedAppearanceColor = normalized;
      dom.contextSelectionColor.value = ctx.selectedAppearanceColor;
      dom.contextColorHex.value = ctx.selectedAppearanceColor.toUpperCase();
      await api.applyAppearanceColorToCurrentSelection();
    });

    dom.contextIsolateItem.addEventListener('click', async () => {
      const selection = getMenuSelection();
      const selectionCount = api.countModelIdMapItems(selection);
      closeViewerContextMenu();
      if (!selectionCount) return;
      if (ctx.isolationActive && api.areModelIdMapsEqual(selection, ctx.lastIsolatedSelectionMap)) return;

      try {
        ensureModelObjectsVisible(selection);
        if (ctx.engine?.isolation?.hardIsolate) {
          await ctx.engine.isolation.hardIsolate(selection);
        } else {
          await ctx.hider.isolate(selection);
        }
        ctx.isolationActive = true;
        ctx.lastIsolatedSelectionMap = api.cloneModelIdMap(selection);
        api.updateTagAssignmentUi(
          `Isolated ${selectionCount} selected element${selectionCount === 1 ? '' : 's'}.`,
          'success',
        );
      } catch (error) {
        console.warn('[Isolate] Failed:', error);
        api.updateTagAssignmentUi('Warning: selected elements could not be isolated.', 'warning');
      }
    });

    async function exportElementsForSelection(explicitSelection = null) {
      api.propertiesPalette?.flushPendingEdits?.();
      const selection = explicitSelection || getMenuSelection();
      const selectionCount = api.countModelIdMapItems?.(selection) ?? 0;
      if (!selectionCount) {
        api.updateTagAssignmentUi?.('Select one or more elements to export individual IFC files.', 'warning');
        return null;
      }
      try {
        api.updateTagAssignmentUi?.(
          `Exporting ${selectionCount} individual IFC file${selectionCount === 1 ? '' : 's'}…`,
          'info',
        );
        const result = await exportSelectedElementsAsIndividualIfcs({
          selectionMap: selection,
          loadedModels: ctx.loadedModels || [],
          pendingIfcPropertyEdits: ctx.pendingIfcPropertyEdits || new Map(),
          pendingIfcColorEdits: ctx.pendingIfcColorEdits || new Map(),
          tagAssignments: ctx.tagAssignments || new Map(),
          includeStagedEdits: true,
        });
        if (result.exportedCount > 0) {
          const skipNote = result.skippedCount > 0 ? ` (${result.skippedCount} skipped)` : '';
          api.updateTagAssignmentUi?.(
            `Exported ${result.exportedCount} element IFC${result.exportedCount === 1 ? '' : 's'} → ${result.archiveName}${skipNote}.`,
            'success',
          );
        } else if (result.missingSourceModels.length > 0) {
          api.updateTagAssignmentUi?.(
            `Cannot export STEP IFC for ${result.missingSourceModels.join(', ')}: original .ifc source is unavailable (loaded as .frag only).`,
            'warning',
          );
        } else {
          api.updateTagAssignmentUi?.('Warning: selected elements could not be exported from the source IFC.', 'warning');
        }
        return result;
      } catch (error) {
        console.warn('[Export Elements] Failed:', error);
        api.updateTagAssignmentUi?.(`Warning: element IFC export failed (${error?.message || error}).`, 'warning');
        return null;
      }
    }

    dom.contextExportElements?.addEventListener('click', async () => {
      const selection = getMenuSelection();
      closeViewerContextMenu();
      await exportElementsForSelection(selection);
    });

    api.exportSelectedElementsAsIndividualIfcs = exportElementsForSelection;

    dom.contextShowAll.addEventListener('click', async () => {
      closeViewerContextMenu();
      try {
        if (ctx.engine?.isolation?.resetIsolation) {
          await ctx.engine.isolation.resetIsolation();
        } else {
          await ctx.hider.set(true);
        }
        await ctx.engine?.visibility?.unhideAll?.();
        ctx.isolationActive = false;
        ctx.lastIsolatedSelectionMap = {};
        for (const modelEntry of ctx.loadedModels) {
          modelEntry.visible = true;
          const modelObject = modelEntry.model.object || modelEntry.model;
          if (modelObject) modelObject.visible = true;
        }
        api.refreshLoadedModelsList();
        api.updateTagAssignmentUi('All IFC elements are visible again.', 'success');
      } catch (error) {
        console.warn('[Isolate] Show all failed:', error);
        api.updateTagAssignmentUi('Warning: hidden elements could not be restored.', 'warning');
      }
    });

    dom.contextFocusItem.addEventListener('click', async () => {
      const selection = getMenuSelection();
      const selectionCount = api.countModelIdMapItems(selection);
      const element = selectionCount === 1
        ? resolveSingleSelectedElement(selection, ctx.selectedIfcElement)
        : (ctx.selectedIfcElement ? { ...ctx.selectedIfcElement } : null);
      closeViewerContextMenu();

      if (selectionCount > 1 || (!element && selectionCount > 0)) {
        ensureModelObjectsVisible(selection);
        try {
          const focused = await ctx.engine?.focusOnSelection?.(selection);
          if (focused) {
            api.updateTagAssignmentUi(`Focused on ${selectionCount} selected element${selectionCount === 1 ? '' : 's'}.`);
          } else {
            api.updateTagAssignmentUi('Warning: selected elements could not be focused.', 'warning');
          }
        } catch (error) {
          console.warn('[Focus on Item] Failed:', error);
          api.updateTagAssignmentUi('Warning: selected elements could not be focused.', 'warning');
        }
        return;
      }

      if (!element) return;

      const modelEntry =
        api.findLoadedModelEntry?.(element.modelId) ||
        (ctx.loadedModels || []).find((entry) =>
          entry.model?.modelId === element.modelId ||
          entry.model?.uuid === element.modelId ||
          entry.uuid === element.modelId
        );
      if (!modelEntry) {
        if (selectionCount > 0 && typeof ctx.engine?.focusOnSelection === 'function') {
          ensureModelObjectsVisible(selection);
          await ctx.engine.focusOnSelection(selection);
        }
        return;
      }

      if (!modelEntry.visible) {
        modelEntry.visible = true;
        const modelObject = modelEntry.model.object || modelEntry.model;
        if (modelObject) modelObject.visible = true;
        api.refreshLoadedModelsList?.();
      }

      const modelId = modelEntry.model.modelId || modelEntry.model.uuid || element.modelId;
      ctx.highlighter.isProgrammaticSelect = true;
      try {
        await ctx.highlighter.highlightByID(
          'select',
          { [modelId]: new Set([Number(element.localId)]) },
          true,
          true,
        );
        ctx.currentSelectionMap = { [modelId]: new Set([Number(element.localId)]) };
        ctx.activeModel = modelEntry.model;
        await api.displayElementProperties?.(modelEntry.model, element.localId, modelEntry.name);
        ctx.selectedIfcElement = await api.readElementIdentity?.(modelEntry.model, element.localId, modelEntry.name);
        ctx.routingController?.setSelectedElement?.(modelEntry.model, element.localId);
        await api.zoomToElementInModel(modelEntry.model, element.localId);
        api.updateTagAssignmentUi?.(`Focused on element #${element.localId}.`);
      } catch (error) {
        console.warn('[Focus on Item] Failed:', error);
        api.updateTagAssignmentUi?.(`Warning: element #${element.localId} could not be focused.`, 'warning');
      } finally {
        ctx.highlighter.isProgrammaticSelect = false;
      }
    });

    // Capture-phase outside-click dismissal ensures clicking inside floating
    // overlay panels that stop pointerdown bubbling (e.g. Find Tags, Lateral
    // Dock, Revizto Toolbar) still dismisses an open context menu.
    document.addEventListener('pointerdown', (event) => {
      if (dom.viewerContextMenu && !dom.viewerContextMenu.hidden && !dom.viewerContextMenu.contains(event.target)) {
        closeViewerContextMenu();
      }
    }, true);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && dom.viewerContextMenu && !dom.viewerContextMenu.hidden) {
        closeViewerContextMenu();
      }
    });
    window.addEventListener('blur', closeViewerContextMenu);
    window.addEventListener('resize', closeViewerContextMenu);
  }

  api.ensureModelObjectsVisible = ensureModelObjectsVisible;
  api.closeViewerContextMenu = closeViewerContextMenu;
  api.openViewerContextMenu = openViewerContextMenu;

  return {
    closeViewerContextMenu,
    openViewerContextMenu,
    ensureModelObjectsVisible,
    updateContextMenuActions,
    wireContextMenu,
  };
}
