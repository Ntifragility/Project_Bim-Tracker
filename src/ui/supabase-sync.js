import { dimensionSnapshot, restoreDimensions } from '../tagging/dimension-sync.js';
import { describeSync, showSyncReport } from './sync-report.js';
// src/ui/supabase-sync.js
// Thin UI coordinator & CAD-native dialog for AVEVA-style Supabase Tag Registry synchronization.
// Delegates all network I/O to standalone `supabase-io` and all reconciliation rules to pure `src/tagging/tag-sync.js`.

import {
  normalizeCentralAuthConfig,
  createCentralAuthClient,
  createSupabaseGatewayClient,
  createSupabaseRegistryClient,
  createSavedSetsStore,
} from 'supabase-io';
import { resolveEngineeringFields } from '../tagging/engineering-fields.js';
import {
  computeSyncPlan,
  extractRegistryUpsertRows,
  computePendingDeletedTags,
  normalizeUniqueTagKey,
  isEligibleTrayElement,
  canProbeRegistryPart,
  extractGlobalIdUpsertRows,
  computeGlobalIdSyncPlan,
  planIndependentToDbPush,
  computeEligibleSnapshotFingerprint,
} from '../tagging/tag-sync.js';

const LEGACY_STORAGE_KEY = 'covillaf:traySupabaseConfig';

/**
 * Canonical command descriptors shared across all UI surfaces:
 * - Ribbon (`src/ui/tray-adapter.js`)
 * - Auxiliary Sequence Tagging Bar (`src/ui/tagging-aux-bar.js`)
 * - Supabase Settings Modal (`src/ui/supabase-sync.js`)
 */
export const SUPABASE_SYNC_COMMANDS = Object.freeze({
  fromDb: Object.freeze({
    id: 'tray.sync-supabase',
    label: 'From DB',
    icon: 'regen',
    keytip: 'TSY',
    tooltip: 'Restore UNIQUE TAG, SUB_TIPO, TENSION and ESC/ACC by bound source and IFC GlobalId',
    auxTooltip:
      'Restore UNIQUE TAG, SUB_TIPO, TENSION and ESC/ACC by bound source and IFC GlobalId (Right-click for DB Settings)',
    enabled: (api) => !api?.supabaseSync?.isBusy?.(),
    run: async (api, options) => api?.supabaseSync?.synchronize?.(options),
  }),
  toDb: Object.freeze({
    id: 'tray.supabase-push',
    label: 'To DB',
    icon: 'export',
    keytip: 'TSP',
    tooltip: 'Send current model UNIQUE TAG properties (SUB_TIPO, TENSION, ESC/ACC) to Supabase DB',
    auxTooltip:
      'Send current model UNIQUE TAG properties (SUB_TIPO, TENSION, ESC/ACC) to Supabase DB (Right-click for DB Settings)',
    enabled: (api) => !api?.supabaseSync?.isBusy?.(),
    run: async (api, options) => api?.supabaseSync?.pushToRegistry?.(options),
  }),
  settings: Object.freeze({
    id: 'tray.supabase-settings',
    label: 'DB Settings',
    icon: 'metadata',
    keytip: 'TSD',
    tooltip: 'Configure Supabase Project URL, Anon Key, Project Code, and conflict policy',
    enabled: () => true,
    run: (api) => api?.supabaseSync?.openDialog?.(),
  }),
});

function readEnvDefaults() {
  const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};
  return {
    centralUrl: String(env.VITE_SUPABASE_CENTRAL_URL ?? '').trim(),
    publishableKey: String(env.VITE_SUPABASE_CENTRAL_PUBLISHABLE_KEY ?? '').trim(),
  };
}

