// Tray Viewer — Revit Ribbon Command Adapter
//
// Implements the tray ribbon definition per docs/specs/chrome/command-map-tray.md
// and docs/specs/chrome/revit-chrome-design.md.
//
// Declaratively maps each ribbon command to its underlying feature module handler.
// No DOM-move hacks. No synthetic click forwarding.

import * as THREE from 'three';
import { showDesktopCompilerModal } from 'viewer-core';
import * as dom from './dom.js';

/**
 * Builds and returns the RibbonDef for the Tray Viewer application.
 *
 * @param {object} ctx App context (src/ui/context.js)
 * @returns {object} RibbonDef compatible with createRibbon()
 */
export function createTrayRibbonDef(ctx) {
  const api = ctx?.api || (typeof window !== 'undefined' ? window.__TRAY_API__ : null) || {};

  return {
    appId: 'tray',
    hasUnsavedWork(c) {
      const propEdits = c?.pendingIfcPropertyEdits?.size || 0;
      const colorEdits = c?.pendingIfcColorEdits?.size || 0;
      let pendingTags = 0;
      if (c?.tagAssignments instanceof Map) {
        for (const entry of c.tagAssignments.values()) {
          if (entry?.status === 'pending' || entry?.dirty) pendingTags++;
        }
      }
      const previewCount = c?.batchPreviewAssignments?.length || 0;
      const total = propEdits + colorEdits + pendingTags + previewCount;
      return total > 0
        ? `You have ${total} unsaved tray tag/property edit${total === 1 ? '' : 's'}. Switch to Conduit Takeoff anyway?`
        : false;
    },
    qat: [
      'tray.export-mapping',
      'tray.batch-undo',
      'tray.batch-apply',
    ],
    settings: [
      {
        id: 'diagnostics',
        label: 'Diagnostics & Viewport',
        items: [
          {
            id: 'settings.perf-hud',
            kind: 'toggle',
            label: 'Perf & Resources HUD',
            description: 'Show live FPS, GPU buffers, triangles, and JS heap RAM',
            checked: () => Boolean(api.perfHud?.isVisible?.()),
            onToggle: (next) => {
              api.perfHud?.setVisible?.(next);
            },
          },
        ],
      },
      {
        id: 'streaming',
        label: 'Chunked Streaming (.fragbundle)',
        items: [
          {
            id: 'settings.open-bundle',
            kind: 'action',
            label: 'Open Local Bundle (.fragbundle)...',
            description: 'Stream floors or spatial zones on demand from a local folder',
            run: () => {
              api.chunkedPanel?.openPicker?.();
            },
          },
          {
            id: 'settings.open-bundle-url',
            kind: 'action',
            label: 'Open Cloud Bundle URL...',
            description: 'Stream a hosted .fragbundle over HTTPS with IndexedDB caching',
            run: () => {
              api.chunkedPanel?.openUrlModal?.();
            },
          },
          {
            id: 'settings.desktop-compiler',
            kind: 'action',
            label: 'Desktop IFC Compiler (ifc2frag)...',
            description: 'Convert heavy 200 MB+ IFC models into .fragbundle folders',
            run: () => {
              showDesktopCompilerModal({
                onOpenBundle: () => api.chunkedPanel?.openPicker?.(),
              });
            },
          },
          {
            id: 'settings.clear-bundle-cache',
            kind: 'action',
            label: 'Clear Cloud Bundle Cache',
            description: 'Free locally cached .fragbundle chunks from IndexedDB',
            run: () => {
              void api.chunkedPanel?.clearCache?.();
            },
          },
        ],
      },
      {
        id: 'integrations',
        label: 'Integrations',
        items: [
          {
            id: 'settings.supabase-registry',
            kind: 'action',
            label: 'Supabase Tag Registry...',
            description: 'Configure project DB connection and sync conflict policy',
            visible: () => typeof api.supabaseSync?.openDialog === 'function',
            run: () => {
              api.supabaseSync?.openDialog?.();
            },
          },
        ],
      },
    ],
    tabs: [
      // ─────────────────────────────────────────────────────────
      // Tab: Model (M)
      // ─────────────────────────────────────────────────────────
      {
        id: 'model',
        label: 'Model',
        keytip: 'M',
        groups: [
          {
            id: 'model-source',
            label: 'Source',
            columns: [
              [
                {
                  id: 'tray.open-ifc',
                  label: 'Open Native\nIFC',
                  icon: 'open',
                  size: 'big',
                  keytip: 'MO',
                  tooltip: 'Open native IFC file (retained in memory for tagging & pure IFC re-export)',
                  run: () => {
                    if (dom.fileInput) dom.fileInput.click();
                  },
                },
              ],
              [
                {
                  id: 'tray.open-sample',
                  label: 'Load Sample',
                  icon: 'sample',
                  size: 'small',
                  keytip: 'MS',
                  tooltip: 'Load sample model BasicHouse.ifc',
                  run: async () => {
                    if (typeof api.loadSampleModel === 'function') {
                      await api.loadSampleModel();
                    } else if (dom.btnLoadSample) {
                      dom.btnLoadSample.click();
                    }
                  },
                },
                {
                  id: 'tray.open-frag',
                  label: 'Open Cache (.frag)',
                  icon: 'open',
                  size: 'small',
                  keytip: 'MC',
                  tooltip: 'Open pre-converted optimized binary cache (.frag) instantaneously',
                  run: () => {
                    if (typeof api.openFragFile === 'function') {
                      api.openFragFile();
                    } else if (dom.fragFileInput) {
                      dom.fragFileInput.click();
                    }
                  },
                },
                {
                  id: 'tray.save-frag',
                  label: 'Save Cache (.frag)',
                  icon: 'export',
                  size: 'small',
                  keytip: 'MF',
                  tooltip: 'Save loaded model as optimized .frag FlatBuffers cache (~90% smaller)',
                  run: () => {
                    if (typeof api.saveFragFile === 'function') {
                      api.saveFragFile();
                    }
                  },
                },
              ],
            ],
          },
          {
            id: 'model-views',
            label: 'Views',
            items: [
              [
                {
                  id: 'tray.view-fit',
                  label: 'Fit View',
                  icon: 'reset-view',
                  size: 'small',
                  keytip: 'MVF',
                  tooltip: 'Fit to View',
                  run: () => {
                    if (typeof api.fitModelsToView === 'function') {
                      api.fitModelsToView();
                    } else if (dom.btnResetCamera) {
                      dom.btnResetCamera.click();
                    }
                  },
                },
                {
                  id: 'tray.view-top',
                  label: 'Top View',
                  icon: 'camera-top',
                  size: 'small',
                  keytip: 'MVT',
                  tooltip: 'Top View',
                  run: () => {
                    const controls = ctx.world?.camera?.controls;
                    if (controls) {
                      controls.setLookAt(0, 30, 0, 0, 0, 0, true);
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.view-front',
                  label: 'Front View',
                  icon: 'camera-front',
                  size: 'small',
                  keytip: 'MVR',
                  tooltip: 'Front View',
                  run: () => {
                    const controls = ctx.world?.camera?.controls;
                    if (controls) {
                      controls.setLookAt(0, 2, 30, 0, 2, 0, true);
                    }
                  },
                },
                {
                  id: 'tray.view-right',
                  label: 'Right View',
                  icon: 'camera-right',
                  size: 'small',
                  keytip: 'MVG',
                  tooltip: 'Right View',
                  run: () => {
                    const controls = ctx.world?.camera?.controls;
                    if (controls) {
                      controls.setLookAt(30, 2, 0, 0, 2, 0, true);
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.save-viewpoint',
                  label: 'Save View',
                  icon: 'views',
                  size: 'small',
                  keytip: 'MVS',
                  tooltip: 'Save current camera viewpoint (1-click)',
                  run: () => {
                    ctx.engine?.viewpoints?.captureCurrentViewpoint?.();
                  },
                },
                {
                  id: 'tray.viewpoints',
                  label: 'Saved Viewpoints',
                  icon: 'views',
                  size: 'small',
                  keytip: 'MVP',
                  tooltip: 'Open Saved Viewpoints panel (Ctrl+Shift+V)',
                  run: () => {
                    api.toggleViewpointsPanel?.();
                  },
                },
              ],
            ],
          },
          {
            id: 'model-visibility',
            label: 'Visibility',
            items: [
              [
                {
                  id: 'tray.view-axes',
                  label: 'XYZ Axes',
                  icon: 'views',
                  size: 'small',
                  keytip: 'MVA',
                  tooltip: 'Toggle 3D XYZ coordinate axes',
                  run: () => {
                    if (ctx.engine?.axes) {
                      const next = ctx.engine.axes.toggle();
                      if (dom.toggleAxes) dom.toggleAxes.checked = next;
                    }
                  },
                },
                {
                  id: 'tray.view-grid',
                  label: 'Grid',
                  icon: 'views',
                  size: 'small',
                  keytip: 'MVX',
                  tooltip: 'Toggle grid visibility',
                  run: () => {
                    const grid = api.resolveWorldGrid?.();
                    if (grid) {
                      const next = dom.toggleGrid ? !dom.toggleGrid.checked : !grid.visible;
                      if (dom.toggleGrid) dom.toggleGrid.checked = next;
                      if ('visible' in grid) grid.visible = next;
                      else if (grid.three) grid.three.visible = next;
                    } else if (dom.toggleGrid) {
                      dom.toggleGrid.checked = !dom.toggleGrid.checked;
                      dom.toggleGrid.dispatchEvent(new Event('change'));
                    }
                  },
                },
                {
                  id: 'tray.view-wireframe',
                  label: 'Wireframe',
                  icon: 'views',
                  size: 'small',
                  keytip: 'MVW',
                  tooltip: 'Toggle wireframe mode',
                  run: () => {
                    const next = dom.toggleWireframe ? !dom.toggleWireframe.checked : true;
                    if (dom.toggleWireframe) dom.toggleWireframe.checked = next;
                    api.setWireframe?.(next);
                  },
                },
              ],
              [
                {
                  id: 'tray.view-darkmode',
                  label: 'Dark Mode',
                  icon: 'theme',
                  size: 'small',
                  keytip: 'MVD',
                  tooltip: 'Toggle canvas background theme',
                  run: () => {
                    const next = dom.toggleDarkMode ? !dom.toggleDarkMode.checked : true;
                    if (dom.toggleDarkMode) dom.toggleDarkMode.checked = next;
                    const color = next ? new THREE.Color('#0a0b0e') : new THREE.Color('#f3f4f6');
                    if (ctx.world?.scene?.three) ctx.world.scene.three.background = color;
                  },
                },
                {
                  id: 'tray.view-floating-labels',
                  label: 'Floating Tags',
                  icon: 'tag',
                  size: 'small',
                  keytip: 'MVL',
                  tooltip: 'Toggle 3D floating tag labels',
                  run: () => {
                    const next = dom.toggleFloatingLabelsSidebar ? !dom.toggleFloatingLabelsSidebar.checked : true;
                    if (dom.toggleFloatingLabelsSidebar) dom.toggleFloatingLabelsSidebar.checked = next;
                    ctx.isFloatingLabelsActive = next;
                    api.setFloatingLabelsActive?.(next);
                  },
                },
              ],
              [
                {
                  id: 'tray.tool-section',
                  label: 'Section',
                  icon: 'section',
                  size: 'small',
                  keytip: 'MVS',
                  tooltip: 'Toggle Section Plane / Box (Ctrl+X)',
                  run: () => {
                    const drawer = api.reviztoToolbar?.getOpenDrawer?.();
                    if (api.reviztoToolbar?.openDrawer) {
                      api.reviztoToolbar.openDrawer(drawer === 'section' ? null : 'section');
                    } else {
                      ctx.engine?.section?.toggle?.();
                    }
                  },
                },
                {
                  id: 'tray.tool-ruler',
                  label: 'Ruler',
                  icon: 'ruler',
                  size: 'small',
                  keytip: 'MVRU',
                  tooltip: 'Toggle 5-Mode Ruler (Ctrl+M)',
                  run: () => {
                    const drawer = api.reviztoToolbar?.getOpenDrawer?.();
                    if (api.reviztoToolbar?.openDrawer) {
                      api.reviztoToolbar.openDrawer(drawer === 'ruler' ? null : 'ruler');
                    } else {
                      ctx.engine?.ruler?.toggleActive?.();
                    }
                  },
                },
              ],
            ],
          },
        ],
      },

      // ─────────────────────────────────────────────────────────
      // Tab: Tag (T)
      // ─────────────────────────────────────────────────────────
      {
        id: 'tag',
        label: 'Tag',
        keytip: 'T',
        groups: [
          {
            id: 'tag-supabase',
            label: 'Registry',
            columns: [
              [
                {
                  id: 'tray.sync-supabase',
                  label: 'From DB',
                  icon: 'regen',
                  size: 'big',
                  keytip: 'TSY',
                  tooltip: 'Pull SUB_TIPO, TENSION, and ESC/ACC from Supabase DB onto all elements sharing each UNIQUE TAG',
                  run: async () => {
                    await api.supabaseSync?.synchronize?.();
                  },
                },
              ],
              [
                {
                  id: 'tray.supabase-push',
                  label: 'To DB',
                  icon: 'export',
                  size: 'small',
                  keytip: 'TSP',
                  tooltip: 'Send current model UNIQUE TAG properties (SUB_TIPO, TENSION, ESC/ACC) to Supabase DB',
                  run: async () => {
                    await api.supabaseSync?.pushToRegistry?.();
                  },
                },
                {
                  id: 'tray.supabase-settings',
                  label: 'DB Settings',
                  icon: 'metadata',
                  size: 'small',
                  keytip: 'TSD',
                  tooltip: 'Configure Supabase Project URL, Anon Key, Project Code, and conflict policy',
                  run: () => {
                    api.supabaseSync?.openDialog?.();
                  },
                },
              ],
            ],
          },
          {
            id: 'tag-batch',
            label: 'Batch',
            columns: [
              [
                {
                  id: 'tray.batch-apply',
                  label: 'Sequence\nTag Bar',
                  icon: 'tag-batch',
                  size: 'big',
                  keytip: 'TA',
                  tooltip: 'Open Auxiliary Sequential Tagging Bar (Fixed + Variable pattern, Click-to-Tag, Export Excel)',
                  run: () => {
                    if (api.taggingAuxBar) {
                      api.taggingAuxBar.toggle();
                    } else if (dom.btnApplyBatchTags) {
                      dom.btnApplyBatchTags.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.batch-preview',
                  label: 'Preview Batch',
                  icon: 'tag',
                  size: 'small',
                  keytip: 'TP',
                  tooltip: 'Preview batch tag generation',
                  run: async () => {
                    if (typeof api.previewBatchTags === 'function') {
                      await api.previewBatchTags();
                    } else if (dom.btnPreviewBatchTags) {
                      dom.btnPreviewBatchTags.click();
                    }
                  },
                },
                {
                  id: 'tray.batch-undo',
                  label: 'Undo Batch',
                  icon: 'tag-undo',
                  size: 'small',
                  keytip: 'TU',
                  tooltip: 'Undo last applied tag batch',
                  enabled: () => {
                    if (dom.btnUndoBatchTags) return !dom.btnUndoBatchTags.disabled;
                    return Boolean(ctx.lastBatchSnapshot?.length);
                  },
                  run: () => {
                    if (typeof api.undoBatchTags === 'function') {
                      api.undoBatchTags();
                    } else if (dom.btnUndoBatchTags) {
                      dom.btnUndoBatchTags.click();
                    }
                  },
                },
              ],
            ],
          },
          {
            id: 'tag-assign',
            label: 'Assign',
            columns: [
              [
                {
                  id: 'tray.assign-tag',
                  label: 'Assign\nTag',
                  icon: 'tag',
                  size: 'big',
                  keytip: 'TAS',
                  tooltip: 'Open Auxiliary Sequential Tagging Bar to tag elements on click or in batch',
                  run: () => {
                    if (api.taggingAuxBar) {
                      api.taggingAuxBar.open({ clickMode: true });
                    } else if (dom.btnAssignTag) {
                      dom.btnAssignTag.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.selection-add',
                  label: 'Add Sel',
                  icon: 'system',
                  size: 'small',
                  keytip: 'TAA',
                  tooltip: 'Add current element to tray selection',
                  run: () => {
                    if (typeof api.addSelectionToTray === 'function') {
                      api.addSelectionToTray();
                    } else if (dom.btnAddTraySelection) {
                      dom.btnAddTraySelection.click();
                    }
                  },
                },
                {
                  id: 'tray.selection-unassign',
                  label: 'Unassign',
                  icon: 'tag-undo',
                  size: 'small',
                  keytip: 'TAU',
                  tooltip: 'Unassign tag from selected element',
                  run: () => {
                    if (typeof api.unassignSelectedElement === 'function') {
                      api.unassignSelectedElement();
                    } else if (dom.btnUnassignTag) {
                      dom.btnUnassignTag.click();
                    }
                  },
                },
              ],
            ],
          },
          {
            id: 'tag-validate',
            label: 'Search & Validate',
            columns: [
              [
                {
                  id: 'tray.find-tags',
                  label: 'Find\nTags',
                  icon: 'highlight',
                  size: 'big',
                  keytip: 'TF',
                  tooltip: 'Open Buscador de TAGs (search by TAG UNICO, PLANO, SUB_TIPO — Ctrl+F)',
                  run: () => {
                    api.tagFinder?.toggle?.();
                  },
                },
              ],
              [
                {
                  id: 'tray.validate',
                  label: 'Validate\nTags',
                  icon: 'validate',
                  size: 'big',
                  keytip: 'TV',
                  tooltip: 'Validate tag consistency and uniqueness',
                  run: () => {
                    if (typeof api.runTagValidation === 'function') {
                      api.runTagValidation();
                    } else if (dom.btnValidateTags) {
                      dom.btnValidateTags.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.system-highlight',
                  label: 'Highlight System',
                  icon: 'highlight',
                  size: 'small',
                  keytip: 'TVH',
                  tooltip: 'Highlight elements in entered system',
                  run: async () => {
                    if (typeof api.highlightEnteredSystem === 'function') {
                      await api.highlightEnteredSystem();
                    } else if (dom.btnHighlightSystem) {
                      dom.btnHighlightSystem.click();
                    }
                  },
                },
              ],
            ],
          },
        ],
      },

      // ─────────────────────────────────────────────────────────
      // Tab: Systems (S)
      // ─────────────────────────────────────────────────────────
      {
        id: 'systems',
        label: 'Systems',
        keytip: 'S',
        groups: [
          {
            id: 'systems-manager',
            label: 'Manager',
            columns: [
              [
                {
                  id: 'tray.systems-continuity',
                  label: 'Check\nContinuity',
                  icon: 'continuity',
                  size: 'big',
                  keytip: 'SC',
                  tooltip: 'Check continuity of selected tray system',
                  enabled: () => Boolean(ctx.selectedTraySystemTag),
                  run: async () => {
                    if (typeof api.checkSelectedTraySystemContinuity === 'function') {
                      await api.checkSelectedTraySystemContinuity();
                    } else if (dom.btnManagerCheckContinuity) {
                      dom.btnManagerCheckContinuity.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.systems-refresh',
                  label: 'Refresh',
                  icon: 'reset-view',
                  size: 'small',
                  keytip: 'SR',
                  tooltip: 'Refresh tray systems manager',
                  run: () => {
                    if (typeof api.renderTraySystemManager === 'function') {
                      api.renderTraySystemManager();
                    } else if (dom.btnRefreshTraySystems) {
                      dom.btnRefreshTraySystems.click();
                    }
                  },
                },
                {
                  id: 'tray.systems-highlight',
                  label: 'Highlight',
                  icon: 'highlight',
                  size: 'small',
                  keytip: 'SH',
                  tooltip: 'Highlight selected tray system',
                  enabled: () => Boolean(ctx.selectedTraySystemTag),
                  run: async () => {
                    if (typeof api.highlightSelectedTraySystem === 'function') {
                      await api.highlightSelectedTraySystem();
                    } else if (dom.btnManagerHighlight) {
                      dom.btnManagerHighlight.click();
                    }
                  },
                },
                {
                  id: 'tray.systems-isolate',
                  label: 'Isolate',
                  icon: 'isolate',
                  size: 'small',
                  keytip: 'SI',
                  tooltip: 'Isolate selected tray system in 3D view',
                  enabled: () => Boolean(ctx.selectedTraySystemTag),
                  run: async () => {
                    if (typeof api.isolateSelectedTraySystem === 'function') {
                      await api.isolateSelectedTraySystem();
                    } else if (dom.btnManagerIsolate) {
                      dom.btnManagerIsolate.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.systems-add',
                  label: 'Add Sel',
                  icon: 'system',
                  size: 'small',
                  keytip: 'SA',
                  tooltip: 'Add selected elements to system',
                  enabled: () => Boolean(ctx.selectedTraySystemTag),
                  run: async () => {
                    if (typeof api.addSelectionToSelectedTraySystem === 'function') {
                      await api.addSelectionToSelectedTraySystem();
                    } else if (dom.btnManagerAddSelection) {
                      dom.btnManagerAddSelection.click();
                    }
                  },
                },
                {
                  id: 'tray.systems-remove',
                  label: 'Remove Sel',
                  icon: 'tag-undo',
                  size: 'small',
                  keytip: 'SRM',
                  tooltip: 'Remove selected elements from system',
                  enabled: () => Boolean(ctx.selectedTraySystemTag),
                  run: async () => {
                    if (typeof api.removeSelectionFromSelectedTraySystem === 'function') {
                      await api.removeSelectionFromSelectedTraySystem();
                    } else if (dom.btnManagerRemoveSelection) {
                      dom.btnManagerRemoveSelection.click();
                    }
                  },
                },
                {
                  id: 'tray.systems-regen',
                  label: 'Regen Seq',
                  icon: 'regen',
                  size: 'small',
                  keytip: 'SRG',
                  tooltip: 'Regenerate sequence numbers for system',
                  enabled: () => Boolean(ctx.selectedTraySystemTag),
                  run: async () => {
                    if (typeof api.regenerateSelectedSystemSequence === 'function') {
                      await api.regenerateSelectedSystemSequence();
                    } else if (dom.btnManagerRegenerateSequence) {
                      dom.btnManagerRegenerateSequence.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.systems-rename',
                  label: 'Rename',
                  icon: 'metadata',
                  size: 'small',
                  keytip: 'SRN',
                  tooltip: 'Rename selected system',
                  enabled: () => Boolean(ctx.selectedTraySystemTag),
                  run: async () => {
                    if (typeof api.renameSelectedTraySystem === 'function') {
                      await api.renameSelectedTraySystem();
                    } else if (dom.btnManagerRename) {
                      dom.btnManagerRename.click();
                    }
                  },
                },
                {
                  id: 'tray.systems-restore',
                  label: 'Restore',
                  icon: 'restore',
                  size: 'small',
                  keytip: 'SRS',
                  tooltip: 'Restore all pending deletions',
                  run: () => {
                    if (typeof api.restoreAllPendingTrayDeletions === 'function') {
                      api.restoreAllPendingTrayDeletions();
                    } else if (dom.btnRestoreAllDeletions) {
                      dom.btnRestoreAllDeletions.click();
                    }
                  },
                },
              ],
            ],
          },
          {
            id: 'systems-export',
            label: 'Export',
            columns: [
              [
                {
                  id: 'tray.export-all',
                  label: 'Export\nAll IFC',
                  icon: 'export',
                  size: 'big',
                  keytip: 'SEA',
                  tooltip: 'Export combined IFC with edits and tags',
                  enabled: () => (ctx.loadedModels?.length ?? 0) > 0,
                  run: () => {
                    if (typeof api.exportUnifiedIfcLocal === 'function') {
                      api.exportUnifiedIfcLocal();
                    } else if (dom.btnExportAllIfc) {
                      dom.btnExportAllIfc.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.export-mapping',
                  label: 'Export Excel',
                  icon: 'export',
                  size: 'small',
                  keytip: 'SEM',
                  tooltip: 'Export canonical 11-column formatted Cable Tray Excel schedule & BIM audit (.xlsx)',
                  enabled: () => (api.getEffectiveTaggedElements?.()?.length ?? 0) > 0,
                  run: async () => {
                    if (typeof api.exportTrayScheduleExcel === 'function') {
                      await api.exportTrayScheduleExcel();
                    } else if (typeof api.exportTagMappingTable === 'function') {
                      await api.exportTagMappingTable();
                    } else if (dom.btnExportTags) {
                      dom.btnExportTags.click();
                    }
                  },
                },
                {
                  id: 'tray.export-tagged-ifc',
                  label: 'Export Tagged IFC',
                  icon: 'export',
                  size: 'small',
                  keytip: 'SET',
                  tooltip: 'Export IFC with applied tag and property assignments',
                  enabled: () =>
                    (ctx.tagAssignments?.size ?? 0) > 0 ||
                    (ctx.pendingIfcPropertyEdits?.size ?? 0) > 0 ||
                    (ctx.pendingIfcColorEdits?.size ?? 0) > 0 ||
                    (api.getAllAnnotatedElements?.()?.length ?? 0) > 0,
                  run: () => {
                    if (typeof api.exportUnifiedIfcLocal === 'function') {
                      api.exportUnifiedIfcLocal();
                    } else if (dom.btnExportTaggedIfc) {
                      dom.btnExportTaggedIfc.click();
                    }
                  },
                },
                {
                  id: 'tray.systems-continuity-clear',
                  label: 'Clear Colors',
                  icon: 'color',
                  size: 'small',
                  keytip: 'SCC',
                  tooltip: 'Clear continuity check highlight colors',
                  run: async () => {
                    if (typeof api.clearContinuityGroupHighlights === 'function') {
                      await api.clearContinuityGroupHighlights();
                    } else if (dom.btnClearContinuityColors) {
                      dom.btnClearContinuityColors.click();
                    }
                  },
                },
              ],
            ],
          },
        ],
      },

      // ─────────────────────────────────────────────────────────
      // Tab: Edit (E)
      // ─────────────────────────────────────────────────────────
      {
        id: 'edit',
        label: 'Edit',
        keytip: 'E',
        groups: [
          {
            id: 'edit-metadata',
            label: 'Metadata',
            columns: [
              [
                {
                  id: 'tray.meta-stage',
                  label: 'Stage\nMetadata',
                  icon: 'metadata',
                  size: 'big',
                  keytip: 'EMS',
                  tooltip: 'Stage metadata property changes',
                  run: () => {
                    if (typeof api.stageMetadata === 'function') {
                      api.stageMetadata();
                    } else if (dom.btnStageMetadata) {
                      dom.btnStageMetadata.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.meta-add-row',
                  label: 'Add Row',
                  icon: 'metadata',
                  size: 'small',
                  keytip: 'EMA',
                  tooltip: 'Add new metadata property row',
                  run: () => {
                    if (typeof api.addMetadataRow === 'function') {
                      api.addMetadataRow();
                    } else if (dom.btnAddMetadataRow) {
                      dom.btnAddMetadataRow.click();
                    }
                  },
                },
                {
                  id: 'tray.meta-copy-prev',
                  label: 'Copy Prev',
                  icon: 'metadata',
                  size: 'small',
                  keytip: 'EMC',
                  tooltip: 'Copy previous metadata template',
                  run: () => {
                    if (typeof api.copyPreviousMetadata === 'function') {
                      api.copyPreviousMetadata();
                    } else if (dom.btnCopyPreviousMetadata) {
                      dom.btnCopyPreviousMetadata.click();
                    }
                  },
                },
              ],
            ],
          },
          {
            id: 'edit-stage',
            label: 'Edit',
            columns: [
              [
                {
                  id: 'tray.edit-stage-prop',
                  label: 'Stage Property',
                  icon: 'metadata',
                  size: 'small',
                  keytip: 'EEP',
                  tooltip: 'Stage single property edit',
                  run: () => {
                    if (typeof api.stagePropertyEdit === 'function') {
                      api.stagePropertyEdit();
                    } else if (dom.btnStagePropertyEdit) {
                      dom.btnStagePropertyEdit.click();
                    }
                  },
                },
                {
                  id: 'tray.edit-stage-color',
                  label: 'Stage Color',
                  icon: 'color',
                  size: 'small',
                  keytip: 'EEC',
                  tooltip: 'Stage appearance color edit',
                  run: async () => {
                    if (typeof api.stageColorEdit === 'function') {
                      await api.stageColorEdit();
                    } else if (dom.btnStageColorEdit) {
                      dom.btnStageColorEdit.click();
                    }
                  },
                },
                {
                  id: 'tray.edit-clear',
                  label: 'Clear Edits',
                  icon: 'tag-undo',
                  size: 'small',
                  keytip: 'EEX',
                  tooltip: 'Clear all staged IFC edits',
                  run: () => {
                    if (typeof api.clearIfcEdits === 'function') {
                      api.clearIfcEdits();
                    } else if (dom.btnClearIfcEdits) {
                      dom.btnClearIfcEdits.click();
                    }
                  },
                },
              ],
            ],
          },
          {
            id: 'edit-export',
            label: 'Export',
            columns: [
              [
                {
                  id: 'tray.edit-export-ifc',
                  label: 'Export\nEdited IFC',
                  icon: 'export',
                  size: 'big',
                  keytip: 'EEE',
                  tooltip: 'Export edited IFC file',
                  enabled: () => (ctx.pendingIfcPropertyEdits?.size ?? 0) > 0 || (ctx.pendingIfcColorEdits?.size ?? 0) > 0 || (ctx.tagAssignments?.size ?? 0) > 0,
                  run: () => {
                    if (typeof api.exportUnifiedIfcLocal === 'function') {
                      api.exportUnifiedIfcLocal();
                    } else if (dom.btnExportEditedIfc) {
                      dom.btnExportEditedIfc.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.edit-export-elements',
                  label: 'Export\nElements',
                  icon: 'export',
                  size: 'big',
                  keytip: 'EEL',
                  tooltip: 'Export each selected element as an individual standalone .ifc file (with full IFC properties)',
                  enabled: () => {
                    const sel = api.getSelectedModelIdMap?.() || {};
                    const count = api.countModelIdMapItems?.(sel) ?? 0;
                    return count > 0 || Boolean(ctx.selectedIfcElement);
                  },
                  run: () => {
                    void api.exportSelectedElementsAsIndividualIfcs?.();
                  },
                },
              ],
            ],
          },
          {
            id: 'edit-route',
            label: 'Route',
            columns: [
              [
                {
                  id: 'tray.route-build',
                  label: 'Build\nGraph',
                  icon: 'routing',
                  size: 'big',
                  keytip: 'ERB',
                  tooltip: 'Build routing graph from geometry',
                  run: async () => {
                    if (typeof api.buildRoutingGraph === 'function') {
                      await api.buildRoutingGraph();
                    } else if (dom.btnBuildRoutingGraph) {
                      dom.btnBuildRoutingGraph.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.route-clear',
                  label: 'Clear Graph',
                  icon: 'tag-undo',
                  size: 'small',
                  keytip: 'ERC',
                  tooltip: 'Clear routing graph and overlays',
                  run: () => {
                    if (typeof api.clearRoutingGraph === 'function') {
                      api.clearRoutingGraph();
                    } else if (dom.btnClearRoutingGraph) {
                      dom.btnClearRoutingGraph.click();
                    }
                  },
                },
                {
                  id: 'tray.route-start',
                  label: 'Start Node',
                  icon: 'route-start',
                  size: 'small',
                  keytip: 'ERS',
                  tooltip: 'Set selected element as route start node',
                  run: () => {
                    if (typeof api.setRouteStart === 'function') {
                      api.setRouteStart();
                    } else if (dom.btnRouteStart) {
                      dom.btnRouteStart.click();
                    }
                  },
                },
              ],
              [
                {
                  id: 'tray.route-end',
                  label: 'End Node',
                  icon: 'route-end',
                  size: 'small',
                  keytip: 'ERE',
                  tooltip: 'Set selected element as route end node',
                  run: () => {
                    if (typeof api.setRouteEnd === 'function') {
                      api.setRouteEnd();
                    } else if (dom.btnRouteEnd) {
                      dom.btnRouteEnd.click();
                    }
                  },
                },
                {
                  id: 'tray.route-calc',
                  label: 'Calculate',
                  icon: 'routing',
                  size: 'small',
                  keytip: 'ERR',
                  tooltip: 'Calculate shortest route between nodes',
                  run: async () => {
                    if (typeof api.calculateRoute === 'function') {
                      await api.calculateRoute();
                    } else if (dom.btnCalculateRoute) {
                      dom.btnCalculateRoute.click();
                    }
                  },
                },
              ],
            ],
          },
        ],
      },
    ],

    // ─────────────────────────────────────────────────────────
    // Contextual Tab: Modify | Tray System (CT)
    // ─────────────────────────────────────────────────────────
    contextual: [
      {
        id: 'modify-tray-system',
        label: 'MODIFY | TRAY SYSTEM',
        keytip: 'CT',
        groups: [
          {
            id: 'tray-system-actions',
            label: 'Tray System Actions',
            items: [
              [
                {
                  id: 'tray.systems-highlight',
                  label: 'Highlight\nSystem',
                  icon: 'highlight',
                  size: 'big',
                  keytip: 'CTH',
                  tooltip: 'Highlight selected tray system',
                  enabled: () => Boolean(ctx.selectedTraySystemTag),
                  run: async () => {
                    if (typeof api.highlightSelectedTraySystem === 'function') {
                      await api.highlightSelectedTraySystem();
                    } else if (dom.btnManagerHighlight) {
                      dom.btnManagerHighlight.click();
                    }
                  },
                },
                {
                  id: 'tray.systems-isolate',
                  label: 'Isolate\nSystem',
                  icon: 'isolate',
                  size: 'big',
                  keytip: 'CTI',
                  tooltip: 'Isolate selected tray system in 3D view',
                  enabled: () => Boolean(ctx.selectedTraySystemTag),
                  run: async () => {
                    if (typeof api.isolateSelectedTraySystem === 'function') {
                      await api.isolateSelectedTraySystem();
                    } else if (dom.btnManagerIsolate) {
                      dom.btnManagerIsolate.click();
                    }
                  },
                },
                {
                  id: 'tray.systems-continuity',
                  label: 'Check\nContinuity',
                  icon: 'continuity',
                  size: 'big',
                  keytip: 'CTC',
                  tooltip: 'Check continuity of selected tray system',
                  enabled: () => Boolean(ctx.selectedTraySystemTag),
                  run: async () => {
                    if (typeof api.checkSelectedTraySystemContinuity === 'function') {
                      await api.checkSelectedTraySystemContinuity();
                    } else if (dom.btnManagerCheckContinuity) {
                      dom.btnManagerCheckContinuity.click();
                    }
                  },
                },
              ],
            ],
          },
        ],
      },
    ],

    // ─────────────────────────────────────────────────────────
    // Status Bar Segments
    // ─────────────────────────────────────────────────────────
    statusSegments: [
      {
        id: 'coord-mode',
        value(c) {
          const isShared = api.getCoordMode?.() === 'shared';
          return isShared ? '🌐 Shared (IFC Survey)' : '📐 Project Base Point';
        },
        run(c) {
          const current = api.getCoordMode?.() || 'project';
          const next = current === 'shared' ? 'project' : 'shared';
          api.setCoordMode?.(next);
        },
      },
      {
        id: 'selection-count',
        value: (c) => {
          const map = api.getSelectedModelIdMap?.();
          const count = map && api.countModelIdMapItems ? api.countModelIdMapItems(map) : (c.selectedIfcElement ? 1 : 0);
          return `Selection: ${count} element${count === 1 ? '' : 's'}`;
        },
      },
      {
        id: 'backend-mode',
        value: (c) => {
          const wasm = c?.trayBackends?.flags?.tagging || c?.trayBackends?.flags?.routing;
          return wasm ? 'WASM mode' : 'JS mode';
        },
      },
    ],
  };
}
