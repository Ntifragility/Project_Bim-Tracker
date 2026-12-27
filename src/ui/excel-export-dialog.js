// src/ui/excel-export-dialog.js
// Compact visibility-aware Excel Export dialog & runtime candidate/visibility bridge.
// Uses the exact same pure resolver (`resolveExcelExportSelection`) for live preview counts
// and final workbook export. Zero database or login dependency.

import { normalizeCcpTraySystemBag } from 'viewer-core';
import {
  EXPORT_SCOPES,
  EXPORT_TAG_FILTERS,
  DEFAULT_EXPORT_OPTIONS,
  resolveExcelExportSelection,
  buildTrayScheduleSnapshotRows,
} from '../tagging/excel-export-scope.js';

function getLoadedModelsSnapshotKey(ctx) {
  const models = Array.isArray(ctx?.loadedModels) ? ctx.loadedModels : [];
  return models
    .map((m) => String(m?.model?.modelId || m?.model?.uuid || m?.uuid || m?.name || '').trim())
    .sort()
    .join('|');
}

/**
 * Resolves whole-model visibility + item visibility + isolation state.
 * Fails closed (never silently exports all on a visibility error).
 */
export function buildExcelVisibilityState(ctx) {
  const vis = ctx?.engine?.visibility;
  if (!vis || typeof vis.isItemVisible !== 'function') {
    return {
      visibilityState: null,
      visibilityError: 'Viewer visibility controller is unavailable.',
    };
  }

  const visibleModelIds = new Set();
  for (const entry of ctx?.loadedModels || []) {
    const modelId = String(entry?.model?.modelId || entry?.model?.uuid || entry?.uuid || '').trim();
    if (!modelId) continue;
    const entryVisible = entry.visible !== false;
    const objectVisible = entry?.model?.object ? entry.model.object.visible !== false : true;
    if (entryVisible && objectVisible) {
      visibleModelIds.add(modelId);
    }
  }

  const iso = ctx?.engine?.isolation;
  const isoMode =
    typeof iso?.getMode === 'function'
      ? iso.getMode()
      : ctx?.isolationActive
        ? 'hard'
        : 'none';
  const isolatedMap =
    typeof iso?.getIsolatedElements === 'function'
      ? iso.getIsolatedElements()
      : ctx?.isolationActive && ctx?.lastIsolatedSelectionMap
        ? ctx.lastIsolatedSelectionMap
        : {};

  return {
    visibilityState: {
      visibleModelIds,
      isolationMode: isoMode || 'none',
      isolatedMap: isolatedMap || {},
      isItemVisible: (modelId, localId) => vis.isItemVisible(modelId, Number(localId)),
    },
    visibilityError: '',
  };
}

/**
 * Enumerates all loaded model records from `modelIndex.getRecords({ visibleOnly: false })`
 * and merges canonical CCP_TRAY_SYSTEM properties + pending edits + explicit clears.
 * Does NOT require a tag or GlobalId for eligibility.
 */