function readLegacyStoredSettings() {
  if (typeof localStorage === 'undefined') return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function initSupabaseSync(
  ctx,
  api,
  {
    createClientImpl = null,
    createAuthClientImpl = createCentralAuthClient,
    centralConfig = null,
    toastDurations = {},
    nowImpl = () => Date.now(),
  } = {},
) {
  const envDefaults = readEnvDefaults();
  const resolvedCentral = {
    centralUrl: String(centralConfig?.centralUrl ?? envDefaults.centralUrl ?? '').trim(),
    publishableKey: String(centralConfig?.publishableKey ?? envDefaults.publishableKey ?? '').trim(),
  };
  const successMs = Number(toastDurations.successMs ?? 3000);
  const errorMs = Number(toastDurations.errorMs ?? 7000);
  let busy = false;
  let activeAbort = null;
  let cancelledByUser = false;
  const legacyInitial = readLegacyStoredSettings();
  let conflictModePref = legacyInitial.conflictMode === 'fill-empty' ? 'fill-empty' : 'prefer-remote';
  let deriveEscAccPref = legacyInitial.deriveEscAccWhenBlank !== false;
  let sessionState = null;
  let authorizedConnections = [];
  let activeConnectionId = '';
  let confirmedBrowserConnectionId = '';
  let sourceModels = [];
  let sourceRequest = 0;
  let sourceState = 'idle';
  let loadedModelSelect = null;
  let boundEntry = null;

  // Last read/confirmed values are scoped to the current binding, never to a bare tag.
  const dimensionReceipts = new Map();
  api.getRegistryDimension = (record, axis) => {
    if (record.modelId !== activeBoundModelId) return undefined;
    return dimensionReceipts.get(record.globalId)?.[axis];
  };

  function clearBinding() {
    dimensionReceipts.clear();
    activeSourceModelId = '';
    activeBoundModelId = '';
    boundEntry = null;
  }

  function resetSources() {
    sourceRequest++;
    sourceModels = [];
    sourceState = 'idle';
    clearBinding();
  }

  function validateBinding() {
    if (boundEntry && (!(ctx.loadedModels || []).includes(boundEntry) || getLoadedModelId(boundEntry) !== activeBoundModelId)) clearBinding();
  }
  let activeSourceModelId = '';
  let activeBoundModelId = '';
  const syncedVersionByKey = new Map(); // `${sourceModelId}::${ifcGlobalId}` -> updatedAt
  let pendingActionAfterAuth = null; // { kind: 'pull' | 'push' | 'test', allowReplay: boolean }
  const knownSessionTags = new Map();

  function getLoadedModelId(entry) {
    return String(entry?.model?.modelId || entry?.model?.uuid || entry?.uuid || '').trim();
  }

  function getEligibleSyncElements({ modelId = activeBoundModelId, probeParts = false } = {}) {
    const targetModelId = String(modelId ?? '').trim();
    const modelIndex = ctx?.engine?.modelIndex;
    if (modelIndex && typeof modelIndex.getRecords === 'function') {
      const records = modelIndex.getRecords({ visibleOnly: false }) || [];
      if (records.length > 0) {
        const out = [];
        for (const rec of records) {
          if (targetModelId && String(rec.modelId || '') !== targetModelId) continue;
          const eff = api.getEffectiveElementRecord?.(rec.modelId, Number(rec.localId)) || null;
          const candidate = {
            modelId: rec.modelId,
            localId: Number(rec.localId),
            key: rec.key || `${rec.modelId}:${Number(rec.localId)}`,
            globalId: rec.globalId || eff?.globalId || '',
            ifcClass: rec.ifcClass || rec.ifcClassUpper || eff?.type || '',
            name: rec.name || eff?.name || '',
            family: rec.family || '',
            typeName: rec.type || '',
            ...resolveEngineeringFields(rec, eff),
          };
          const mapping = ctx.dimensionSourceMappings?.get(candidate.key);
          if (mapping?.width || mapping?.length) candidate.hasTraySystemPset = true;
          if (!isEligibleTrayElement(candidate) && !(probeParts && canProbeRegistryPart(candidate))) continue;
          const dimensions = dimensionSnapshot(rec, mapping);
          if (dimensions) candidate.dimensions = dimensions;
          out.push(candidate);
        }
        return out;
      }
    }
    const fallback = api.getEffectiveTaggedElements?.() || [];
    return targetModelId ? fallback.filter((el) => String(el?.modelId || '') === targetModelId) : fallback;
  }

  function makeVersionScopePrefix(scopeOrSourceId) {
    if (scopeOrSourceId && typeof scopeOrSourceId === 'object') {
      const a = String(scopeOrSourceId.accountId ?? '');
      const c = String(scopeOrSourceId.connectionId ?? '');
      const p = String(scopeOrSourceId.projectCode ?? '');
      const s = String(scopeOrSourceId.sourceModelId ?? '');
      const m = String(scopeOrSourceId.boundModelId ?? '');
      return `${a}::${c}::${p}::${s}::${m}::`;
    }
    const activeConn = getActiveConnection();
    return `${sessionState?.user?.id || ''}::${activeConnectionId}::${activeConn?.projectCode || ''}::${String(scopeOrSourceId ?? '')}::${activeBoundModelId}::`;
  }

  function recordSyncedVersions(scopeOrSourceId, rows = []) {
    const prefix = makeVersionScopePrefix(scopeOrSourceId);
    if (!prefix || !Array.isArray(rows)) return;
    for (const r of rows) {
      if (r?.ifcGlobalId && r?.updatedAt) {
        if (scopeOrSourceId?.boundEntry === boundEntry && scopeOrSourceId?.sourceModelId === activeSourceModelId &&
            scopeOrSourceId?.connectionId === activeConnectionId && scopeOrSourceId?.accountId === (sessionState?.user?.id || '')) {
          if (r.dimensions) dimensionReceipts.set(r.ifcGlobalId, r.dimensions);
          else dimensionReceipts.delete(r.ifcGlobalId);
        }
        syncedVersionByKey.set(`${prefix}${r.ifcGlobalId}`, String(r.updatedAt));
      }
    }
  }

  function getExpectedUpdatedAtMap(scopeOrSourceId) {
    const out = new Map();
    const prefix = makeVersionScopePrefix(scopeOrSourceId);
    for (const [k, v] of syncedVersionByKey.entries()) {
      if (k.startsWith(prefix)) out.set(k.slice(prefix.length), v);
    }
    return out;
  }

  function showToDbPreviewModal(plan, { projectCode = '', sourceLabel = '' } = {}) {
    if (typeof document === 'undefined') {
      return Promise.resolve({ approved: false, approveUnbaselined: false });
    }
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.id = 'tray-supabase-todb-preview';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-label', 'To DB Push Preview');
      overlay.style.cssText =
        'position:fixed;inset:0;z-index:275;display:flex;align-items:center;justify-content:center;' +
        'background:rgba(2,6,23,0.72);backdrop-filter:blur(4px);font:12px/1.4 system-ui,-apple-system,sans-serif;';
      for (const ev of ['pointerdown', 'pointerup', 'click', 'dblclick', 'wheel', 'contextmenu']) {
        overlay.addEventListener(ev, (e) => e.stopPropagation());
      }

      const card = document.createElement('div');
      card.style.cssText =
        'width:min(540px,calc(100vw - 24px));max-height:82vh;background:#0f172a;color:#e2e8f0;' +
        'border:1px solid #334155;border-radius:6px;padding:14px 16px;display:flex;flex-direction:column;gap:10px;' +
        'box-shadow:0 16px 40px rgba(0,0,0,0.6);';

      const header = document.createElement('div');
      header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;';
      const title = document.createElement('div');
      title.textContent = `To DB Preview — ${projectCode || 'Project'}${sourceLabel ? ` · ${sourceLabel}` : ''}`;
      title.style.cssText = 'font-weight:700;font-size:13px;color:#f8fafc;';
      header.appendChild(title);

      const summary = document.createElement('div');
      summary.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;font-size:11px;';
      const addPill = (label, count, color) => {
        const p = document.createElement('span');
        p.textContent = `${label}: ${count}`;
        p.style.cssText = `padding:2px 8px;border-radius:4px;border:1px solid ${color};color:${color};font-weight:600;`;
        summary.appendChild(p);
      };
      addPill('New', plan.counts.newCount, '#38bdf8');
      addPill('Changed', plan.counts.changedCount, '#2dd4bf');
      if (plan.counts.needsApprovalCount > 0) addPill('Needs Approval', plan.counts.needsApprovalCount, '#fbbf24');
      addPill('Unchanged', plan.counts.unchangedCount, '#94a3b8');
      if (plan.counts.conflictCount > 0) addPill('Conflicts', plan.counts.conflictCount, '#f87171');

      const diffList = document.createElement('div');
      diffList.style.cssText =
        'overflow-y:auto;max-height:260px;border:1px solid #334155;border-radius:4px;padding:6px 8px;' +
        'background:#0b1220;display:flex;flex-direction:column;gap:6px;font-size:11px;';

      const rowsToDisplay = [
        ...plan.conflictRows.map((r) => ({ ...r, _badge: r.conflictKind === 'remote-deleted' ? 'CONFLICT (DELETED)' : 'CONFLICT (STALE)', _color: '#f87171' })),
        ...plan.needsApprovalRows.map((r) => ({ ...r, _badge: 'NO BASELINE', _color: '#fbbf24' })),
        ...plan.changedRows.map((r) => ({ ...r, _badge: 'CHANGED', _color: '#2dd4bf' })),
      ];

      if (rowsToDisplay.length === 0) {
        const note = document.createElement('div');
        note.textContent = `Ready to insert ${plan.counts.newCount} new element(s). (${plan.counts.unchangedCount} unchanged skipped.)`;
        note.style.color = '#cbd5e1';
        diffList.appendChild(note);
      } else {
        for (const row of rowsToDisplay.slice(0, 120)) {
          const item = document.createElement('div');
          item.style.cssText = 'border-bottom:1px solid #1e293b;padding-bottom:4px;';
          const top = document.createElement('div');
          top.style.cssText = 'display:flex;justify-content:space-between;gap:6px;font-family:monospace;';
          const idSpan = document.createElement('span');
          idSpan.textContent = `${row.uniqueTag || row.remoteTag || '(untagged)'} · ${row.ifcGlobalId}`;
          const badge = document.createElement('span');
          badge.textContent = row._badge;
          badge.style.cssText = `color:${row._color};font-weight:700;`;
          top.append(idSpan, badge);
          item.appendChild(top);
          for (const d of row.diffs || []) {
            const line = document.createElement('div');
            line.style.cssText = 'color:#cbd5e1;padding-left:8px;font-family:monospace;';
            const targetVal = d.isClear && d.field === 'CCP_Tag_Unico' ? 'NULL (CLEAR)' : (d.localValue || '(blank)');
            line.textContent = `${d.field}: "${d.remoteValue || '(blank)'}" -> "${targetVal}"`;
            if (d.isClear) line.style.color = '#fca5a5';
            item.appendChild(line);
          }
          diffList.appendChild(item);
        }
        if (rowsToDisplay.length > 120) {
          const more = document.createElement('div');
          more.textContent = `...and ${rowsToDisplay.length - 120} more row(s).`;
          more.style.color = '#94a3b8';
          diffList.appendChild(more);
        }
      }

      let approveCheck = null;
      const approvalWrap = document.createElement('label');
      approvalWrap.style.cssText = 'display:none;align-items:center;gap:6px;font-size:11px;color:#fde68a;cursor:pointer;';
      if (plan.counts.conflictCount === 0 && plan.counts.needsApprovalCount > 0) {
        approvalWrap.style.display = 'flex';
        approveCheck = document.createElement('input');
        approveCheck.type = 'checkbox';
        const txt = document.createElement('span');
        txt.textContent = `I reviewed ${plan.counts.needsApprovalCount} differing existing row(s) without a prior baseline and approve updating them.`;
        approvalWrap.append(approveCheck, txt);
      }

      const footer = document.createElement('div');
      footer.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;padding-top:4px;';
      const btnCancel = document.createElement('button');
      btnCancel.type = 'button';
      btnCancel.textContent = 'Cancel';
      btnCancel.style.cssText =
        'padding:5px 12px;border-radius:4px;border:1px solid #475569;background:transparent;color:#e2e8f0;cursor:pointer;';

      const btnCommit = document.createElement('button');
      btnCommit.type = 'button';
      const totalWrites = plan.counts.newCount + plan.counts.changedCount + plan.counts.needsApprovalCount;
      btnCommit.textContent = plan.counts.conflictCount > 0 ? 'Blocked by Conflicts' : `Push (${totalWrites})`;
      btnCommit.style.cssText =
        'padding:5px 14px;border-radius:4px;border:none;background:#0284c7;color:#ffffff;font-weight:600;cursor:pointer;';

      const updateCommitBtn = () => {
        const disabled =
          plan.counts.conflictCount > 0 ||
          totalWrites === 0 ||
          (approveCheck !== null && !approveCheck.checked);
        btnCommit.disabled = disabled;
        btnCommit.style.opacity = disabled ? '0.5' : '1';
        btnCommit.style.cursor = disabled ? 'not-allowed' : 'pointer';
      };
      updateCommitBtn();
      approveCheck?.addEventListener('change', updateCommitBtn);

      const finish = (decision) => {
        window.removeEventListener('keydown', onKey, true);
        overlay.remove();
        resolve(decision);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          finish({ approved: false, approveUnbaselined: false });
        }
      };
      window.addEventListener('keydown', onKey, true);
      btnCancel.addEventListener('click', () => finish({ approved: false, approveUnbaselined: false }));
      btnCommit.addEventListener('click', () => {
        if (btnCommit.disabled) return;
        finish({ approved: true, approveUnbaselined: Boolean(approveCheck?.checked) });
      });

      footer.append(btnCancel, btnCommit);
      card.append(header, summary, diffList, approvalWrap, footer);
      overlay.appendChild(card);
      (document.getElementById('app') || document.body).appendChild(overlay);
      (btnCommit.disabled ? btnCancel : btnCommit).focus();
    });
  }

  function captureKnownTags() {
    const tagged = api.getEffectiveTaggedElements?.() || [];
    for (const el of tagged) {
      const raw = String(el?.elementTag ?? '').trim();
      const key = normalizeUniqueTagKey(raw);
      if (key && !knownSessionTags.has(key)) {
        knownSessionTags.set(key, raw);
      }
    }
    return knownSessionTags.size;
  }

  function getPendingDeletedTags() {
    return computePendingDeletedTags(knownSessionTags, api.getEffectiveTaggedElements?.() || []);
  }
  let modalBackdrop = null;
  let statusBox = null;
  let toastEl = null;
  let toastIcon = null;
  let toastText = null;
  let toastCancelBtn = null;
  let toastDismissBtn = null;
  let toastTimer = null;
  let emailInput = null;
  let passwordInput = null;
  let authSection = null;
  let destSection = null;
  let accountSummary = null;
  let connectionSelect = null;
  let sourceModelSelect = null;
  let btnNewSourceModel = null;
  let confirmDestBtn = null;
  let signOutBtn = null;
  let legacyNoticeEl = null;
  let optionsDetails = null;
  let modalFooter = null;
  let conflictSelect = null;
  let deriveCheckbox = null;
  let modalBtnPush = null;
  let modalBtnSync = null;
  let modalBtnTest = null;

  function setBusy(nextBusy) {
    busy = Boolean(nextBusy);
    for (const btn of [modalBtnPush, modalBtnSync, modalBtnTest]) {
      if (!btn) continue;
      btn.disabled = busy;
      btn.style.opacity = busy ? '0.55' : '1';
      btn.style.cursor = busy ? 'wait' : 'pointer';
    }
    api.taggingAuxBar?.syncUi?.();
    api.refreshRibbon?.();
  }

  function hasLegacyCredentials() {
    const stored = readLegacyStoredSettings();
    return Boolean(stored.url || stored.anonKey);
  }

  function clearLegacyCredentials() {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(LEGACY_STORAGE_KEY);
      } catch {
        /* noop */
      }
    }
    if (legacyNoticeEl) legacyNoticeEl.style.display = 'none';
    return true;
  }

  function getConfig() {
    const activeConn = getActiveConnection();
    return {
      centralUrl: resolvedCentral.centralUrl,
      publishableKey: resolvedCentral.publishableKey,
      connectionId: activeConnectionId,
      projectCode: activeConn?.projectCode || '',
      conflictMode: conflictModePref,
      deriveEscAccWhenBlank: deriveEscAccPref,
    };
  }

  function isConfigured() {
    return normalizeCentralAuthConfig(resolvedCentral).valid;
  }

  function getActiveConnection() {
    return authorizedConnections.find((c) => c.id === activeConnectionId) || null;
  }

  function getModelSnapshotKey() {
    const models = (ctx?.loadedModels || []).map((m) => m?.model?.modelId || m?.name || '').join('|');
    const rev = ctx?.selectionRevision ?? 0;
    const pendingSize = ctx?.tagAssignments?.size ?? 0;
    return `${models}::${rev}::${pendingSize}`;
  }

  let boundSetsScopeKey = '';

  function syncDurableUserStores() {
    const modelIndex = ctx?.engine?.modelIndex;
    if (!modelIndex?.setSetsRepository) return;
    const norm = normalizeCentralAuthConfig(resolvedCentral);
    const accessToken = sessionState?.accessToken || '';
    const ownerId = sessionState?.user?.id || '';
    const connectionId = sessionState?.confirmedConnectionId || confirmedBrowserConnectionId || '';
    const scopeKey = norm.valid && accessToken && ownerId && connectionId
      ? `${norm.config.centralUrl}::${ownerId}::${connectionId}`
      : '';

    if (scopeKey === boundSetsScopeKey) return;
    boundSetsScopeKey = scopeKey;

    if (!scopeKey) {
      modelIndex?.setSetsRepository?.(null, { clearExisting: true });
      return;
    }

    const store = createSavedSetsStore({
      url: norm.config.centralUrl,
      anonKey: norm.config.publishableKey,
      projectCode: 'CENTRAL',
    });

    const authScope = () => ({
      accessToken: sessionState?.accessToken || '',
      ownerId: sessionState?.user?.id || '',
      connectionId: sessionState?.confirmedConnectionId || confirmedBrowserConnectionId || '',
    });

    const repo = {
      durable: true,
      list: () => store.list(authScope()),
      get: (id) => store.get({ ...authScope(), id }),
      create: (set) => store.create({ ...authScope(), set }),
      update: (id, expectedRevision, patch) => store.update({ ...authScope(), id, expectedRevision, patch }),
      remove: (id, expectedRevision) => store.remove({ ...authScope(), id, expectedRevision }),
    };
    void modelIndex?.setSetsRepository?.(repo, { clearExisting: true })?.catch?.(() => {});

    // Hydrate durable UI preferences from public.preferences.ui_prefs
    void store.loadUiPreferences({ accessToken, ownerId }).then((prefs) => {
      if (boundSetsScopeKey !== scopeKey || !prefs) return;
      if (prefs.selectionHighlightColor) api.setSelectionHighlightStyle?.(prefs.selectionHighlightColor);
      if (prefs.taggedHighlightColor) api.setTaggedHighlightColorValue?.(prefs.taggedHighlightColor);
      if (typeof prefs.isTaggedHighlightActive === 'boolean') api.setTaggedHighlightActive?.(prefs.isTaggedHighlightActive);
    }).catch(() => {});
  }

  api.syncUserPreferencesToDb = () => {
    const norm = normalizeCentralAuthConfig(resolvedCentral);
    const accessToken = sessionState?.accessToken || '';
    const ownerId = sessionState?.user?.id || '';
    if (!norm.valid || !accessToken || !ownerId) return;
    const store = createSavedSetsStore({ url: norm.config.centralUrl, anonKey: norm.config.publishableKey, projectCode: 'CENTRAL' });
    void store.saveUiPreferences({
      accessToken,
      ownerId,
      uiPrefs: {
        selectionHighlightColor: ctx.selectionHighlightColor,
        taggedHighlightColor: ctx.taggedHighlightColor,
        isTaggedHighlightActive: ctx.isTaggedHighlightActive,
        isFloatingLabelsActive: ctx.isFloatingLabelsActive,
      },
    }).catch(() => {});
  };

  function persistSession(nextSession, confirmedId = confirmedBrowserConnectionId) {
    // Session lives strictly in memory; nothing is ever written to localStorage.
    if (!nextSession || nextSession.user?.id !== sessionState?.user?.id) resetSources();
    const previousUser = sessionState?.user?.id;
    sessionState = nextSession
      ? {
          accessToken: nextSession.accessToken,
          refreshToken: nextSession.refreshToken,
          expiresAt: nextSession.expiresAt,
          user: nextSession.user,
          confirmedConnectionId: confirmedId || '',
        }
      : null;
    syncDurableUserStores();
    if (previousUser !== sessionState?.user?.id && api.supabaseSync) {
      void api.restoreFloatingLabels?.();
    }
  }

  function saveConfig(next = {}) {
    if (next.conflictMode !== undefined) {
      conflictModePref = next.conflictMode === 'fill-empty' ? 'fill-empty' : 'prefer-remote';
    }
    if (next.deriveEscAccWhenBlank !== undefined) {
      deriveEscAccPref = Boolean(next.deriveEscAccWhenBlank);
    }
    api.taggingAuxBar?.syncUi?.();
    api.refreshRibbon?.();
    return getConfig();
  }

  function clearConfig() {
    clearLegacyCredentials();
    api.taggingAuxBar?.syncUi?.();
    api.refreshRibbon?.();
  }

  function clearToastTimer() {
    if (toastTimer !== null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
  }

  function hideToast() {
    clearToastTimer();
    if (toastEl) {
      toastEl.style.display = 'none';
    }
  }

  function ensureToastDom() {
    if (toastEl || typeof document === 'undefined') return;
    toastEl = document.createElement('div');
    toastEl.id = 'tray-supabase-toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    toastEl.setAttribute('aria-atomic', 'true');
    toastEl.style.cssText =
      'position:fixed;right:14px;bottom:56px;z-index:280;display:none;align-items:center;gap:8px;' +
      'max-width:min(380px,calc(100vw - 28px));padding:8px 10px;border-radius:6px;' +
      'background:#0f172a;color:#f8fafc;border:1px solid #334155;' +
      'box-shadow:0 10px 28px rgba(0,0,0,0.55);font:12px/1.35 system-ui,-apple-system,sans-serif;' +
      'pointer-events:none;';

    toastIcon = document.createElement('span');
    toastIcon.setAttribute('aria-hidden', 'true');
    toastIcon.style.cssText = 'flex:none;font-weight:700;font-size:13px;';

    toastText = document.createElement('span');
    toastText.style.cssText = 'flex:1;min-width:0;overflow-wrap:anywhere;';

    toastCancelBtn = document.createElement('button');
    toastCancelBtn.type = 'button';
    toastCancelBtn.textContent = 'Cancel';
    toastCancelBtn.style.cssText =
      'display:none;pointer-events:auto;background:#1e293b;color:#e2e8f0;border:1px solid #475569;' +
      'border-radius:4px;padding:2px 7px;font-size:11px;cursor:pointer;flex:none;';
    toastCancelBtn.addEventListener('click', () => cancelActiveOperation());

    toastDismissBtn = document.createElement('button');
    toastDismissBtn.type = 'button';
    toastDismissBtn.textContent = '×';
    toastDismissBtn.setAttribute('aria-label', 'Dismiss notification');
    toastDismissBtn.style.cssText =
      'display:none;pointer-events:auto;background:transparent;color:#cbd5e1;border:none;' +
      'padding:0 4px;font-size:15px;line-height:1;cursor:pointer;flex:none;';
    toastDismissBtn.addEventListener('click', () => hideToast());

    toastEl.append(toastIcon, toastText, toastCancelBtn, toastDismissBtn);
    (document.getElementById('app') || document.body).appendChild(toastEl);
  }

  function showToast(message, tone = 'info', { persist = false, canCancel = false } = {}) {
    ensureToastDom();
    if (!toastEl) return;
    clearToastTimer();

    const palette = {
      info: { border: '#0284c7', icon: '⏳', iconColor: '#38bdf8' },
      success: { border: '#0f766e', icon: '✓', iconColor: '#5eead4' },
      warning: { border: '#b45309', icon: '!', iconColor: '#fde68a' },
      error: { border: '#b91c1c', icon: '✕', iconColor: '#fca5a5' },
    }[tone] || { border: '#334155', icon: 'i', iconColor: '#cbd5e1' };

    toastEl.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    toastEl.setAttribute('aria-live', tone === 'error' ? 'assertive' : 'polite');
    toastEl.style.borderColor = palette.border;
    toastIcon.textContent = palette.icon;
    toastIcon.style.color = palette.iconColor;
    toastText.textContent = message;
    toastCancelBtn.style.display = canCancel ? 'inline-block' : 'none';
    toastDismissBtn.style.display = tone === 'error' ? 'inline-block' : 'none';
    toastEl.style.display = 'flex';

    if (!persist) {
      const delay = tone === 'error' ? errorMs : successMs;
      toastTimer = setTimeout(() => hideToast(), delay);
    }
  }

  function reportStatus(message, tone = 'info', { toastMessage, showToastNotice = true, persistToast = false, canCancel = false } = {}) {
    if (statusBox) {
      statusBox.textContent = message;
      statusBox.style.borderColor =
        tone === 'error' ? '#b91c1c' : tone === 'warning' ? '#b45309' : tone === 'success' ? '#0f766e' : '#334155';
      statusBox.style.color =
        tone === 'error' ? '#fecaca' : tone === 'warning' ? '#fde68a' : tone === 'success' ? '#99f6e4' : '#cbd5e1';
    }
    api.updateTagAssignmentUi?.(message, tone === 'error' ? 'warning' : tone);
    api.taggingAuxBar?.setStatusMessage?.(message);
    if (showToastNotice) {
      showToast(toastMessage ?? message, tone, { persist: persistToast, canCancel });
    }
  }

  function cancelActiveOperation() {
    if (!busy || !activeAbort) return false;
    cancelledByUser = true;
    activeAbort.abort();
    return true;
  }

  function mapSafeFailure(label, err) {
    if (cancelledByUser || err?.code === 'CANCELLED') {
      return { reason: 'cancelled', tone: 'warning', message: `${label} · Cancelled` };
    }
    if (err?.code === 'OFFLINE') {
      return { reason: 'offline', tone: 'error', message: `${label} · Offline` };
    }
    if (err?.code === 'TIMEOUT') {
      return { reason: 'timeout', tone: 'error', message: `${label} · Timed out` };
    }
    if (err?.partial) {
      const { confirmedChunks, totalChunks, confirmedCount } = err.partial;
      return {
        reason: 'partial-write',
        tone: 'error',
        message: `${label} · Partial write (${confirmedChunks}/${totalChunks} chunks, ${confirmedCount} tags saved)`,
      };
    }
    if (err?.status === 401) {
      return { reason: 'expired-session', tone: 'error', message: `${label} · Expired session` };
    }
    if (err?.status === 403) {
      return { reason: 'access-denied', tone: 'error', message: `${label} · Access denied` };
    }
    if (err?.status === 404) {
      return { reason: 'table-missing', tone: 'error', message: `${label} · Table missing` };
    }
    if (err?.status === 409) {
      return { reason: 'conflict', tone: 'error', message: `${label} · Conflict (duplicate tag or stale edit)` };
    }
    return { reason: 'network', tone: 'error', message: `${label} · Request failed` };
  }

  function flushPendingPaletteEdits() {
    try {
      api.propertiesPalette?.flushPendingChanges?.();
    } catch {
      /* noop */
    }
  }

  function readFormIntoConfig() {
    if (!conflictSelect) return getConfig();
    return saveConfig({
      conflictMode: conflictSelect.value,
      deriveEscAccWhenBlank: deriveCheckbox.checked,
    });
  }

  function getAuthClient() {
    const check = normalizeCentralAuthConfig(resolvedCentral);
    if (!check.valid) return null;
    return createAuthClientImpl(check.config);
  }

  async function ensureValidSession({ signal } = {}) {
    if (!sessionState?.accessToken) return null;
    if ((sessionState.expiresAt ?? 0) > nowImpl() + 30_000) {
      return sessionState;
    }
    if (!sessionState.refreshToken) {
      persistSession(null, '');
      return null;
    }
    const authClient = getAuthClient();
    if (!authClient) return null;
    try {
      const refreshed = await authClient.refreshSession({ refreshToken: sessionState.refreshToken, signal });
      persistSession(refreshed, confirmedBrowserConnectionId);
      return sessionState;
    } catch {
      persistSession(null, '');
      authorizedConnections = [];
      activeConnectionId = '';
      confirmedBrowserConnectionId = '';
      return null;
    }
  }

  async function refreshDestinations({ signal } = {}) {
    const authClient = getAuthClient();
    const sess = await ensureValidSession({ signal });
    if (!authClient || !sess) return [];
    const { connections, lastConnectionId } = await authClient.listAuthorizedConnections({
      accessToken: sess.accessToken,
      signal,
    });
    if (sess.user?.id !== sessionState?.user?.id) return [];
    authorizedConnections = connections;
    const stillValidActive = connections.some((c) => c.id === activeConnectionId);
    if (!stillValidActive) {
      resetSources();
      const preferred = connections.find((c) => c.id === lastConnectionId);
      activeConnectionId = preferred ? preferred.id : connections[0]?.id || '';
    }
    syncModalState();
    if (activeConnectionId) await refreshSourceModels({ signal });
    return connections;
  }

  async function signIn(email, password) {
    const authClient = getAuthClient();
    if (!authClient) {
      reportStatus('Sign in · Missing configuration', 'error');
      return { ok: false, reason: 'unconfigured' };
    }
    try {
      const sess = await authClient.signInWithPassword({ email, password });
      persistSession(sess, '');
      confirmedBrowserConnectionId = '';
      await refreshDestinations();
      syncModalState();
      reportStatus(`Signed in as ${sess.user?.email || 'user'}.`, 'success', { showToastNotice: false });
      return { ok: true, user: sess.user, connections: authorizedConnections };
    } catch (err) {
      const mapped = mapSafeFailure('Sign in', err);
      reportStatus(mapped.message, mapped.tone);
      present({ result: { ok: false, reason: mapped.reason }, toastMessage: mapped.message, error: err });
      return { ok: false, reason: mapped.reason, error: mapped.message };
    }
  }

  async function refreshSourceModels({ signal } = {}) {
    const request = ++sourceRequest;
    const normalizedCentral = normalizeCentralAuthConfig(resolvedCentral);
    if (!activeConnectionId || (!normalizedCentral.valid && typeof createClientImpl !== 'function')) {
      resetSources();
      syncModalState();
      return [];
    }
    sourceState = 'loading';
    syncModalState();
    try {
      const client = createGatewayOrMockClient(getConfig(), normalizedCentral);
      const list = await client.listSourceModels({ signal });
      if (request !== sourceRequest) return [];
      if (!Array.isArray(list)) throw new Error('Invalid source response');
      sourceModels = list;
      sourceState = 'ready';
      if (activeSourceModelId && !list.some(s => s.id === activeSourceModelId)) clearBinding();
    } catch {
      if (request !== sourceRequest) return [];
      resetSources();
      sourceState = 'error';
    }
    syncModalState();
    return sourceModels;
  }

  async function createSourceModel(label, { signal } = {}) {
    const clean = String(label ?? '').trim();
    if (!clean) return { ok: false, reason: 'invalid-label' };
    const normalizedCentral = normalizeCentralAuthConfig(resolvedCentral);
    const client = createGatewayOrMockClient(getConfig(), normalizedCentral);
    if (typeof client?.createSourceModel !== 'function') return { ok: false, reason: 'unsupported' };
    const request = sourceRequest;
    const created = await client.createSourceModel(clean, { signal });
    if (request !== sourceRequest) return { ok: false, reason: 'stale' };
    if (created?.id) {
      sourceModels = [...sourceModels, created].sort((a, b) => a.label.localeCompare(b.label));
      selectSourceModel(created.id, { modelId: loadedModelSelect?.value });
      return { ok: true, source: created };
    }
    return { ok: false, reason: 'failed' };
  }

  function selectSourceModel(sourceModelId, { modelId = '' } = {}) {
    const id = String(sourceModelId ?? '').trim();
    const models = ctx?.loadedModels || [];
    const explicit = String(modelId || '').trim();
    const candidates = explicit ? models.filter(m => getLoadedModelId(m) === explicit) : models;
    const entry = candidates.length === 1 ? candidates[0] : null;
    const knownSource = sourceModels.some(s => s.id === id);
    const injectedWithoutCatalog = createClientImpl && sourceState === 'idle';
    if (id && (!entry || !getLoadedModelId(entry) || (!knownSource && !injectedWithoutCatalog))) {
      clearBinding();
      syncModalState();
      return { ok: false, reason: 'invalid-binding' };
    }
    if (activeSourceModelId !== id || boundEntry !== entry) dimensionReceipts.clear();
    boundEntry = entry || null;
    activeBoundModelId = getLoadedModelId(entry);
    activeSourceModelId = id;
    syncModalState();
    return { ok: true, sourceModelId: activeSourceModelId, boundModelId: activeBoundModelId };
  }

  async function selectConnection(connectionId, { confirm = true } = {}) {
    const target = authorizedConnections.find((c) => c.id === connectionId);
    if (!target) return { ok: false, reason: 'invalid-connection' };
    const changed = activeConnectionId !== target.id;
    activeConnectionId = target.id;
    if (changed) {
      resetSources();
      syncedVersionByKey.clear();
    }
    if (!confirm && changed) await refreshSourceModels();
    if (confirm) {
      confirmedBrowserConnectionId = target.id;
      persistSession(sessionState, confirmedBrowserConnectionId);
      const authClient = getAuthClient();
      if (authClient && sessionState?.accessToken && sessionState?.user?.id) {
        void authClient
          .saveLastConnection({
            accessToken: sessionState.accessToken,
            userId: sessionState.user.id,
            connectionId: target.id,
          })
          .catch(() => {});
      }
      await refreshSourceModels();
      if (activeConnectionId !== target.id || sourceState !== 'ready') return { ok: false, reason: 'sources-unavailable' };
    }
    syncModalState();
    const pending = pendingActionAfterAuth;
    if (confirm && pending) {
      pendingActionAfterAuth = null;
      if (pending.kind !== 'test' && (!activeSourceModelId || !activeBoundModelId)) {
        reportStatus('Select a loaded IFC and a logical source, then retry sync.', 'info', { showToastNotice: false });
        return { ok: true, connection: target };
      }
      closeDialog();
      if (pending.allowReplay) {
        if (pending.kind === 'pull') return synchronize({ openSettingsIfMissing: false });
        if (pending.kind === 'push') return pushToRegistry({ openSettingsIfMissing: false });
        if (pending.kind === 'test') return testCurrentConnection();
      }
    }
    return { ok: true, connection: target };
  }

  async function signOut() {
    const authClient = getAuthClient();
    const token = sessionState?.accessToken || '';
    pendingActionAfterAuth = null;
    authorizedConnections = [];
    activeConnectionId = '';
    confirmedBrowserConnectionId = '';
    syncedVersionByKey.clear();
    persistSession(null, '');
    if (authClient && token) {
      await authClient.signOut({ accessToken: token });
    }
    syncModalState();
    reportStatus('Signed out. Local IFC and edits preserved.', 'info', { showToastNotice: false });
    api.taggingAuxBar?.syncUi?.();
    api.refreshRibbon?.();
    return { ok: true };
  }

  function createGatewayOrMockClient(cfg, normalizedCentral) {
    if (typeof createClientImpl === 'function') {
      return createClientImpl({ ...cfg, ...normalizedCentral.config });
    }
    return createSupabaseGatewayClient(normalizedCentral.config, {
      connectionId: activeConnectionId,
      getAccessToken: async () => (await ensureValidSession())?.accessToken || '',
    });
  }

  let dismissReport;
  async function runSyncOperation(kind, label, { openSettingsIfMissing = true } = {}, worker) {
    if (busy) return { ok: false, reason: 'busy' };
    flushPendingPaletteEdits();

    const cfg = modalBackdrop && modalBackdrop.style.display !== 'none' ? readFormIntoConfig() : getConfig();
    const normalizedCentral = normalizeCentralAuthConfig(resolvedCentral);
    if (!normalizedCentral.valid && typeof createClientImpl !== 'function') {
      if (openSettingsIfMissing) {
        openDialog('Central Supabase URL and publishable key are not configured.');
      } else {
        reportStatus(`${label} · Missing configuration`, 'error');
      }
      return { ok: false, reason: 'unconfigured', error: normalizedCentral.error };
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      reportStatus(`${label} · Offline`, 'error');
      return { ok: false, reason: 'offline' };
    }

    // In central gateway mode (when no custom mock createClientImpl bypasses auth), enforce sign-in & destination confirmation
    if (typeof createClientImpl !== 'function') {
      const sess = await ensureValidSession();
      if (!sess) {
        pendingActionAfterAuth = { kind, allowReplay: true };
        if (openSettingsIfMissing) {
          openDialog('Sign in to access the Supabase Tag Registry.');
          return { ok: false, reason: 'auth-required' };
        }
        reportStatus(`${label} · Sign in required`, 'warning');
        return { ok: false, reason: 'auth-required' };
      }

      if (authorizedConnections.length === 0) {
        try {
          await refreshDestinations();
        } catch (err) {
          const mapped = mapSafeFailure(label, err);
          reportStatus(mapped.message, mapped.tone);
          return { ok: false, reason: mapped.reason, error: mapped.message };
        }
      }

      const activeConn = getActiveConnection();
      if (!activeConn) {
        reportStatus(`${label} · Access denied`, 'error');
        return { ok: false, reason: 'access-denied' };
      }

      if (confirmedBrowserConnectionId !== activeConn.id) {
        pendingActionAfterAuth = { kind, allowReplay: true };
        if (openSettingsIfMissing) {
          openDialog(`Confirm destination "${activeConn.label}" (${activeConn.projectCode}) before syncing.`);
          return { ok: false, reason: 'confirmation-required' };
        }
        reportStatus(`${label} · Confirm destination`, 'warning');
        return { ok: false, reason: 'confirmation-required' };
      }

      if (kind === 'push' && !activeConn.canWrite) {
        reportStatus(`${label} · Access denied`, 'error');
        return { ok: false, reason: 'access-denied' };
      }
      if ((kind === 'pull' || kind === 'test') && !activeConn.canRead) {
        reportStatus(`${label} · Access denied`, 'error');
        return { ok: false, reason: 'access-denied' };
      }
    }

    validateBinding();
    if (!createClientImpl && kind !== 'test' && (!activeSourceModelId || !activeBoundModelId)) {
      const message = 'Select a loaded IFC and logical source before syncing.';
      if (openSettingsIfMissing) openDialog(message);
      else reportStatus(message, 'warning');
      return { ok: false, reason: 'binding-required' };
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    activeAbort = controller;
    cancelledByUser = false;
    const requestEpoch = {
      accountId: sessionState?.user?.id || '',
      connectionId: activeConnectionId,
      projectCode: cfg.projectCode || '',
      sourceModelId: activeSourceModelId,
      boundModelId: activeBoundModelId,
      boundEntry,
      modelKey: getModelSnapshotKey(),
    };
    dismissReport?.();
    dismissReport = null;
    function present(outcome) {
      if (kind === 'test' || typeof document === 'undefined' || !requestEpoch.boundModelId) return;
      const report = describeSync(kind, outcome, requestEpoch.elements);
      if (!report) return;
      function current() {
        validateBinding();
        if (requestEpoch.accountId === (sessionState?.user?.id || '') &&
            requestEpoch.connectionId === activeConnectionId &&
            requestEpoch.sourceModelId === activeSourceModelId &&
            requestEpoch.boundModelId === activeBoundModelId &&
            requestEpoch.boundEntry === boundEntry &&
            requestEpoch.projectCode === (getActiveConnection()?.projectCode || cfg.projectCode || '')) return true;
        dismissReport?.();
        reportStatus('Sync context changed. Check the selected IFC and source.', 'warning');
        return false;
      }
      hideToast();
      dismissReport = showSyncReport(report, {
        locate: api.applySelectionMap && (id => current() && api.applySelectionMap(
          { [requestEpoch.boundModelId]: new Set([Number(id)]) }, { source: 'sync-report', zoom: true })),
        // Re-enter the normal comparison flow. Never replay a failed payload.
        retryLabel: kind === 'push' ? 'Compare again' : 'Retry From DB',
        retry: () => current() && (kind === 'push' ? pushToRegistry() : synchronize()),
      });
    }
    setBusy(true);
    reportStatus(`${label} · Working...`, 'info', { persistToast: true, canCancel: Boolean(controller) });

    try {
      const client = createGatewayOrMockClient(cfg, normalizedCentral);
      const outcome = await worker({ cfg, client, signal: controller?.signal, requestEpoch });
      reportStatus(outcome.detailMessage ?? outcome.toastMessage, outcome.tone ?? 'success', {
        toastMessage: outcome.toastMessage,
      });
      present(outcome);
      return outcome.result;
    } catch (err) {
      const mapped = mapSafeFailure(label, err);
      if (mapped.reason === 'expired-session') {
        persistSession(null, '');
        authorizedConnections = [];
        confirmedBrowserConnectionId = '';
        // Never silently replay a write (push) after reauthentication
        pendingActionAfterAuth = kind === 'push' ? null : { kind, allowReplay: true };
        syncModalState();
      }
      reportStatus(mapped.message, mapped.tone);
      present({ result: { ok: false, reason: mapped.reason }, toastMessage: mapped.message, error: err });
      return { ok: false, reason: mapped.reason, error: mapped.message };
    } finally {
      activeAbort = null;
      cancelledByUser = false;
      setBusy(false);
    }
  }

  async function synchronize({ openSettingsIfMissing = true, confirmTagChanges = null } = {}) {
    return runSyncOperation(
      'pull',
      SUPABASE_SYNC_COMMANDS.fromDb.label,
      { openSettingsIfMissing },
      async ({ cfg, client, signal, requestEpoch }) => {
        if (typeof client?.fetchByGlobalIds !== 'function' && api.rejectTagConflict?.([], true)) {
          return { tone: 'error', toastMessage: 'Duplicate UNIQUE TAG', detailMessage: 'Resolve duplicate tags before sync.',
            result: { ok: false, reason: 'duplicate-tag' } };
        }
        const projectCode = cfg.projectCode || 'DEFAULT';

        // GlobalId-scoped sync path when client supports fetchByGlobalIds (never silently fall back to tag-only!)
        if (typeof client?.fetchByGlobalIds === 'function') {
          if (!activeSourceModelId || !activeBoundModelId) {
            return {
              tone: 'warning',
              toastMessage: 'From DB · Bind model & source first',
              detailMessage: 'Select and confirm one loaded model and one logical source model before pulling.',
              result: { ok: false, reason: 'binding-required' },
            };
          }
          if (ctx?.engine?.modelIndex?.getStatus?.()?.indexing) {
            return {
              tone: 'warning',
              toastMessage: 'From DB · Indexing in progress',
              detailMessage: 'Wait for model property indexing to finish before syncing.',
              result: { ok: false, reason: 'indexing-incomplete' },
            };
          }
          const readScope = () => getEligibleSyncElements({ modelId: requestEpoch.boundModelId, probeParts: true });
          const eligible = readScope();
          requestEpoch.elements = eligible;
          const snapshot = computeEligibleSnapshotFingerprint(eligible);
          if (eligible.length === 0) {
            return {
              tone: 'warning',
              toastMessage: 'From DB · No eligible tray elements',
              detailMessage: 'No eligible cable tray elements found in the bound model (0 requests sent).',
              result: { ok: false, reason: 'empty-scope' },
            };
          }
          const globalIds = eligible.map((e) => e.globalId).filter(Boolean);
          const registryRows = await client.fetchByGlobalIds({
            sourceModelId: activeSourceModelId,
            globalIds,
            signal,
          });

          const stale = () => (
            requestEpoch.accountId !== (sessionState?.user?.id || '') ||
            requestEpoch.connectionId !== activeConnectionId ||
            requestEpoch.sourceModelId !== activeSourceModelId ||
            requestEpoch.boundModelId !== activeBoundModelId ||
            (requestEpoch.boundEntry && !ctx.loadedModels.includes(requestEpoch.boundEntry)) ||
            requestEpoch.modelKey !== getModelSnapshotKey() ||
            snapshot !== computeEligibleSnapshotFingerprint(readScope())
          );
          if (stale()) {
            return {
              tone: 'warning',
              toastMessage: 'From DB · Cancelled',
              detailMessage: 'From DB · Discarded stale response after model, source, or account change.',
              result: { ok: false, reason: 'stale' },
            };
          }

          const plan = computeGlobalIdSyncPlan(eligible, registryRows, {
            sourceModelId: activeSourceModelId,
            conflictMode: cfg.conflictMode,
            deriveEscAccWhenBlank: cfg.deriveEscAccWhenBlank,
          });
          if (!plan.ok) {
            return {
              tone: 'error',
              toastMessage: `From DB · ${plan.errors.length} invalid GlobalId(s)`,
              detailMessage: plan.errors[0]?.message || 'Resolve missing/duplicate IFC GlobalIds before sync.',
              result: { ok: false, reason: 'invalid-global-id', errors: plan.errors },
            };
          }

          let approvedTagChanges = [];
          if (plan.tagChanges.length > 0) {
            const assigns = plan.tagChanges.filter((c) => c.kind === 'assign').length;
            const replaces = plan.tagChanges.filter((c) => c.kind === 'replace').length;
            const clears = plan.tagChanges.filter((c) => c.kind === 'clear').length;
            const promptText =
              `Apply ${plan.tagChanges.length} UNIQUE TAG change(s) from [${projectCode}] ` +
              `(${assigns} assign, ${replaces} replace, ${clears} clear)?`;
            const confirmed =
              typeof confirmTagChanges === 'function'
                ? Boolean(await confirmTagChanges(plan.tagChanges))
                : typeof globalThis.window?.confirm === 'function'
                  ? globalThis.window.confirm(promptText)
                  : false;
            if (confirmed) approvedTagChanges = plan.tagChanges;
          }

          if (plan.tagChanges.length && stale()) {
            return { tone: 'warning', toastMessage: 'From DB · Edits changed. Retry.',
              result: { ok: false, reason: 'stale' } };
          }
          const changed = new Set([...plan.updates, ...approvedTagChanges].map(row => row.ifcGlobalId));
          const engineeringCount = changed.size;
          for (const change of plan.dimensionUpdates) changed.add(change.ifcGlobalId);
          const declined = plan.tagChanges.length - approvedTagChanges.length;
          const { matchedElements, skippedConflicts, unmatchedGlobalIds } = plan.summary;
          const notes = [];
          if (declined) notes.push(`${declined} tag changes declined`);
          if (skippedConflicts) notes.push(`${skippedConflicts} conflicts skipped (fill empty only)`);
          if (unmatchedGlobalIds.length) notes.push(`${unmatchedGlobalIds.length} without a DB row`);
          const outcome = changed.size ? `${changed.size} element${changed.size === 1 ? '' : 's'} updated`
            : !matchedElements ? 'No matching GlobalIds' : notes.length ? 'No changes applied' : 'Already up to date';
          let toastMessage = ['From DB', outcome, ...notes].join(' · ');
          let tone = notes.length || !matchedElements ? 'warning' : 'success';
          let detailMessage = `${toastMessage} in [${projectCode}] (${matchedElements} matched by GlobalId).`;

          // A tag-only pull must preserve direct IFC fields absent from the assignment cache.
          const indexed = new Map(eligible.map(row => [row.globalId, row]));
          const applyRes = api.applySyncedElementProperties?.(plan.updates, {
            indexed,
            summaryText: detailMessage,
            tagChanges: approvedTagChanges,
          });
          if (applyRes?.rejected) {
            return {
              tone: 'error',
              toastMessage: 'From DB · Duplicate UNIQUE TAG rejected',
              detailMessage: 'From DB · Tag changes rejected by IFC-wide uniqueness validation.',
              result: { ok: false, reason: 'duplicate-tag', plan },
            };
          }
          if (engineeringCount && applyRes?.appliedCount !== engineeringCount) {
            return { tone: 'error', toastMessage: 'From DB · Could not confirm all changes',
              result: { ok: false, reason: 'incomplete-apply', plan } };
          }
          dimensionReceipts.clear();
          for (const row of registryRows) {
            if (row.dimensions && row.sourceModelId === activeSourceModelId) dimensionReceipts.set(row.ifcGlobalId, row.dimensions);
          }
          const mismatches = restoreDimensions(ctx, api, plan.dimensionUpdates);
          if (!plan.dimensionUpdates.length && dimensionReceipts.size) api.refreshSelectedPropertiesTag?.();
          if (mismatches.size) {
            const note = ' · ' + mismatches.size + ' with dimensions different from DB. Check IFC sources.';
            toastMessage += note;
            detailMessage += note;
            tone = 'warning';
          }
          // A declined change must not authorize overwriting its remote version later.
          const declinedIds = new Set(declined ? plan.tagChanges.map(row => row.ifcGlobalId) : []);
          if (!skippedConflicts) {
            recordSyncedVersions(requestEpoch, registryRows.filter(row => !declinedIds.has(row.ifcGlobalId) && !mismatches.has(row.ifcGlobalId)));
          }
          return {
            tone,
            toastMessage,
            detailMessage,
            result: { ok: true, plan, appliedTagChanges: approvedTagChanges.length, registryCount: registryRows.length, summaryText: detailMessage },
          };
        }

        const taggedElements = api.getEffectiveTaggedElements?.() || [];
        if (taggedElements.length === 0) {
          return {
            tone: 'warning',
            toastMessage: 'From DB · No tagged elements',
            detailMessage: 'From DB · No tagged elements',
            result: { ok: false, reason: 'no-tags' },
          };
        }

        const registryRows = await client.fetchByProject(projectCode, { signal });

        // Discard stale pull if account, destination, loaded model, or edits changed mid-flight
        if (
          requestEpoch.accountId !== (sessionState?.user?.id || '') ||
          requestEpoch.connectionId !== activeConnectionId ||
          requestEpoch.modelKey !== getModelSnapshotKey()
        ) {
          return {
            tone: 'warning',
            toastMessage: 'From DB · Cancelled',
            detailMessage: 'From DB · Discarded stale response after model or account change.',
            result: { ok: false, reason: 'stale' },
          };
        }

        const plan = computeSyncPlan(taggedElements, registryRows, {
          conflictMode: cfg.conflictMode,
          deriveEscAccWhenBlank: cfg.deriveEscAccWhenBlank,
        });

        const matchedTagCount = plan.summary.distinctTagsInModel - plan.summary.unmatchedTags.length;
        let toastMessage;
        let detailMessage;
        let tone = 'success';
        if (plan.updates.length > 0) {
          const n = plan.summary.updatedElements;
          toastMessage = `From DB · ${n} element${n === 1 ? '' : 's'} updated`;
          detailMessage =
            `${toastMessage} across ${matchedTagCount} UNIQUE TAG(s) from [${projectCode}]` +
            (plan.summary.unmatchedTags.length > 0 ? ` (${plan.summary.unmatchedTags.length} not in DB)` : '') +
            ' — Ctrl+Z to undo.';
        } else if (plan.summary.matchedElements > 0) {
          toastMessage = 'From DB · Already up to date';
          detailMessage = `${toastMessage} (${plan.summary.matchedElements} element(s), ${matchedTagCount} UNIQUE TAGs).`;
        } else {
          tone = 'warning';
          toastMessage = 'From DB · No matching tags';
          detailMessage = `${toastMessage} in [${projectCode}] (${registryRows.length} row(s) in DB).`;
        }

        api.applySyncedElementProperties?.(plan.updates, { summaryText: detailMessage });
        return {
          tone,
          toastMessage,
          detailMessage,
          result: { ok: true, plan, registryCount: registryRows.length, summaryText: detailMessage },
        };
      },
    );
  }

  async function pushToRegistry({ openSettingsIfMissing = true, skipDeleteConfirm = false, confirmPush = null } = {}) {
    return runSyncOperation(
      'push',
      SUPABASE_SYNC_COMMANDS.toDb.label,
      { openSettingsIfMissing },
      async ({ cfg, client, signal, requestEpoch }) => {
        if (typeof client?.upsertByGlobalId !== 'function' && api.rejectTagConflict?.([], true)) {
          return { tone: 'error', toastMessage: 'Duplicate UNIQUE TAG', detailMessage: 'Resolve duplicate tags before sync.',
            result: { ok: false, reason: 'duplicate-tag' } };
        }
        const projectCode = cfg.projectCode || 'DEFAULT';

        // Independent To DB flow (GlobalId-scoped preview -> explicit approval -> atomic RPC commit)
        if (typeof client?.upsertByGlobalId === 'function') {
          if (!activeSourceModelId || !activeBoundModelId) {
            return {
              tone: 'warning',
              toastMessage: 'To DB · Bind model & source first',
              detailMessage: 'Select and confirm one loaded model and one logical source model before pushing.',
              result: { ok: false, reason: 'binding-required' },
            };
          }
          if (ctx?.engine?.modelIndex?.getStatus?.()?.indexing) {
            return {
              tone: 'warning',
              toastMessage: 'To DB · Indexing in progress',
              detailMessage: 'Wait for model property indexing to finish before pushing.',
              result: { ok: false, reason: 'indexing-incomplete' },
            };
          }

          const frozenEligible = getEligibleSyncElements({ modelId: activeBoundModelId }).map((e) => ({ ...e }));
          requestEpoch.elements = frozenEligible;
          if (frozenEligible.length === 0) {
            return {
              tone: 'warning',
              toastMessage: 'To DB · No eligible tray elements',
              detailMessage: 'No eligible cable tray elements found in the bound model (0 requests sent).',
              result: { ok: false, reason: 'empty-scope' },
            };
          }
          const frozenFingerprint = computeEligibleSnapshotFingerprint(frozenEligible);

          const isScopeAndSnapshotIntact = () => {
            if (
              requestEpoch.accountId !== (sessionState?.user?.id || '') ||
              requestEpoch.connectionId !== activeConnectionId ||
              requestEpoch.projectCode !== (getActiveConnection()?.projectCode || cfg.projectCode || '') ||
              requestEpoch.sourceModelId !== activeSourceModelId ||
              requestEpoch.boundModelId !== activeBoundModelId ||
              (requestEpoch.boundEntry && !ctx.loadedModels.includes(requestEpoch.boundEntry)) ||
              requestEpoch.modelKey !== getModelSnapshotKey()
            ) {
              return false;
            }
            const loadedIds = new Set((ctx?.loadedModels || []).map(getLoadedModelId));
            if (loadedIds.size > 0 && !loadedIds.has(requestEpoch.boundModelId)) {
              return false;
            }
            const currentEligible = getEligibleSyncElements({ modelId: requestEpoch.boundModelId });
            return computeEligibleSnapshotFingerprint(currentEligible) === frozenFingerprint;
          };

          // Validate local frozen snapshot BEFORE any network call
          const localPrecheck = planIndependentToDbPush(frozenEligible, [], {
            sourceModelId: activeSourceModelId,
            boundModelId: activeBoundModelId,
          });
          if (!localPrecheck.ok) {
            return {
              tone: 'error',
              toastMessage: `To DB · ${localPrecheck.errors.length} identity error(s)`,
              detailMessage: localPrecheck.errors[0]?.message || 'Resolve identity errors before pushing to DB.',
              result: { ok: false, reason: 'invalid-identity', errors: localPrecheck.errors },
            };
          }

          // Preview read: fetch current remote state for comparison (separate from recordSyncedVersions!)
          let remoteRows = [];
          if (typeof client.fetchByGlobalIds === 'function') {
            reportStatus('To DB · Reading Supabase for comparison...', 'info', { persistToast: true, canCancel: Boolean(signal) });
            const globalIds = frozenEligible.map((e) => e.globalId);
            remoteRows = await client.fetchByGlobalIds({
              sourceModelId: activeSourceModelId,
              globalIds,
              signal,
            });
          }

          if (!isScopeAndSnapshotIntact()) {
            return {
              tone: 'warning',
              toastMessage: 'To DB · Cancelled',
              detailMessage: 'To DB · Aborted after model, source, account, or edit change during preview.',
              result: { ok: false, reason: 'stale' },
            };
          }

          const knownVersions = getExpectedUpdatedAtMap(requestEpoch);
          const plan = planIndependentToDbPush(frozenEligible, remoteRows, {
            sourceModelId: activeSourceModelId,
            boundModelId: activeBoundModelId,
            knownVersionsByGlobalId: knownVersions,
          });
          if (!plan.ok) {
            return {
              tone: 'error',
              toastMessage: 'To DB · Incomplete or ambiguous remote read',
              detailMessage: plan.errors[0]?.message || 'Aborted To DB due to incomplete or ambiguous preview read.',
              result: { ok: false, reason: 'invalid-preview', errors: plan.errors },
            };
          }

          // Record versions ONLY for verified identical rows (never overwrite known versions on differing rows!)
          if (plan.verifiedIdenticalRows.length > 0) {
            recordSyncedVersions(requestEpoch, plan.verifiedIdenticalRows);
          }

          // Block on conflicts (remote deletion or stale known version)
          if (plan.counts.conflictCount > 0) {
            if (typeof confirmPush === 'function') {
              await confirmPush(plan);
            } else if (typeof document !== 'undefined') {
              const srcLabel = sourceModels.find((s) => s.id === activeSourceModelId)?.label || '';
              await showToDbPreviewModal(plan, { projectCode, sourceLabel: srcLabel });
            }
            return {
              tone: 'error',
              toastMessage: `To DB · Blocked (${plan.counts.conflictCount} conflict${plan.counts.conflictCount === 1 ? '' : 's'})`,
              detailMessage: plan.conflictRows[0]?.message || 'Resolve conflicts and run a fresh To DB preview.',
              result: { ok: false, reason: 'conflict', plan },
            };
          }

          const pendingWriteCount =
            plan.counts.newCount + plan.counts.changedCount + plan.counts.needsApprovalCount;
          if (pendingWriteCount === 0) {
            const msg = `To DB · Already up to date (${plan.counts.unchangedCount} unchanged, 0 writes)`;
            return {
              tone: 'success',
              toastMessage: msg,
              detailMessage: `${msg} in [${projectCode}].`,
              result: { ok: true, upsertedCount: 0, unchangedCount: plan.counts.unchangedCount, rows: [], plan },
            };
          }

          // Explicit review & approval (mandatory when differing existing rows have no prior baseline)
          let decision;
          if (typeof confirmPush === 'function') {
            decision = await confirmPush(plan);
          } else if (typeof document !== 'undefined') {
            const srcLabel = sourceModels.find((s) => s.id === activeSourceModelId)?.label || '';
            decision = await showToDbPreviewModal(plan, { projectCode, sourceLabel: srcLabel });
          } else if (plan.counts.needsApprovalCount === 0) {
            decision = { approved: true, approveUnbaselined: false };
          } else {
            return {
              tone: 'warning',
              toastMessage: `To DB · Approval required (${plan.counts.needsApprovalCount} unbaselined diff)`,
              detailMessage: 'Explicit approval is required before updating differing existing rows with no prior baseline.',
              result: { ok: false, reason: 'approval-required', plan },
            };
          }

          if (!decision?.approved) {
            return {
              tone: 'warning',
              toastMessage: 'To DB · Cancelled',
              detailMessage: 'To DB · Cancelled (0 writes sent).',
              result: { ok: false, reason: 'cancelled', plan },
            };
          }

          if (plan.counts.needsApprovalCount > 0 && !decision.approveUnbaselined) {
            return {
              tone: 'warning',
              toastMessage: 'To DB · Approval required',
              detailMessage: 'Explicit approval of unbaselined differing rows is required before pushing.',
              result: { ok: false, reason: 'approval-required', plan },
            };
          }

          // Revalidate scope & frozen IFC snapshot right before writing
          if (!isScopeAndSnapshotIntact()) {
            const approvedCount =
              plan.counts.newCount +
              plan.counts.changedCount +
              (decision.approveUnbaselined ? plan.counts.needsApprovalCount : 0);
            const detail = `To DB · Aborted on drift (0 committed, 0 failed, ${approvedCount} unsent). Re-preview before retrying.`;
            return {
              tone: 'warning',
              toastMessage: detail,
              detailMessage: detail,
              result: {
                ok: false,
                reason: 'stale',
                committedCount: 0,
                failedCount: 0,
                unsentCount: approvedCount,
                unknownOutcome: false,
                savedRows: [],
                plan,
              },
            };
          }

          const approvedRows = plan.buildWriteRows({ approveUnbaselined: Boolean(decision.approveUnbaselined) });
          if (approvedRows.length === 0) {
            return {
              tone: 'warning',
              toastMessage: 'To DB · Nothing approved to write',
              detailMessage: 'No approved registry changes to write.',
              result: { ok: false, reason: 'empty', plan },
            };
          }

          let res;
          try {
            res = await client.upsertByGlobalId({
              sourceModelId: activeSourceModelId,
              rows: approvedRows,
              signal,
              onChunk: ({ chunkSavedRows } = {}) => {
                // Record confirmed versions strictly under the ORIGINAL requestEpoch scope
                // (never contaminates a switched account, connection, source, or model)
                if (Array.isArray(chunkSavedRows) && chunkSavedRows.length > 0) {
                  recordSyncedVersions(requestEpoch, chunkSavedRows);
                }
              },
              beforeChunk: () => {
                if (!isScopeAndSnapshotIntact()) {
                  const driftErr = new Error('Scope or model snapshot drifted before chunk commit.');
                  driftErr.code = 'DRIFT_ABORT';
                  throw driftErr;
                }
              },
            });
          } catch (err) {
            // Process partial progress FIRST (including DRIFT_ABORT after earlier committed chunks!)
            if (err?.partial) {
              const savedRows = Array.isArray(err.partial.savedRows) ? err.partial.savedRows : [];
              if (savedRows.length > 0) {
                recordSyncedVersions(requestEpoch, savedRows);
              }
              const committedCount = savedRows.length || err.partial.confirmedCount || 0;
              const failedCount = Array.isArray(err.partial.failedRows) ? err.partial.failedRows.length : 0;
              const unsentCount = Array.isArray(err.partial.unsentRows)
                ? err.partial.unsentRows.length
                : Math.max(0, approvedRows.length - committedCount - failedCount);
              const unknownOutcome = Boolean(err.partial.unknownOutcome);

              if (err?.code === 'DRIFT_ABORT') {
                const detail = `To DB · Aborted on drift (${committedCount} committed, ${failedCount} failed, ${unsentCount} unsent). Re-preview before retrying.`;
                return {
                  tone: 'warning',
                  toastMessage: detail,
                  detailMessage: detail,
                  error: err,
                  result: {
                    ok: false,
                    reason: 'stale',
                    committedCount,
                    failedCount,
                    unsentCount,
                    unknownOutcome: false,
                    savedRows,
                    plan,
                  },
                };
              }

              const detail = unknownOutcome
                ? `To DB · Unknown outcome (${committedCount} committed, ${failedCount} unknown, ${unsentCount} unsent). Reread before retrying.`
                : `To DB · ${committedCount ? 'Partial write' : 'Write failed'} (${committedCount} committed, ${failedCount} failed, ${unsentCount} unsent).`;
              return {
                tone: 'error',
                toastMessage: detail,
                detailMessage: detail,
                error: err,
                result: {
                  ok: false,
                  reason: unknownOutcome ? 'unknown-outcome' : 'partial-write',
                  committedCount,
                  failedCount,
                  unsentCount,
                  unknownOutcome,
                  savedRows,
                  error: err?.message || detail,
                  plan,
                },
              };
            }
            if (err?.code === 'DRIFT_ABORT') {
              const detail = `To DB · Aborted on drift (0 committed, 0 failed, ${approvedRows.length} unsent). Re-preview before retrying.`;
              return {
                tone: 'warning',
                toastMessage: detail,
                detailMessage: detail,
                result: {
                  ok: false,
                  reason: 'stale',
                  committedCount: 0,
                  failedCount: 0,
                  unsentCount: approvedRows.length,
                  unknownOutcome: false,
                  savedRows: [],
                  plan,
                },
              };
            }
            throw err;
          }

          // Record confirmed versions strictly under the original requestEpoch scope
          recordSyncedVersions(requestEpoch, res.rows || []);
          const saved = res.upsertedCount ?? approvedRows.length;
          const toastMessage = `To DB · ${saved} element${saved === 1 ? '' : 's'} saved (${plan.counts.unchangedCount} unchanged)`;
          const detailMessage = `${toastMessage} in [${projectCode}] (GlobalId-scoped).`;
          return {
            tone: 'success',
            toastMessage,
            detailMessage,
            result: {
              ok: true,
              upsertedCount: saved,
              unchangedCount: plan.counts.unchangedCount,
              rows: res.rows || [],
              plan,
              summaryText: detailMessage,
            },
          };
        }

        captureKnownTags();

        const taggedElements = api.getEffectiveTaggedElements?.() || [];
        const rows = extractRegistryUpsertRows(taggedElements, {
          deriveEscAccWhenBlank: cfg.deriveEscAccWhenBlank,
        });
        const deleteTags = getPendingDeletedTags();
        if (rows.length === 0 && deleteTags.length === 0) {
          return {
            tone: 'warning',
            toastMessage: 'To DB · No tagged elements',
            detailMessage: 'To DB · No tagged elements',
            result: { ok: false, reason: 'no-tags' },
          };
        }
        if (
          deleteTags.length > 0 &&
          !skipDeleteConfirm &&
          typeof globalThis.window?.confirm === 'function'
        ) {
          const ok = globalThis.window.confirm(
            `Save ${rows.length} tag(s) and delete ${deleteTags.length} removed tag(s) from [${projectCode}]?`,
          );
          if (!ok) {
            return {
              tone: 'warning',
              toastMessage: 'To DB · Cancelled',
              detailMessage: 'To DB · Cancelled',
              result: { ok: false, reason: 'cancelled' },
            };
          }
        }

        const res = await client.upsertRows(projectCode, rows, { deleteTags, signal });
        for (const tag of deleteTags) {
          knownSessionTags.delete(normalizeUniqueTagKey(tag));
        }
        const saved = res.upsertedCount ?? rows.length;
        const deleted = res.deletedCount ?? deleteTags.length;
        let toastMessage;
        if (saved > 0 && deleted > 0) {
          toastMessage = `To DB · ${saved} saved, ${deleted} deleted`;
        } else if (deleted > 0) {
          toastMessage = `To DB · ${deleted} tag${deleted === 1 ? '' : 's'} deleted`;
        } else {
          toastMessage = `To DB · ${saved} tag${saved === 1 ? '' : 's'} saved`;
        }
        const detailMessage = `${toastMessage} in [${projectCode}].`;
        return {
          tone: 'success',
          toastMessage,
          detailMessage,
          result: { ok: true, upsertedCount: saved, deletedCount: deleted, summaryText: detailMessage },
        };
      },
    );
  }

  async function testCurrentConnection() {
    return runSyncOperation('test', 'DB Test', { openSettingsIfMissing: true }, async ({ cfg, client, signal }) => {
      const res = await client.testConnection({ signal });
      if (res.ok) {
        const toastMessage = `DB Test · Connected (${res.latencyMs} ms)`;
        return {
          tone: 'success',
          toastMessage,
          detailMessage: `${toastMessage}. Project: ${res.projectCode || cfg.projectCode || 'DEFAULT'}.`,
          result: { ok: true, latencyMs: res.latencyMs },
        };
      }
      const err = new Error(res.error || 'Connection failed');
      err.status = res.status;
      err.code = res.code;
      throw err;
    });
  }

  function ensureModalDom() {
    if (modalBackdrop || typeof document === 'undefined') return;

    modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'tray-supabase-sync-modal';
    modalBackdrop.style.cssText =
      'position:fixed;inset:0;z-index:260;display:none;align-items:center;justify-content:center;' +
      'background:rgba(2,6,23,0.72);backdrop-filter:blur(4px);font:12px/1.4 system-ui,-apple-system,sans-serif;';

    for (const ev of ['pointerdown', 'pointerup', 'click', 'dblclick', 'wheel', 'keydown']) {
      modalBackdrop.addEventListener(ev, (e) => e.stopPropagation());
    }

    const panel = document.createElement('div');
    panel.style.cssText =
      'width:min(360px,calc(100vw - 24px));background:#0f172a;color:#e2e8f0;border:1px solid #334155;' +
      'border-radius:8px;padding:14px;box-shadow:0 20px 48px rgba(0,0,0,0.65);display:flex;flex-direction:column;gap:10px;';

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:4px;';
    const title = document.createElement('div');
    title.textContent = 'Supabase Registry';
    title.style.cssText = 'font-size:13px;font-weight:700;color:#f8fafc;letter-spacing:0.01em;';
    const btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.textContent = '×';
    btnClose.setAttribute('aria-label', 'Close');
    btnClose.style.cssText =
      'background:transparent;color:#94a3b8;border:none;border-radius:4px;padding:2px 6px;font-size:15px;line-height:1;cursor:pointer;';
    btnClose.addEventListener('click', closeDialog);
    header.append(title, btnClose);

    const mkField = (labelText, inputEl) => {
      const wrap = document.createElement('label');
      wrap.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-size:11px;color:#cbd5e1;font-weight:600;';
      const span = document.createElement('span');
      span.textContent = labelText;
      wrap.append(span, inputEl);
      return wrap;
    };

    const inputCss =
      'width:100%;box-sizing:border-box;background:#1e293b;color:#f8fafc;border:1px solid #475569;' +
      'border-radius:4px;padding:6px 8px;font:12px/1.3 monospace;';

    emailInput = document.createElement('input');
    emailInput.type = 'email';
    emailInput.placeholder = 'engineer@company.com';
    emailInput.style.cssText = inputCss;

    passwordInput = document.createElement('input');
    passwordInput.type = 'password';
    passwordInput.placeholder = 'Password';
    passwordInput.style.cssText = inputCss;

    const btnSignIn = document.createElement('button');
    btnSignIn.type = 'button';
    btnSignIn.textContent = 'Sign in';
    btnSignIn.style.cssText =
      'width:100%;background:#0284c7;color:#f8fafc;border:none;border-radius:4px;padding:7px 12px;font-size:12px;font-weight:700;cursor:pointer;margin-top:2px;';
    const submitSignIn = async () => {
      const res = await signIn(emailInput.value, passwordInput.value);
      if (res.ok && pendingActionAfterAuth && authorizedConnections.length === 1) {
        await selectConnection(authorizedConnections[0].id, { confirm: true });
      }
    };
    btnSignIn.addEventListener('click', () => {
      void submitSignIn();
    });
    passwordInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void submitSignIn();
      }
    });

    authSection = document.createElement('div');
    authSection.style.cssText = 'display:flex;flex-direction:column;gap:8px;';
    authSection.append(mkField('Email', emailInput), mkField('Password', passwordInput), btnSignIn);

    accountSummary = document.createElement('div');
    accountSummary.style.cssText = 'font-size:11px;color:#7dd3fc;font-weight:600;';

    connectionSelect = document.createElement('select');
    connectionSelect.style.cssText = inputCss.replace('monospace', 'system-ui,sans-serif');
    connectionSelect.addEventListener('change', () => {
      void selectConnection(connectionSelect.value, { confirm: false });
    });

    const destActions = document.createElement('div');
    destActions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;';
    confirmDestBtn = document.createElement('button');
    confirmDestBtn.type = 'button';
    confirmDestBtn.textContent = 'Confirm / Switch';
    confirmDestBtn.style.cssText =
      'background:#0f766e;color:#f0fdfa;border:none;border-radius:4px;padding:5px 10px;font-size:11px;font-weight:600;cursor:pointer;';
    confirmDestBtn.addEventListener('click', () => {
      void selectConnection(connectionSelect.value, { confirm: true });
    });

    signOutBtn = document.createElement('button');
    signOutBtn.type = 'button';
    signOutBtn.textContent = 'Sign out';
    signOutBtn.style.cssText =
      'background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:4px;padding:5px 10px;font-size:11px;cursor:pointer;';
    signOutBtn.addEventListener('click', () => {
      void signOut();
    });
    destActions.append(confirmDestBtn, signOutBtn);

    destSection = document.createElement('div');
    destSection.style.cssText = 'display:none;flex-direction:column;gap:8px;';

    loadedModelSelect = document.createElement('select');
    loadedModelSelect.style.cssText = connectionSelect.style.cssText;
    loadedModelSelect.addEventListener('change', () => {
      selectSourceModel('', { modelId: loadedModelSelect.value });
    });
    sourceModelSelect = document.createElement('select');
    sourceModelSelect.style.cssText = inputCss.replace('monospace', 'system-ui,sans-serif');
    sourceModelSelect.addEventListener('change', () => {
      const binding = selectSourceModel(sourceModelSelect.value, { modelId: loadedModelSelect.value });
      if (binding.ok && binding.sourceModelId) {
        reportStatus('Model and source selected.', 'info', { showToastNotice: false });
      }
    });
    btnNewSourceModel = document.createElement('button');
    btnNewSourceModel.type = 'button';
    btnNewSourceModel.textContent = '+ New Source';
    btnNewSourceModel.style.cssText =
      'background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:4px;padding:4px 8px;font-size:11px;cursor:pointer;flex:none;';
    btnNewSourceModel.addEventListener('click', async () => {
      const defaultLabel = ctx?.loadedModels?.[0]?.name || 'Model Source';
      const label = typeof window?.prompt === 'function' ? window.prompt('New logical source model label:', defaultLabel) : defaultLabel;
      if (!label || !label.trim()) return;
      const res = await createSourceModel(label.trim());
      if (res.ok) reportStatus(`Created source model "${res.source.label}".`, 'success', { showToastNotice: false });
      else reportStatus('Failed to create source model.', 'error');
    });
    const sourceRow = document.createElement('div');
    sourceRow.style.cssText = 'display:flex;gap:6px;align-items:center;';
    sourceRow.append(sourceModelSelect, btnNewSourceModel);

    destSection.append(
      accountSummary,
      mkField('Authorized Destination', connectionSelect),
      mkField('Loaded IFC', loadedModelSelect),
      mkField('Logical Source Model (GlobalId scope)', sourceRow),
      destActions,
    );

    legacyNoticeEl = document.createElement('div');
    legacyNoticeEl.style.cssText =
      'display:none;align-items:center;justify-content:space-between;gap:8px;background:#451a03;' +
      'border:1px solid #b45309;border-radius:4px;padding:6px 8px;font-size:11px;color:#fde68a;';
    const legacyMsg = document.createElement('span');
    legacyMsg.textContent = 'Legacy local Supabase URL/key found in browser storage (ignored).';
    const btnCleanLegacy = document.createElement('button');
    btnCleanLegacy.type = 'button';
    btnCleanLegacy.textContent = 'Remove';
    btnCleanLegacy.style.cssText =
      'background:#78350f;color:#fef3c7;border:1px solid #b45309;border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;flex:none;';
    btnCleanLegacy.addEventListener('click', () => {
      clearLegacyCredentials();
      reportStatus('Removed legacy local Supabase credentials.', 'success', { showToastNotice: false });
    });
    legacyNoticeEl.append(legacyMsg, btnCleanLegacy);

    conflictSelect = document.createElement('select');
    conflictSelect.style.cssText = inputCss.replace('monospace', 'system-ui,sans-serif');
    const optPreferRemote = document.createElement('option');
    optPreferRemote.value = 'prefer-remote';
    optPreferRemote.textContent = 'Master DB wins (overwrite differing local)';
    const optFillEmpty = document.createElement('option');
    optFillEmpty.value = 'fill-empty';
    optFillEmpty.textContent = 'Fill empty only (keep existing local)';
    conflictSelect.append(optPreferRemote, optFillEmpty);

    const checkLabel = document.createElement('label');
    checkLabel.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:11px;color:#cbd5e1;cursor:pointer;';
    deriveCheckbox = document.createElement('input');
    deriveCheckbox.type = 'checkbox';
    const checkText = document.createElement('span');
    checkText.textContent = 'Auto-derive ESC/ACC (.01. -> Bandeja, .02. -> Accesorio) when DB value is blank';
    checkLabel.append(deriveCheckbox, checkText);

    statusBox = document.createElement('div');
    statusBox.style.cssText =
      'background:#020617;border:1px solid #334155;border-radius:4px;padding:8px 10px;font-size:11px;color:#cbd5e1;min-height:18px;word-break:break-word;';
    statusBox.textContent = 'Ready.';

    const footer = document.createElement('div');
    modalFooter = footer;
    footer.style.cssText = 'display:none;align-items:center;justify-content:flex-end;gap:6px;padding-top:4px;';

    const btnTest = document.createElement('button');
    modalBtnTest = btnTest;
    btnTest.type = 'button';
    btnTest.textContent = 'Test Connection';
    btnTest.style.cssText =
      'background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:4px;padding:5px 8px;font-size:11px;font-weight:600;cursor:pointer;';
    btnTest.addEventListener('click', () => {
      void testCurrentConnection();
    });

    const btnSave = document.createElement('button');
    btnSave.type = 'button';
    btnSave.textContent = 'Save Preferences';
    btnSave.style.cssText =
      'background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:4px;padding:5px 8px;font-size:11px;font-weight:600;cursor:pointer;';
    btnSave.addEventListener('click', () => {
      readFormIntoConfig();
      reportStatus('Saved synchronization preferences.', 'success', { showToastNotice: false });
    });

    const btnPush = document.createElement('button');
    modalBtnPush = btnPush;
    btnPush.type = 'button';
    btnPush.textContent = SUPABASE_SYNC_COMMANDS.toDb.label;
    btnPush.title = SUPABASE_SYNC_COMMANDS.toDb.tooltip;
    btnPush.style.cssText =
      'background:#0f766e;color:#f0fdfa;border:none;border-radius:4px;padding:6px 12px;font-size:11px;font-weight:600;cursor:pointer;';
    btnPush.addEventListener('click', () => {
      void SUPABASE_SYNC_COMMANDS.toDb.run(api, { openSettingsIfMissing: false });
    });

    const btnSync = document.createElement('button');
    modalBtnSync = btnSync;
    btnSync.type = 'button';
    btnSync.textContent = SUPABASE_SYNC_COMMANDS.fromDb.label;
    btnSync.title = SUPABASE_SYNC_COMMANDS.fromDb.tooltip;
    btnSync.style.cssText =
      'background:#0284c7;color:#f8fafc;border:none;border-radius:4px;padding:6px 12px;font-size:11px;font-weight:700;cursor:pointer;';
    btnSync.addEventListener('click', () => {
      void SUPABASE_SYNC_COMMANDS.fromDb.run(api, { openSettingsIfMissing: false });
    });
    footer.append(btnPush, btnSync);

    optionsDetails = document.createElement('details');
    optionsDetails.style.cssText = 'display:none;font-size:11px;color:#94a3b8;';
    const optionsSummary = document.createElement('summary');
    optionsSummary.textContent = 'Sync options';
    optionsSummary.style.cssText = 'cursor:pointer;user-select:none;padding:2px 0;color:#cbd5e1;font-weight:600;';
    const optionsBody = document.createElement('div');
    optionsBody.style.cssText = 'display:flex;flex-direction:column;gap:8px;padding-top:8px;';
    const optBtns = document.createElement('div');
    optBtns.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';
    optBtns.append(btnTest, btnSave);
    optionsBody.append(mkField('Conflict Mode', conflictSelect), checkLabel, optBtns);
    optionsDetails.append(optionsSummary, optionsBody);

    panel.append(
      header,
      legacyNoticeEl,
      authSection,
      destSection,
      optionsDetails,
      statusBox,
      footer,
    );
    modalBackdrop.appendChild(panel);

    modalBackdrop.addEventListener('click', (e) => {
      if (e.target === modalBackdrop) {
        pendingActionAfterAuth = null;
        closeDialog();
      }
    });
    modalBackdrop.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        pendingActionAfterAuth = null;
        closeDialog();
      }
    });

    (document.getElementById('app') || document.body).appendChild(modalBackdrop);
  }

  function syncModalState() {
    if (!modalBackdrop) return;
    const signedIn = Boolean(sessionState?.accessToken);
    authSection.style.display = signedIn ? 'none' : 'flex';
    destSection.style.display = signedIn ? 'flex' : 'none';
    if (optionsDetails) optionsDetails.style.display = signedIn ? 'block' : 'none';
    if (modalFooter) modalFooter.style.display = signedIn ? 'flex' : 'none';
    if (legacyNoticeEl) {
      legacyNoticeEl.style.display = hasLegacyCredentials() ? 'flex' : 'none';
    }
    if (signedIn) {
      const activeConn = getActiveConnection();
      accountSummary.textContent = `Signed in: ${sessionState.user?.email || 'authenticated'}${
        activeConn ? ` · Active: ${activeConn.label} (${activeConn.projectCode})` : ''
      }`;
      connectionSelect.innerHTML = '';
      for (const c of authorizedConnections) {
        const opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = `${c.label} (${c.projectCode}) · ${c.canWrite ? 'Read/Write' : 'Read-only'}`;
        if (c.id === activeConnectionId) opt.selected = true;
        connectionSelect.appendChild(opt);
      }
      validateBinding();
      const models = ctx.loadedModels || [];
      loadedModelSelect.innerHTML = '';
      const selectedId = activeBoundModelId || (models.length === 1 ? getLoadedModelId(models[0]) : '');
      if (models.length !== 1) {
        const prompt = document.createElement('option');
        prompt.value = '';
        prompt.textContent = models.length ? 'Select loaded IFC' : 'Load an IFC first';
        loadedModelSelect.appendChild(prompt);
      }
      for (const entry of models) {
        const option = document.createElement('option');
        option.value = getLoadedModelId(entry);
        option.textContent = entry.name || option.value;
        option.selected = option.value === selectedId;
        loadedModelSelect.appendChild(option);
      }
      loadedModelSelect.disabled = models.length < 2;
      sourceModelSelect.disabled = !selectedId || sourceState !== 'ready' || !sourceModels.length;
      btnNewSourceModel.disabled = !selectedId || sourceState !== 'ready' || !activeConn?.canWrite;
      if (sourceModelSelect) {
        sourceModelSelect.innerHTML = '';
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = sourceState === 'error' ? 'Load failed — retry Confirm / Switch'
          : sourceState === 'loading' ? 'Loading sources…'
          : sourceState === 'idle' ? 'Confirm a destination'
          : sourceModels.length ? 'Select logical source' : 'No sources yet — use + New Source';
        sourceModelSelect.appendChild(placeholder);
        for (const s of sourceModels) {
          const opt = document.createElement('option');
          opt.value = s.id;
          opt.textContent = s.label;
          if (s.id === activeSourceModelId) opt.selected = true;
          sourceModelSelect.appendChild(opt);
        }
      }
    }
  }

  function openDialog(initialMessage = '') {
    ensureModalDom();
    if (!modalBackdrop) return;
    const cfg = getConfig();
    conflictSelect.value = cfg.conflictMode;
    deriveCheckbox.checked = cfg.deriveEscAccWhenBlank;
    syncModalState();

    const taggedCount = (api.getEffectiveTaggedElements?.() || []).length;
    if (initialMessage) {
      reportStatus(initialMessage, 'warning', { showToastNotice: false });
    } else if (sessionState?.accessToken && getActiveConnection()) {
      const activeConn = getActiveConnection();
      statusBox.textContent = `Active destination: ${activeConn.label} (${activeConn.projectCode}). Loaded model has ${taggedCount} tagged element(s).`;
      statusBox.style.borderColor = '#334155';
      statusBox.style.color = '#cbd5e1';
    } else if (isConfigured()) {
      statusBox.textContent = 'Sign in with your authorized account to access the Supabase Tag Registry.';
      statusBox.style.borderColor = '#334155';
      statusBox.style.color = '#cbd5e1';
    } else {
      statusBox.textContent =
        'Central Supabase configuration missing (VITE_SUPABASE_CENTRAL_URL / VITE_SUPABASE_CENTRAL_PUBLISHABLE_KEY).';
      statusBox.style.borderColor = '#334155';
      statusBox.style.color = '#cbd5e1';
    }

    modalBackdrop.style.display = 'flex';
    if (sessionState?.accessToken && activeConnectionId && ['idle', 'error'].includes(sourceState)) {
      void refreshSourceModels();
    }
    (sessionState?.accessToken ? connectionSelect : emailInput).focus();
  }

  function closeDialog() {
    if (modalBackdrop) {
      modalBackdrop.style.display = 'none';
    }
  }

  const syncApi = {
    commands: SUPABASE_SYNC_COMMANDS,
    isBusy: () => busy,
    isConfigured,
    isSignedIn: () => Boolean(sessionState?.accessToken),
    getSession: () => (sessionState ? { user: sessionState.user, expiresAt: sessionState.expiresAt } : null),
    getAuthorizedConnections: () => authorizedConnections.slice(),
    getActiveConnection,
    hasLegacyCredentials,
    clearLegacyCredentials,
    signIn,
    signOut,
    selectConnection,
    refreshDestinations,
    refreshSourceModels,
    createSourceModel,
    selectSourceModel,
    getActiveSourceModelId: () => activeSourceModelId,
    getActiveBoundModelId: () => activeBoundModelId,
    getSourceModels: () => sourceModels.slice(),
    getEligibleSyncElements,
    captureKnownTags,
    getPendingDeletedTags,
    getConfig,
    saveConfig,
    clearConfig,
    synchronize,
    pushToRegistry,
    testConnection: testCurrentConnection,
    cancel: cancelActiveOperation,
    dismissToast: hideToast,
    openDialog,
    closeDialog,
  };

  api.supabaseSync = syncApi;
  if (ctx) ctx.supabaseSync = syncApi;
  return syncApi;
}
