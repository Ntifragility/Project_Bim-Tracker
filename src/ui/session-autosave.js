// src/ui/session-autosave.js
// Cable Tray Automatic Local Recovery Adapter backed by the reusable IndexedDB store
// (`packages/viewer-core/src/local-recovery-store.js`).
//
// - Captures tag, property, and appearance edits (including explicit clears and removals).
// - Saves after ~500 ms of inactivity and periodically (5 s) during continuous editing.
// - Matches backups by module ('cable-tray'), user/local workspace, project (when available),
//   and original IFC content SHA-256 fingerprint. Never stores credentials or makes network calls.
// - On reopening the same IFC, offers explicit "Restore" or "Continue without restoring"
//   plus "Discard backup". Preserves backups until explicitly discarded (including after export or DB sync).
// - Shows live saving / saved / failed status and keeps export available if storage fails.

import {
  computeContentFingerprint,
  buildRecoveryKey,
  createLocalRecoveryStore,
  createRecoveryScheduler,
} from 'viewer-core';
import { getAssignmentKey, ifcEditElementKey } from './helpers.js';

const MODULE_ID = 'cable-tray';

function formatRelativeAge(timestampMs) {
  const diffSec = Math.max(0, Math.round((Date.now() - Number(timestampMs || 0)) / 1000));
  if (diffSec < 60) return 'just now';
  const min = Math.round(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}

/**
 * Serializes Cable Tray edits (tags, properties, appearance, including explicit clears)
 * for a single model. Never includes credentials or ComponentId synthesis.
 */
export function serializeCableTrayRecoveryPayload({
  modelId,
  tagAssignments = new Map(),
  pendingIfcPropertyEdits = new Map(),
  pendingIfcColorEdits = new Map(),
  pattern = null,
} = {}) {
  const tags = [];
  for (const a of tagAssignments.values()) {
    if (!a || String(a.modelId) !== String(modelId)) continue;
    tags.push({
      localId: Number(a.localId),
      globalId: String(a.globalId || ''),
      systemTag: String(a.systemTag ?? ''),
      elementTag: String(a.elementTag ?? ''),
      plano: String(a.plano ?? ''),
      rev: String(a.rev ?? ''),
      subTipo: String(a.subTipo ?? ''),
      escAcc: String(a.escAcc ?? ''),
      tension: String(a.tension ?? ''),
      tipoMaterial: String(a.tipoMaterial ?? ''),
      elementKind: String(a.elementKind ?? ''),
      typeCode: String(a.typeCode ?? ''),
      sequenceNumber: String(a.sequenceNumber ?? ''),
      schemeVersion: String(a.schemeVersion ?? ''),
      originalIfcTag: String(a.originalIfcTag ?? ''),
      delete: Boolean(a.delete === true),
    });
  }

  const propertyEdits = [];
  for (const e of pendingIfcPropertyEdits.values()) {
    if (!e || String(e.modelId) !== String(modelId)) continue;
    propertyEdits.push({
      localId: Number(e.localId),
      propertySet: String(e.propertySet ?? ''),
      property: String(e.property ?? ''),
      valueType: String(e.valueType ?? 'IFCLABEL'),
      value: e.value ?? '',
    });
  }

  const colorEdits = [];
  for (const c of pendingIfcColorEdits.values()) {
    if (!c || String(c.modelId) !== String(modelId)) continue;
    colorEdits.push({
      localId: Number(c.localId),
      color: String(c.color ?? ''),
      transparency: Number(c.transparency ?? 0),
    });
  }

  return {
    tags,
    propertyEdits,
    colorEdits,
    pattern: pattern
      ? {
          prefix: String(pattern.prefix || ''),
          start: Number(pattern.start || 1),
          digits: Number(pattern.digits || 2),
        }
      : null,
  };
}

export function initSessionAutosave(
  ctx,
  dom,
  api,
  {
    storeImpl = null,
    debounceMs = 500,
    maxIntervalMs = 5000,
    getScopeContext = null,
    promptRestore = null,
  } = {},
) {
  const store = storeImpl || createLocalRecoveryStore();
  const fingerprintByModelId = new Map(); // modelId -> Promise<string> | string
  let bannerEl = null;
  let statusEl = null;
  let lastStatus = { state: 'idle', error: '', savedAt: 0 };

  function resolveScope() {
    if (typeof getScopeContext === 'function') {
      const s = getScopeContext() || {};
      return {
        workspaceId: String(s.workspaceId || 'local-workspace'),
        projectId: String(s.projectId || 'local'),
      };
    }
    const cfg = api.supabaseSync?.getConfig?.() || {};
    const projectId = String(cfg.projectCode || cfg.connectionId || 'local').trim() || 'local';
    // Never read or store tokens/credentials — only a non-sensitive workspace identifier
    const workspaceId = String(api.supabaseSync?.getWorkspaceId?.() || 'local-workspace').trim() || 'local-workspace';
    return { workspaceId, projectId };
  }

  async function getFingerprintForModelEntry(modelEntry) {
    if (!modelEntry) return '';
    const modelId = String(modelEntry.model?.modelId || modelEntry.model?.uuid || modelEntry.uuid || '').trim();
    if (!modelId) return '';
    if (fingerprintByModelId.has(modelId)) {
      return fingerprintByModelId.get(modelId);
    }
    const bytes = modelEntry.sourceIfcBytes;
    const fp = bytes
      ? await computeContentFingerprint(bytes)
      : `meta:${String(modelEntry.name || modelId)}:${Number(modelEntry.byteLength || 0)}`;
    fingerprintByModelId.set(modelId, fp);
    return fp;
  }

  function ensureStatusBadge() {
    if (statusEl || typeof document === 'undefined') return;
    const el = document.createElement('div');
    el.id = 'tray-local-recovery-status';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.style.cssText =
      'position:fixed;left:14px;bottom:28px;z-index:115;display:none;align-items:center;gap:6px;' +
      'padding:3px 8px;border-radius:4px;font:11px/1.3 system-ui,-apple-system,sans-serif;' +
      'background:rgba(15,23,42,0.88);color:#cbd5e1;border:1px solid #334155;pointer-events:none;';
    (document.getElementById('app') || document.body).appendChild(el);
    statusEl = el;
  }

  function renderStatus(next) {
    lastStatus = { ...lastStatus, ...next };
    ensureStatusBadge();
    if (!statusEl) return;
    if (next.state === 'saving') {
      statusEl.style.display = 'inline-flex';
      statusEl.style.borderColor = '#0284c7';
      statusEl.style.color = '#bae6fd';
      statusEl.textContent = 'Local backup: Saving…';
    } else if (next.state === 'saved') {
      statusEl.style.display = 'inline-flex';
      statusEl.style.borderColor = '#0f766e';
      statusEl.style.color = '#99f6e4';
      statusEl.textContent = 'Local backup: Saved';
    } else if (next.state === 'failed') {
      statusEl.style.display = 'inline-flex';
      statusEl.style.borderColor = '#b91c1c';
      statusEl.style.color = '#fecaca';
      statusEl.textContent = 'Local backup: Failed (IFC export still available)';
    } else {
      statusEl.style.display = 'none';
    }
  }

  function dismissBanner() {
    if (bannerEl) {
      bannerEl.remove();
      bannerEl = null;
    }
  }

  function showRecoveryPromptBanner({ modelName, totalEdits, updatedAt, onRestore, onContinue, onDiscard }) {
    if (typeof document === 'undefined') return;
    dismissBanner();

    const ribbon = document.getElementById('ribbon');
    const topPx = ribbon ? Math.ceil(ribbon.getBoundingClientRect().bottom) + 12 : 160;

    const el = document.createElement('div');
    el.id = 'tray-session-restore-banner';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Local backup available');
    el.style.cssText =
      `position:fixed;top:${topPx}px;right:18px;z-index:135;display:flex;align-items:center;flex-wrap:wrap;gap:8px;` +
      'background:rgba(15,23,42,0.97);color:#e2e8f0;border:1px solid #38bdf8;border-radius:6px;' +
      'padding:9px 12px;font:12px/1.35 system-ui,-apple-system,sans-serif;' +
      'box-shadow:0 10px 28px rgba(0,0,0,0.5);max-width:560px;';

    for (const ev of ['pointerdown', 'pointerup', 'click']) {
      el.addEventListener(ev, (e) => e.stopPropagation());
    }

    const msg = document.createElement('span');
    msg.textContent = `Local backup found for ${modelName}: ${totalEdits} edit${totalEdits === 1 ? '' : 's'} (saved ${formatRelativeAge(updatedAt)}).`;

    const btnRestore = document.createElement('button');
    btnRestore.type = 'button';
    btnRestore.textContent = 'Restore';
    btnRestore.style.cssText =
      'background:#0284c7;color:#ffffff;border:none;border-radius:4px;' +
      'padding:4px 10px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;';
    btnRestore.addEventListener('click', async () => {
      dismissBanner();
      await onRestore?.();
    });

    const btnContinue = document.createElement('button');
    btnContinue.type = 'button';
    btnContinue.textContent = 'Continue without restoring';
    btnContinue.style.cssText =
      'background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:4px;' +
      'padding:4px 9px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;';
    btnContinue.addEventListener('click', () => {
      dismissBanner();
      onContinue?.();
    });

    const btnDiscard = document.createElement('button');
    btnDiscard.type = 'button';
    btnDiscard.textContent = 'Discard backup';
    btnDiscard.style.cssText =
      'background:transparent;color:#fca5a5;border:1px solid #7f1d1d;border-radius:4px;' +
      'padding:4px 8px;font-size:11px;cursor:pointer;white-space:nowrap;';
    btnDiscard.addEventListener('click', async () => {
      dismissBanner();
      await onDiscard?.();
    });

    el.append(msg, btnRestore, btnContinue, btnDiscard);
    (document.getElementById('app') || document.body).appendChild(el);
    bannerEl = el;
  }

  async function saveAllLoadedModels({ writeSeq } = {}) {
    const scope = resolveScope();
    const pattern = api.taggingAuxBar?.getPattern?.() || null;

    for (const modelEntry of ctx.loadedModels || []) {
      const modelId = String(modelEntry?.model?.modelId || modelEntry?.model?.uuid || modelEntry?.uuid || '').trim();
      if (!modelId) continue;
      const contentFingerprint = await getFingerprintForModelEntry(modelEntry);
      if (!contentFingerprint) continue;

      const recoveryKey = buildRecoveryKey({
        moduleId: MODULE_ID,
        workspaceId: scope.workspaceId,
        projectId: scope.projectId,
        contentFingerprint,
      });
      const payload = serializeCableTrayRecoveryPayload({
        modelId,
        tagAssignments: ctx.tagAssignments,
        pendingIfcPropertyEdits: ctx.pendingIfcPropertyEdits,
        pendingIfcColorEdits: ctx.pendingIfcColorEdits,
        pattern,
      });

      await store.save({
        recoveryKey,
        moduleId: MODULE_ID,
        workspaceId: scope.workspaceId,
        projectId: scope.projectId,
        contentFingerprint,
        modelName: modelEntry.name || modelId,
        writeSeq,
        updatedAt: Date.now(),
        payload,
      });
    }
  }

  const scheduler = createRecoveryScheduler({
    saveFn: saveAllLoadedModels,
    debounceMs,
    maxIntervalMs,
    onStatus: renderStatus,
  });

  function scheduleSave() {
    scheduler.markDirty();
  }

  async function flushSaveNow() {
    return scheduler.flushNow();
  }

  async function applyRestoredPayload(modelEntry, saved) {
    const modelId = String(modelEntry.model?.modelId || modelEntry.model?.uuid || modelEntry.uuid || '').trim();
    const payload = saved?.payload || {};
    let restoredCount = 0;

    for (const t of payload.tags || []) {
      const localId = Number(t.localId);
      if (!Number.isInteger(localId)) continue;
      const key = getAssignmentKey(modelId, localId);
      ctx.tagAssignments.set(key, {
        ...t,
        modelId,
        localId,
        modelName: modelEntry.name || '',
        source: 'pending',
      });
      restoredCount += 1;
    }

    for (const p of payload.propertyEdits || []) {
      const localId = Number(p.localId);
      if (!Number.isInteger(localId)) continue;
      const key = `${ifcEditElementKey(modelId, localId)}::${p.propertySet}::${p.property}`;
      ctx.pendingIfcPropertyEdits.set(key, { ...p, modelId, localId });
      restoredCount += 1;
    }

    for (const c of payload.colorEdits || []) {
      const localId = Number(c.localId);
      if (!Number.isInteger(localId)) continue;
      const key = ifcEditElementKey(modelId, localId);
      ctx.pendingIfcColorEdits.set(key, { ...c, modelId, localId });
      restoredCount += 1;
    }

    if (payload.pattern) {
      api.taggingAuxBar?.applyPattern?.(payload.pattern);
    }

    api.renderExcelTable?.();
    api.renderPendingIfcEdits?.(`Restored ${restoredCount} local backup edit${restoredCount === 1 ? '' : 's'}.`);
    api.updateTagAssignmentUi?.(
      `Restored ${restoredCount} local backup edit${restoredCount === 1 ? '' : 's'} for ${modelEntry.name}.`,
      'success',
    );
    await api.refreshTaggedTrayHighlights?.();
    await api.refreshFloatingLabels?.();
    api.refreshSelectedPropertiesTag?.();
    api.taggingAuxBar?.syncUi?.();
    api.reviztoToolbar?.update?.();
    api.refreshRibbon?.();
    return restoredCount;
  }

  async function discardBackupForModel(modelEntry) {
    if (!modelEntry) return false;
    const scope = resolveScope();
    const contentFingerprint = await getFingerprintForModelEntry(modelEntry);
    const recoveryKey = buildRecoveryKey({
      moduleId: MODULE_ID,
      workspaceId: scope.workspaceId,
      projectId: scope.projectId,
      contentFingerprint,
    });
    if (!recoveryKey) return false;
    try {
      await store.remove(recoveryKey);
      api.updateTagAssignmentUi?.(`Discarded local backup for ${modelEntry.name}.`, 'info');
      return true;
    } catch (err) {
      renderStatus({ state: 'failed', error: err?.message || String(err) });
      return false;
    }
  }

  async function restoreForModelEntry(modelEntry) {
    if (!modelEntry) return { found: false, restoredCount: 0 };
    const scope = resolveScope();
    const contentFingerprint = await getFingerprintForModelEntry(modelEntry);
    const recoveryKey = buildRecoveryKey({
      moduleId: MODULE_ID,
      workspaceId: scope.workspaceId,
      projectId: scope.projectId,
      contentFingerprint,
    });
    if (!recoveryKey) return { found: false, restoredCount: 0 };

    let saved = null;
    try {
      saved = await store.load(recoveryKey);
    } catch (err) {
      renderStatus({ state: 'failed', error: err?.message || String(err) });
      return { found: false, restoredCount: 0, storageFailed: true };
    }

    const p = saved?.payload || {};
    const totalEdits =
      (Array.isArray(p.tags) ? p.tags.length : 0) +
      (Array.isArray(p.propertyEdits) ? p.propertyEdits.length : 0) +
      (Array.isArray(p.colorEdits) ? p.colorEdits.length : 0);

    if (!saved || totalEdits === 0) {
      return { found: false, restoredCount: 0 };
    }

    // Programmatic callback for automated tests
    if (typeof promptRestore === 'function') {
      const choice = await promptRestore({ modelName: modelEntry.name, totalEdits, updatedAt: saved.updatedAt, saved });
      if (choice === 'restore') {
        const restoredCount = await applyRestoredPayload(modelEntry, saved);
        return { found: true, action: 'restored', restoredCount };
      }
      if (choice === 'discard') {
        await discardBackupForModel(modelEntry);
        return { found: true, action: 'discarded', restoredCount: 0 };
      }
      // 'continue': preserve backup until explicitly discarded
      return { found: true, action: 'continued', restoredCount: 0 };
    }

    // Interactive browser banner: offer Restore, Continue without restoring, or Discard backup
    showRecoveryPromptBanner({
      modelName: modelEntry.name || 'IFC model',
      totalEdits,
      updatedAt: saved.updatedAt,
      onRestore: () => applyRestoredPayload(modelEntry, saved),
      onContinue: () => {
        api.updateTagAssignmentUi?.(`Continued without restoring backup for ${modelEntry.name}.`, 'info');
      },
      onDiscard: () => discardBackupForModel(modelEntry),
    });

    return { found: true, action: 'prompted', totalEdits, restoredCount: 0 };
  }

  // Lifecycle listeners: flush on pagehide / visibilitychange
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('pagehide', () => {
      void flushSaveNow();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        void flushSaveNow();
      }
    });
  }

  const autosaveApi = {
    scheduleSave,
    flushSaveNow,
    restoreForModelEntry,
    discardBackupForModel,
    clearCachedSessionForModel: discardBackupForModel,
    getStatus: () => ({ ...lastStatus }),
    dispose: () => {
      scheduler.dispose();
      dismissBanner();
      if (statusEl) {
        statusEl.remove();
        statusEl = null;
      }
    },
  };

  api.sessionAutosave = autosaveApi;
  return autosaveApi;
}