export function buildExcelExportCandidates(ctx, api) {
  const modelIndex = ctx?.engine?.modelIndex;
  const records =
    modelIndex && typeof modelIndex.getRecords === 'function'
      ? modelIndex.getRecords({ visibleOnly: false }) || []
      : [];

  const modelNameById = new Map();
  for (const entry of ctx?.loadedModels || []) {
    const mid = String(entry?.model?.modelId || entry?.model?.uuid || entry?.uuid || '').trim();
    if (mid) modelNameById.set(mid, entry.name || mid);
  }

  const out = [];
  for (const rec of records) {
    if (!rec?.modelId || rec.localId === undefined || rec.localId === null) continue;
    const modelId = String(rec.modelId);
    const localId = Number(rec.localId);
    if (!Number.isInteger(localId)) continue;

    const eff = api.getEffectiveElementRecord?.(modelId, localId) || null;
    const rawPset = rec.properties?.CCP_TRAY_SYSTEM || null;
    const bag = rawPset ? normalizeCcpTraySystemBag(rawPset).values : {};

    // Pending edits & explicit clears take precedence over indexed native CCP_TRAY_SYSTEM values.
    // Never substitute ComponentId, SystemTag, or GlobalId for a blank tag.
    const elementTag =
      eff !== null
        ? eff.delete === true
          ? ''
          : String(eff.elementTag ?? '').trim()
        : String(bag.CCP_Tag_Unico ?? '').trim();

    const pickField = (effVal, bagVal) => {
      if (eff && effVal !== undefined) return String(effVal ?? '').trim();
      return String(bagVal ?? '').trim();
    };

    out.push({
      modelId,
      localId,
      modelName: modelNameById.get(modelId) || rec.modelName || eff?.modelName || modelId,
      globalId: String(rec.globalId || eff?.globalId || ''),
      ifcClass: String(rec.ifcClass || rec.ifcClassUpper || eff?.type || ''),
      type: String(rec.ifcClass || eff?.type || ''),
      name: String(rec.name || eff?.name || ''),
      family: String(rec.family || ''),
      typeName: String(rec.type || ''),
      hasTraySystemPset: Boolean(rawPset || eff),
      delete: Boolean(eff?.delete === true),
      elementTag,
      systemTag: pickField(eff?.systemTag, bag.SystemTag),
      plano: pickField(eff?.plano, bag.Plano),
      rev: pickField(eff?.rev, bag.Rev),
      subTipo: pickField(eff?.subTipo, bag.SubTipo),
      escAcc: pickField(eff?.escAcc, bag.EscAcc),
      tension: pickField(eff?.tension, bag.Tension),
      tipoMaterial: pickField(eff?.tipoMaterial, bag.TipoMaterial),
      width: rec.width ?? '',
      length: rec.length ?? '',
    });
  }
  return out;
}

/**
 * Evaluates current export selection state using the pure shared resolver.
 */
export function evaluateExcelExportState(ctx, api, options = {}) {
  const indexing = Boolean(ctx?.engine?.modelIndex?.getStatus?.()?.indexing);
  const { visibilityState, visibilityError } = buildExcelVisibilityState(ctx);
  const selectedModelIdMap = api.getSelectedModelIdMap?.() || {};
  const candidates = buildExcelExportCandidates(ctx, api);
  return resolveExcelExportSelection(candidates, options, {
    indexing,
    visibilityState,
    visibilityError,
    selectedModelIdMap,
  });
}

/**
 * Executes an export from a frozen resolved selection snapshot.
 * Freezes identities & effective values before async dimension reads,
 * aborts cleanly on model unload, and never alters selection or visibility.
 */
export async function executeFrozenExcelExport(
  ctx,
  api,
  resolvedSelection,
  {
    customDictRules = [],
    onProgress = null,
    returnBytes = false,
  } = {},
) {
  if (!resolvedSelection?.canExport || !resolvedSelection.items?.length) {
    return {
      ok: false,
      reason: resolvedSelection?.indexing ? 'indexing' : 'empty',
      error: resolvedSelection?.disabledReason || 'No matching elements to export.',
    };
  }

  // Freeze identities and effective values BEFORE any asynchronous dimension reads
  const frozenItems = resolvedSelection.items.map((item) => ({ ...item }));
  const initialModelsKey = getLoadedModelsSnapshotKey(ctx);

  onProgress?.(`Reading dimensions for ${frozenItems.length} element${frozenItems.length === 1 ? '' : 's'}...`);

  const dimensionsByKey = new Map();
  for (let i = 0; i < frozenItems.length; i += 1) {
    if (getLoadedModelsSnapshotKey(ctx) !== initialModelsKey) {
      return {
        ok: false,
        reason: 'model-unloaded',
        error: 'Export aborted because loaded models changed during dimension reading.',
      };
    }
    const item = frozenItems[i];
    const dims = (await api.readElementDimensions?.(item)) || { Width: item.width ?? '', Length: item.length ?? '' };
    dimensionsByKey.set(item.key, {
      Width: dims?.Width ?? '',
      Length: dims?.Length ?? '',
    });
  }

  // Final check before writing workbook
  if (getLoadedModelsSnapshotKey(ctx) !== initialModelsKey) {
    return {
      ok: false,
      reason: 'model-unloaded',
      error: 'Export aborted because loaded models changed before workbook generation.',
    };
  }

  const snapshot = buildTrayScheduleSnapshotRows(frozenItems, dimensionsByKey, { customDictRules });
  const baseName = String(ctx.loadedModels?.[0]?.name || 'Bandejas').replace(/\.(ifc|frag)$/i, '');
  const scopeSuffix =
    resolvedSelection.scope === EXPORT_SCOPES.VISIBLE
      ? 'Visible'
      : resolvedSelection.scope === EXPORT_SCOPES.SELECTED
        ? 'Selected'
        : 'All';
  const fileName = `${baseName}_${scopeSuffix}.xlsx`;

  const excelIo = await import('excel-io');
  if (returnBytes) {
    const bytes = excelIo.exportTrayScheduleExcelBytes(snapshot.mainRows, snapshot.detailRows);
    return {
      ok: true,
      fileName,
      bytes,
      rowCount: snapshot.mainRows.length,
      warnings: snapshot.warnings,
      mainRows: snapshot.mainRows,
      detailRows: snapshot.detailRows,
    };
  }

  excelIo.exportTrayScheduleExcel(snapshot.mainRows, snapshot.detailRows, fileName);
  return {
    ok: true,
    fileName,
    rowCount: snapshot.mainRows.length,
    warnings: snapshot.warnings,
  };
}

