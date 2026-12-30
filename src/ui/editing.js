// Safe IFC editing for the tray viewer.
//
// Owns the metadata row builder, staged property/color edits and the unified
// export (delegating to `src/ui/unified-export.js`). Extracted verbatim from
// `src/main.js` (behaviour unchanged per R1); assignment lookups arrive
// through the shared `api` object.

import { exportUnifiedIfc as runUnifiedExport, exportUnifiedIfcAsync } from './unified-export.js';
import { ifcEditElementKey, normalizeHexColor } from './helpers.js';
import { validatePropertyEdit, validateColorEdit } from './safe-editor-panel.js';

/**
 * @param {object} ctx app context (`src/ui/context.js`)
 * @param {object} dom DOM handles (`src/ui/dom.js`)
 * @param {object} api shared runtime API (populated by feature modules)
 */
export function initEditing(ctx, dom, api) {
  const METADATA_TYPES = [
    ['IFCLABEL', 'Label'],
    ['IFCTEXT', 'Text'],
    ['IFCIDENTIFIER', 'Identifier'],
    ['IFCINTEGER', 'Integer'],
    ['IFCREAL', 'Decimal'],
    ['IFCBOOLEAN', 'Boolean'],
    ['IFCDATE', 'Date'],
    ['IFCDATETIME', 'Date & Time'],
  ];

  function createMetadataRow(initial = {}) {
    const row = document.createElement('div');
    row.className = 'metadata-row';
    const property = document.createElement('input');
    property.type = 'text';
    property.className = 'metadata-property';
    property.placeholder = 'WBS';
    property.value = initial.property || '';
    property.setAttribute('aria-label', 'Metadata property name');
    const type = document.createElement('select');
    type.className = 'metadata-type';
    type.setAttribute('aria-label', 'Metadata IFC data type');
    for (const [value, label] of METADATA_TYPES) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.selected = value === (initial.valueType || 'IFCLABEL');
      type.appendChild(option);
    }
    const value = document.createElement('input');
    value.type = 'text';
    value.className = 'metadata-value';
    value.placeholder = 'Value';
    value.value = initial.value ?? '';
    value.setAttribute('aria-label', 'Metadata value');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'metadata-row-remove';
    remove.textContent = '×';
    remove.title = 'Remove metadata row';
    remove.setAttribute('aria-label', 'Remove metadata row');
    remove.addEventListener('click', () => {
      row.remove();
      if (!dom.metadataRows.children.length) createMetadataRow();
    });
    row.append(property, type, value, remove);
    dom.metadataRows.appendChild(row);
    return row;
  }

  function readMetadataRows() {
    return Array.from(dom.metadataRows.querySelectorAll('.metadata-row')).map((row) => ({
      property: row.querySelector('.metadata-property').value.trim(),
      valueType: row.querySelector('.metadata-type').value,
      value: row.querySelector('.metadata-value').value,
    })).filter((item) => item.property || item.value);
  }

  function replaceMetadataRows(rows) {
    dom.metadataRows.innerHTML = '';
    for (const row of rows) createMetadataRow(row);
    if (!dom.metadataRows.children.length) createMetadataRow();
  }

  function renderPendingIfcEdits(message = '') {
    const propertyEdits = Array.from(ctx.pendingIfcPropertyEdits.values());
    const colorEdits = Array.from(ctx.pendingIfcColorEdits.values());
    const total = propertyEdits.length + colorEdits.length;
    dom.ifcEditCount.textContent = `${total} pending`;
    dom.btnClearIfcEdits.disabled = total === 0;
    dom.btnExportEditedIfc.disabled = total === 0;
    dom.ifcEditStatus.textContent = message || (total
      ? 'Changes are staged only. Export creates a new IFC.'
      : 'Select an element to begin.');
    dom.ifcEditPendingList.innerHTML = '';

    const appendItem = (edit, key, collection, label) => {
      const row = document.createElement('div');
      row.className = 'ifc-edit-pending-item';
      const text = document.createElement('span');
      text.textContent = `#${edit.localId} · ${label}`;
      text.title = text.textContent;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        collection.delete(key);
        renderPendingIfcEdits('Pending edit removed.');
        api.sessionAutosave?.scheduleSave?.();
      });
      row.append(text, remove);
      dom.ifcEditPendingList.appendChild(row);
    };
    for (const [key, edit] of ctx.pendingIfcPropertyEdits) {
      appendItem(edit, key, ctx.pendingIfcPropertyEdits, `${edit.propertySet}.${edit.property} → ${edit.value}`);
    }
    for (const [key, edit] of ctx.pendingIfcColorEdits) {
      appendItem(edit, key, ctx.pendingIfcColorEdits, `${edit.color.toUpperCase()} · ${Math.round(edit.transparency * 100)}% transparent`);
    }
  }

  function stageColorForSelection(color, transparency = 0) {
    const selection = api.getSelectedModelIdMap();
    let staged = 0;
    for (const [modelId, ids] of Object.entries(selection)) {
      for (const localId of ids) {
        const key = ifcEditElementKey(modelId, localId);
        ctx.pendingIfcColorEdits.set(key, {
          modelId,
          localId: Number(localId),
          color,
          transparency,
        });
        staged += 1;
      }
    }
    if (staged) {
      renderPendingIfcEdits(`Staged persistent color for ${staged} element${staged === 1 ? '' : 's'}.`);
      api.sessionAutosave?.scheduleSave?.();
    }
    return staged;
  }

  let exportAbortController = null;
  let exportProgressBar = null;

  function hideExportProgress() {
    if (exportProgressBar) {
      exportProgressBar.remove();
      exportProgressBar = null;
    }
  }

  function showExportProgress(text, percent = 0, onCancel = null) {
    if (typeof document === 'undefined') return;
    if (!exportProgressBar) {
      const bar = document.createElement('div');
      bar.id = 'tray-ifc-export-progress';
      bar.setAttribute('role', 'status');
      bar.style.cssText =
        'position:fixed;right:16px;bottom:56px;z-index:265;display:flex;align-items:center;gap:10px;' +
        'background:rgba(15,23,42,0.96);color:#f8fafc;border:1px solid #38bdf8;border-radius:6px;' +
        'padding:8px 12px;font:12px/1.3 system-ui,-apple-system,sans-serif;box-shadow:0 10px 26px rgba(0,0,0,0.45);';
      for (const ev of ['pointerdown', 'pointerup', 'click']) {
        bar.addEventListener(ev, (e) => e.stopPropagation());
      }
      const label = document.createElement('span');
      label.className = 'tray-export-progress-label';
      const pct = document.createElement('span');
      pct.className = 'tray-export-progress-pct';
      pct.style.cssText = 'font-variant-numeric:tabular-nums;color:#38bdf8;font-weight:700;';
      const btnCancel = document.createElement('button');
      btnCancel.type = 'button';
      btnCancel.textContent = 'Cancel';
      btnCancel.style.cssText =
        'background:#1e293b;color:#fca5a5;border:1px solid #7f1d1d;border-radius:4px;' +
        'padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer;';
      btnCancel.addEventListener('click', () => onCancel?.());
      bar.append(label, pct, btnCancel);
      (document.getElementById('app') || document.body).appendChild(bar);
      exportProgressBar = bar;
    }
    const labelEl = exportProgressBar.querySelector('.tray-export-progress-label');
    const pctEl = exportProgressBar.querySelector('.tray-export-progress-pct');
    if (labelEl) labelEl.textContent = text;
    if (pctEl) pctEl.textContent = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
  }

  // Local export wrapper: validates (Excel warnings never block), snapshots edits,
  // runs single-pass Worker export with progress + cancellation + partial-output confirmation.
  async function exportUnifiedIfcLocal() {
    if (exportAbortController) return;
    if (ctx.loadedModels.length === 0) {
      alert('No loaded IFC models to export.');
      return;
    }

    // Commit any typed but unapplied edits in the Left Properties Palette before snapshotting
    api.propertiesPalette?.flushPendingChanges?.();

    const taggedCount = (api.getEffectiveTaggedElements?.() || []).length;
    const validation = taggedCount > 0
      ? (api.runTagValidation?.({ open: false }) || { valid: true, counts: { errors: 0, warnings: 0 } })
      : { valid: true, counts: { errors: 0, warnings: 0 } };
    if (taggedCount > 0 && !validation.valid) {
      const msg = `Export blocked: resolve ${validation.counts.errors} tag validation error${validation.counts.errors === 1 ? '' : 's'} in Tag Validation.`;
      api.updateTagAssignmentUi?.(msg, 'warning');
      api.runTagValidation?.();
      return;
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    exportAbortController = controller;
    showExportProgress('Exporting IFC…', 0, () => controller?.abort());

    try {
      const result = await exportUnifiedIfcAsync({
        loadedModels: ctx.loadedModels,
        pendingIfcPropertyEdits: ctx.pendingIfcPropertyEdits,
        pendingIfcColorEdits: ctx.pendingIfcColorEdits,
        tagAssignments: ctx.tagAssignments,
        signal: controller?.signal || null,
        onProgress: ({ modelName, stage, percent }) => {
          showExportProgress(`Exporting ${modelName || 'IFC'} (${stage})…`, percent, () => controller?.abort());
        },
        confirmPartialDownload: async ({ skippedCount, appliedEditsCount, appliedTagsCount }) => {
          const appliedTotal = appliedEditsCount + appliedTagsCount;
          if (typeof globalThis.window?.confirm === 'function') {
            return globalThis.window.confirm(
              `IFC export applied ${appliedTotal} change(s), but ${skippedCount} change(s) were skipped. Download partial IFC output?`,
            );
          }
          return true;
        },
      });

      if (result.partialDeclined) {
        const msg = `Export cancelled by user (${result.skippedCount} skipped change(s) not downloaded).`;
        renderPendingIfcEdits(msg);
        api.updateTagAssignmentUi?.(msg, 'warning');
        return;
      }

      if (result.exportedModels === 0) {
        const msg = 'No staged property edits, colors, or tag assignments to export.';
        renderPendingIfcEdits(msg);
        api.updateTagAssignmentUi?.(msg, 'warning');
        alert(msg);
        return;
      }

      const details = [];
      if (result.appliedEditsCount > 0) details.push(`${result.appliedEditsCount} property/color edit(s)`);
      if (result.appliedTagsCount > 0) details.push(`${result.appliedTagsCount} tag assignment(s)`);
      const warnSuffix = validation.counts?.warnings > 0 ? ` (${validation.counts.warnings} Excel warning(s) ignored)` : '';
      const summaryMsg = `Successfully exported ${details.join(' and ')} across ${result.exportedModels} IFC file(s)${result.skippedCount ? ` (${result.skippedCount} skipped)` : ''}${warnSuffix}.`;

      renderPendingIfcEdits(summaryMsg);
      api.updateTagAssignmentUi?.(summaryMsg, result.skippedCount ? 'warning' : 'success');
    } catch (err) {
      if (err?.cancelled || err?.code === 'CANCELLED') {
        const msg = 'IFC export cancelled.';
        renderPendingIfcEdits(msg);
        api.updateTagAssignmentUi?.(msg, 'warning');
      } else {
        const msg = `IFC export failed: ${err?.message || err}`;
        renderPendingIfcEdits(msg);
        api.updateTagAssignmentUi?.(msg, 'warning');
      }
    } finally {
      exportAbortController = null;
      hideExportProgress();
    }
  }

  function wireEditingControls() {
    replaceMetadataRows([
      { property: 'WBS', valueType: 'IFCIDENTIFIER', value: '' },
      { property: 'SOP', valueType: 'IFCIDENTIFIER', value: '' },
    ]);

    dom.btnAddMetadataRow?.addEventListener('click', () => {
      createMetadataRow();
      dom.metadataRows.querySelector('.metadata-row:last-child .metadata-property')?.focus();
    });

    dom.btnCopyPreviousMetadata?.addEventListener('click', () => {
      if (!ctx.lastMetadataTemplate) return;
      dom.metadataPset.value = ctx.lastMetadataTemplate.propertySet;
      replaceMetadataRows(ctx.lastMetadataTemplate.rows);
      renderPendingIfcEdits(`Copied the previous metadata template for element #${ctx.selectedIfcElement?.localId || '-'}.`);
    });

    dom.btnStageMetadata?.addEventListener('click', () => {
      const targetElements = (ctx.multiSelectionElements.length >= 2 && ctx.multiSelectionIndex === -1)
        ? ctx.multiSelectionElements
        : (ctx.multiSelectionIndex >= 0 && ctx.multiSelectionElements[ctx.multiSelectionIndex])
          ? [ctx.multiSelectionElements[ctx.multiSelectionIndex]]
          : ctx.selectedIfcElement ? [ctx.selectedIfcElement] : [];

      if (!targetElements.length) {
        renderPendingIfcEdits('Select at least one IFC element before staging metadata.');
        return;
      }
      const propertySet = dom.metadataPset.value.trim();
      const safePanel = api.safeEditor;
      const rows = readMetadataRows();
      if (!rows.length) {
        renderPendingIfcEdits('Add at least one metadata property and value.');
        return;
      }
      const invalid = rows.find((row) => !row.property || row.value === '');
      if (invalid) {
        renderPendingIfcEdits('Every metadata row requires both a property name and value.');
        return;
      }
      // Route through the safe-editor validators when bound (7.4 wiring):
      // whitelist + typed-value rejections explain why, never silently drop.
      if (safePanel) {
        for (const elem of targetElements) {
          for (const row of rows) {
            const verdict = validatePropertyEdit({ propertySet, property: row.property, value: row.value, valueType: row.valueType });
            if (!verdict.ok) {
              renderPendingIfcEdits(`Not staged: ${verdict.message}`);
              return;
            }
          }
        }
      } else if (!/^(?:BIM_TRACKER_EDIT|COSAPI_[A-Z0-9_]+)$/i.test(propertySet)) {
        renderPendingIfcEdits('Use BIM_TRACKER_EDIT or a COSAPI_ prefixed property-set name.');
        return;
      }

      let stagedEditsCount = 0;
      for (const elem of targetElements) {
        const modelId = elem.modelId;
        const localId = Number(elem.localId);
        for (const row of rows) {
          const key = `${ifcEditElementKey(modelId, localId)}:${propertySet.toLowerCase()}:${row.property.toLowerCase()}`;
          ctx.pendingIfcPropertyEdits.set(key, {
            modelId,
            localId,
            propertySet,
            property: row.property,
            value: row.value,
            valueType: row.valueType,
          });
          stagedEditsCount += 1;
        }
      }

      ctx.lastMetadataTemplate = {
        propertySet,
        rows: rows.map((row) => ({ ...row })),
      };
      dom.btnCopyPreviousMetadata.disabled = false;

      const countLabel = targetElements.length > 1
        ? `${rows.length} metadata property value(s) across ${targetElements.length} elements (${stagedEditsCount} total edits)`
        : `${rows.length} metadata value(s) for element #${targetElements[0].localId}`;
      renderPendingIfcEdits(`Staged ${countLabel}.`);
    });

    dom.btnStagePropertyEdit?.addEventListener('click', () => {
      const targetElements = (ctx.multiSelectionElements.length >= 2 && ctx.multiSelectionIndex === -1)
        ? ctx.multiSelectionElements
        : (ctx.multiSelectionIndex >= 0 && ctx.multiSelectionElements[ctx.multiSelectionIndex])
          ? [ctx.multiSelectionElements[ctx.multiSelectionIndex]]
          : ctx.selectedIfcElement ? [ctx.selectedIfcElement] : [];

      if (!targetElements.length) {
        renderPendingIfcEdits('Select at least one IFC element before staging a property change.');
        return;
      }
      const propertySet = dom.ifcEditPset.value.trim();
      const property = dom.ifcEditProperty.value.trim();
      const value = dom.ifcEditValue.value;
      if (!propertySet || !property) {
        renderPendingIfcEdits('Property set and property name are required.');
        return;
      }
      // Same safe-editor gate for single-property staging.
      if (api.safeEditor) {
        const verdict = validatePropertyEdit({ propertySet, property, value, valueType: 'IFCLABEL' });
        if (!verdict.ok) {
          renderPendingIfcEdits(`Not staged: ${verdict.message}${verdict.warning ? ` (${verdict.warning})` : ''}`);
          return;
        }
      }

      for (const elem of targetElements) {
        const modelId = elem.modelId;
        const localId = Number(elem.localId);
        const key = `${ifcEditElementKey(modelId, localId)}:${propertySet.toLowerCase()}:${property.toLowerCase()}`;
        ctx.pendingIfcPropertyEdits.set(key, { modelId, localId, propertySet, property, value });
      }

      const countLabel = targetElements.length > 1
        ? `${propertySet}.${property} across ${targetElements.length} elements`
        : `${propertySet}.${property} for element #${targetElements[0].localId}`;
      renderPendingIfcEdits(`Staged ${countLabel}.`);
    });

    dom.btnStageColorEdit?.addEventListener('click', async () => {
      const color = normalizeHexColor(dom.ifcEditColor.value);
      if (!color) {
        renderPendingIfcEdits('Choose a valid RGB color.');
        return;
      }
      if (api.safeEditor) {
        const verdict = validateColorEdit({ color });
        if (!verdict.ok) {
          renderPendingIfcEdits(`Not staged: ${verdict.message}`);
          return;
        }
      }
      ctx.selectedAppearanceColor = color;
      dom.contextSelectionColor.value = color;
      dom.contextColorHex.value = color.toUpperCase();
      await api.applyAppearanceColorToCurrentSelection();
    });

    dom.btnClearIfcEdits?.addEventListener('click', () => {
      ctx.pendingIfcPropertyEdits.clear();
      ctx.pendingIfcColorEdits.clear();
      renderPendingIfcEdits('All pending IFC edits cleared.');
    });

    if (dom.btnExportAllIfc) {
      dom.btnExportAllIfc.addEventListener('click', exportUnifiedIfcLocal);
    }
    if (dom.btnExportEditedIfc) {
      dom.btnExportEditedIfc.addEventListener('click', exportUnifiedIfcLocal);
    }
    if (dom.btnExportTaggedIfc) {
      dom.btnExportTaggedIfc.addEventListener('click', exportUnifiedIfcLocal);
    }
  }

  api.renderPendingIfcEdits = renderPendingIfcEdits;
  api.stageColorForSelection = stageColorForSelection;
  api.exportUnifiedIfcLocal = exportUnifiedIfcLocal;

  return {
    createMetadataRow,
    readMetadataRows,
    replaceMetadataRows,
    renderPendingIfcEdits,
    stageColorForSelection,
    wireEditingControls,
  };
}