/**
 * Initializes the single shared compact Export Excel dialog for Cable Tray.
 */
export function initExcelExportDialog(ctx, api, { getCustomDictRules = () => [], onStatus = null } = {}) {
  let backdrop = null;
  let isOpen = false;
  let isExporting = false;
  let selectedScope = DEFAULT_EXPORT_OPTIONS.scope;
  let selectedTagStatus = DEFAULT_EXPORT_OPTIONS.tagStatus;
  let lastPreviewSignature = '';
  let lastEvaluated = null;
  let unsubscribers = [];

  // DOM refs
  let scopeInputs = {};
  let scopeCountEls = {};
  let selectedHiddenBadge = null;
  let tagInputs = {};
  let tagCountEls = {};
  let noticeEl = null;
  let btnCancel = null;
  let btnExport = null;

  function disposeListeners() {
    for (const unsub of unsubscribers) {
      try {
        unsub();
      } catch {
        /* noop */
      }
    }
    unsubscribers = [];
  }

  function refreshPreview({ preserveNotice = false } = {}) {
    if (!isOpen || !backdrop) return null;
    const state = evaluateExcelExportState(ctx, api, {
      scope: selectedScope,
      tagStatus: selectedTagStatus,
    });
    lastEvaluated = state;
    lastPreviewSignature = state.signature;

    const byScope = state.counts.byScope;
    const tagKey = selectedTagStatus;
    scopeCountEls.visible.textContent = `(${byScope.visible[tagKey]})`;
    scopeCountEls.selected.textContent = `(${byScope.selected[tagKey]})`;
    scopeCountEls.all.textContent = `(${byScope.all[tagKey]})`;

    if (state.counts.selectedHiddenCount > 0) {
      selectedHiddenBadge.textContent = `${state.counts.selectedHiddenCount} hidden`;
      selectedHiddenBadge.style.display = 'inline-block';
    } else {
      selectedHiddenBadge.style.display = 'none';
    }

    const activeScopeCounts = byScope[selectedScope] || byScope.visible;
    tagCountEls.all.textContent = `(${activeScopeCounts.all})`;
    tagCountEls.tagged.textContent = `(${activeScopeCounts.tagged})`;
    tagCountEls.untagged.textContent = `(${activeScopeCounts.untagged})`;

    for (const [k, inp] of Object.entries(scopeInputs)) inp.checked = k === selectedScope;
    for (const [k, inp] of Object.entries(tagInputs)) inp.checked = k === selectedTagStatus;

    btnExport.disabled = isExporting || !state.canExport;
    btnExport.textContent = isExporting
      ? 'Exporting...'
      : `Export (${state.counts.matchedCount})`;
    btnExport.style.opacity = btnExport.disabled ? '0.5' : '1';
    btnExport.style.cursor = btnExport.disabled ? 'not-allowed' : 'pointer';

    if (!preserveNotice) {
      if (state.disabledReason) {
        noticeEl.textContent = state.disabledReason;
        noticeEl.dataset.tone = state.visibilityError ? 'error' : 'warning';
        noticeEl.style.display = 'block';
      } else if (selectedScope === EXPORT_SCOPES.SELECTED && state.counts.selectedHiddenCount > 0) {
        noticeEl.textContent = `Selection includes ${state.counts.selectedHiddenCount} hidden element${state.counts.selectedHiddenCount === 1 ? '' : 's'} that will be exported.`;
        noticeEl.dataset.tone = 'info';
        noticeEl.style.display = 'block';
      } else {
        noticeEl.textContent = '';
        noticeEl.style.display = 'none';
      }
    }
    return state;
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    disposeListeners();
    if (backdrop) backdrop.style.display = 'none';
  }

  function ensureDom() {
    if (backdrop || typeof document === 'undefined') return;

    backdrop = document.createElement('div');
    backdrop.id = 'tray-excel-export-dialog';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Export Excel');
    backdrop.style.cssText =
      'position:fixed;inset:0;z-index:270;display:none;align-items:center;justify-content:center;' +
      'background:rgba(15,23,42,0.52);font:12px/1.4 "Segoe UI",system-ui,-apple-system,sans-serif;';

    for (const ev of ['pointerdown', 'pointerup', 'click', 'dblclick', 'wheel', 'contextmenu']) {
      backdrop.addEventListener(ev, (e) => e.stopPropagation());
    }
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !isExporting) close();
    });

    const isDark = () =>
      document.documentElement.dataset.theme === 'dark' ||
      document.body.classList.contains('dark-theme');

    const panel = document.createElement('div');
    panel.className = 'tray-excel-export-card';
    panel.style.cssText =
      'width:min(360px,calc(100vw - 24px));border-radius:4px;padding:14px 16px;' +
      'display:flex;flex-direction:column;gap:12px;box-shadow:0 12px 32px rgba(0,0,0,0.35);';

    const applyTheme = () => {
      const dark = isDark();
      panel.style.background = dark ? '#1e242c' : '#ffffff';
      panel.style.color = dark ? '#e6edf3' : '#20252b';
      panel.style.border = `1px solid ${dark ? '#38424f' : '#c7ccd2'}`;
    };
    panel._applyTheme = applyTheme;
    applyTheme();

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
    const title = document.createElement('div');
    title.textContent = 'Export Excel (.xlsx)';
    title.style.cssText = 'font-size:13px;font-weight:700;';
    const btnX = document.createElement('button');
    btnX.type = 'button';
    btnX.textContent = '×';
    btnX.setAttribute('aria-label', 'Close');
    btnX.style.cssText =
      'background:transparent;color:inherit;border:none;font-size:16px;line-height:1;cursor:pointer;padding:2px 6px;';
    btnX.addEventListener('click', () => {
      if (!isExporting) close();
    });
    header.append(title, btnX);

    const makeSection = (heading) => {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;flex-direction:column;gap:5px;';
      const lbl = document.createElement('div');
      lbl.textContent = heading;
      lbl.style.cssText = 'font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;opacity:0.75;';
      wrap.appendChild(lbl);
      return wrap;
    };

    const makeRadioRow = (groupName, value, labelText, onChange) => {
      const row = document.createElement('label');
      row.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 2px;cursor:pointer;';
      const left = document.createElement('span');
      left.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
      const inp = document.createElement('input');
      inp.type = 'radio';
      inp.name = groupName;
      inp.value = value;
      inp.addEventListener('change', () => {
        if (inp.checked) onChange(value);
      });
      const txt = document.createElement('span');
      txt.textContent = labelText;
      left.append(inp, txt);

      const right = document.createElement('span');
      right.style.cssText = 'display:inline-flex;align-items:center;gap:6px;font-variant-numeric:tabular-nums;';
      const countEl = document.createElement('span');
      countEl.style.cssText = 'font-weight:600;opacity:0.85;';
      right.appendChild(countEl);

      row.append(left, right);
      return { row, inp, countEl, right };
    };

    const scopeSection = makeSection('Scope');
    const visRow = makeRadioRow('tray-export-scope', EXPORT_SCOPES.VISIBLE, 'Visible elements', (v) => {
      selectedScope = v;
      refreshPreview();
    });
    const selRow = makeRadioRow('tray-export-scope', EXPORT_SCOPES.SELECTED, 'Selected elements', (v) => {
      selectedScope = v;
      refreshPreview();
    });
    selectedHiddenBadge = document.createElement('span');
    selectedHiddenBadge.style.cssText =
      'display:none;font-size:10px;font-weight:600;padding:1px 5px;border-radius:3px;' +
      'background:rgba(180,83,9,0.18);color:#d97706;';
    selRow.right.prepend(selectedHiddenBadge);

    const allRow = makeRadioRow('tray-export-scope', EXPORT_SCOPES.ALL, 'All loaded elements', (v) => {
      selectedScope = v;
      refreshPreview();
    });
    scopeInputs = { visible: visRow.inp, selected: selRow.inp, all: allRow.inp };
    scopeCountEls = { visible: visRow.countEl, selected: selRow.countEl, all: allRow.countEl };
    scopeSection.append(visRow.row, selRow.row, allRow.row);

    const tagSection = makeSection('Tag status');
    const tagAllRow = makeRadioRow('tray-export-tag', EXPORT_TAG_FILTERS.ALL, 'All', (v) => {
      selectedTagStatus = v;
      refreshPreview();
    });
    const tagOnlyRow = makeRadioRow('tray-export-tag', EXPORT_TAG_FILTERS.TAGGED, 'Tagged only', (v) => {
      selectedTagStatus = v;
      refreshPreview();
    });
    const untagOnlyRow = makeRadioRow('tray-export-tag', EXPORT_TAG_FILTERS.UNTAGGED, 'Untagged only', (v) => {
      selectedTagStatus = v;
      refreshPreview();
    });
    tagInputs = { all: tagAllRow.inp, tagged: tagOnlyRow.inp, untagged: untagOnlyRow.inp };
    tagCountEls = { all: tagAllRow.countEl, tagged: tagOnlyRow.countEl, untagged: untagOnlyRow.countEl };
    tagSection.append(tagAllRow.row, tagOnlyRow.row, untagOnlyRow.row);

    noticeEl = document.createElement('div');
    noticeEl.setAttribute('role', 'status');
    noticeEl.style.cssText =
      'display:none;font-size:11px;padding:6px 8px;border-radius:3px;' +
      'background:rgba(2,132,199,0.12);border:1px solid rgba(2,132,199,0.35);';

    const footer = document.createElement('div');
    footer.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;padding-top:4px;';

    btnCancel = document.createElement('button');
    btnCancel.type = 'button';
    btnCancel.textContent = 'Cancel';
    btnCancel.style.cssText =
      'padding:5px 12px;border-radius:3px;border:1px solid #94a3b8;background:transparent;color:inherit;cursor:pointer;font-size:12px;';
    btnCancel.addEventListener('click', () => {
      if (!isExporting) close();
    });

    btnExport = document.createElement('button');
    btnExport.type = 'button';
    btnExport.textContent = 'Export';
    btnExport.style.cssText =
      'padding:5px 14px;border-radius:3px;border:none;background:#0284c7;color:#ffffff;font-weight:600;cursor:pointer;font-size:12px;';
    btnExport.addEventListener('click', () => {
      void confirmExport();
    });

    footer.append(btnCancel, btnExport);
    panel.append(header, scopeSection, tagSection, noticeEl, footer);
    backdrop.appendChild(panel);
    (document.getElementById('app') || document.body).appendChild(backdrop);
  }

  async function confirmExport() {
    if (isExporting) return { ok: false, reason: 'busy' };

    // Re-evaluate right before confirming; if scope/items changed since preview, refresh and ask to reconfirm
    const current = evaluateExcelExportState(ctx, api, {
      scope: selectedScope,
      tagStatus: selectedTagStatus,
    });
    if (lastPreviewSignature && current.signature !== lastPreviewSignature) {
      lastEvaluated = current;
      lastPreviewSignature = current.signature;
      refreshPreview({ preserveNotice: true });
      noticeEl.textContent =
        'Scope, selection, or edits changed since preview — counts updated. Click Export again to confirm.';
      noticeEl.style.display = 'block';
      return { ok: false, reason: 'reconfirm-required' };
    }

    if (!current.canExport) {
      refreshPreview();
      return { ok: false, reason: 'disabled', error: current.disabledReason };
    }

    isExporting = true;
    btnCancel.disabled = true;
    refreshPreview({ preserveNotice: true });
    try {
      const result = await executeFrozenExcelExport(ctx, api, current, {
        customDictRules: getCustomDictRules(),
        onProgress: (msg) => {
          noticeEl.textContent = msg;
          noticeEl.style.display = 'block';
          onStatus?.(msg, 'info');
        },
      });
      if (!result.ok) {
        noticeEl.textContent = result.error || 'Export failed.';
        noticeEl.style.display = 'block';
        onStatus?.(result.error || 'Export failed.', 'warning');
        return result;
      }

      const warnSuffix = result.warnings.length > 0 ? ` (Warnings: ${result.warnings.join('; ')})` : '';
      const msg = `Exported ${result.rowCount} row${result.rowCount === 1 ? '' : 's'} to ${result.fileName}.${warnSuffix}`;
      onStatus?.(msg, result.warnings.length > 0 ? 'warning' : 'success');
      close();
      return result;
    } catch (err) {
      const msg = `Excel export failed: ${err?.message || err}`;
      noticeEl.textContent = msg;
      noticeEl.style.display = 'block';
      onStatus?.(msg, 'warning');
      return { ok: false, reason: 'error', error: msg };
    } finally {
      isExporting = false;
      if (btnCancel) btnCancel.disabled = false;
      if (isOpen) refreshPreview({ preserveNotice: true });
    }
  }

  function open({ scope = DEFAULT_EXPORT_OPTIONS.scope, tagStatus = DEFAULT_EXPORT_OPTIONS.tagStatus } = {}) {
    ensureDom();
    if (!backdrop) return null;
    selectedScope = Object.values(EXPORT_SCOPES).includes(scope) ? scope : DEFAULT_EXPORT_OPTIONS.scope;
    selectedTagStatus = Object.values(EXPORT_TAG_FILTERS).includes(tagStatus)
      ? tagStatus
      : DEFAULT_EXPORT_OPTIONS.tagStatus;

    isOpen = true;
    const card = backdrop.querySelector('.tray-excel-export-card');
    card?._applyTheme?.();
    backdrop.style.display = 'flex';

    disposeListeners();
    const onLiveChange = () => {
      if (!isExporting) refreshPreview();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !isExporting) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    unsubscribers.push(() => window.removeEventListener('keydown', onKeyDown, true));

    if (typeof ctx?.engine?.visibility?.onStateChange === 'function') {
      unsubscribers.push(ctx.engine.visibility.onStateChange(onLiveChange));
    }
    if (typeof ctx?.engine?.modelIndex?.onStatusChange === 'function') {
      unsubscribers.push(ctx.engine.modelIndex.onStatusChange(onLiveChange));
    }
    const selEvents = ctx?.highlighter?.events?.select;
    if (selEvents?.onHighlight?.add) {
      selEvents.onHighlight.add(onLiveChange);
      unsubscribers.push(() => selEvents.onHighlight.remove?.(onLiveChange));
    }
    if (selEvents?.onClear?.add) {
      selEvents.onClear.add(onLiveChange);
      unsubscribers.push(() => selEvents.onClear.remove?.(onLiveChange));
    }

    const state = refreshPreview();
    (btnExport.disabled ? btnCancel : btnExport)?.focus?.();
    return state;
  }

  return {
    open,
    close,
    confirmExport,
    refreshPreview,
    isOpen: () => isOpen,
    getState: () => lastEvaluated,
  };
}
