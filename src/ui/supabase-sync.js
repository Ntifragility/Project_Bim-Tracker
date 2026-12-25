// src/ui/supabase-sync.js
// Thin UI coordinator & CAD-native dialog for AVEVA-style Supabase Tag Registry synchronization.
// Delegates all network I/O to standalone `supabase-io` and all reconciliation rules to pure `src/tagging/tag-sync.js`.

import { normalizeSupabaseConfig, createSupabaseRegistryClient } from 'supabase-io';
import { computeSyncPlan, extractRegistryUpsertRows } from '../tagging/tag-sync.js';

const STORAGE_KEY = 'covillaf:traySupabaseConfig';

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
    tooltip: 'Pull SUB_TIPO, TENSION, and ESC/ACC from Supabase DB onto all elements sharing each UNIQUE TAG',
    auxTooltip:
      'Pull SUB_TIPO, TENSION, and ESC/ACC from Supabase DB onto all elements sharing each UNIQUE TAG (Right-click for DB Settings)',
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
    url: String(env.VITE_SUPABASE_URL ?? '').trim(),
    anonKey: String(env.VITE_SUPABASE_ANON_KEY ?? '').trim(),
    projectCode: String(env.VITE_SUPABASE_PROJECT ?? '').trim() || 'DEFAULT',
  };
}

function readStoredSettings() {
  if (typeof localStorage === 'undefined') return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoredSettings(settings) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* noop */
  }
}

export function initSupabaseSync(
  ctx,
  api,
  { createClientImpl = createSupabaseRegistryClient, toastDurations = {} } = {},
) {
  const envDefaults = readEnvDefaults();
  const successMs = Number(toastDurations.successMs ?? 3000);
  const errorMs = Number(toastDurations.errorMs ?? 7000);
  let busy = false;
  let activeAbort = null;
  let cancelledByUser = false;
  let modalBackdrop = null;
  let statusBox = null;
  let toastEl = null;
  let toastIcon = null;
  let toastText = null;
  let toastCancelBtn = null;
  let toastDismissBtn = null;
  let toastTimer = null;
  let urlInput = null;
  let keyInput = null;
  let projectInput = null;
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

  function getConfig() {
    const stored = readStoredSettings();
    return {
      url: String(stored.url ?? envDefaults.url ?? '').trim(),
      anonKey: String(stored.anonKey ?? envDefaults.anonKey ?? '').trim(),
      projectCode: String(stored.projectCode ?? envDefaults.projectCode ?? 'DEFAULT').trim() || 'DEFAULT',
      conflictMode: stored.conflictMode === 'fill-empty' ? 'fill-empty' : 'prefer-remote',
      deriveEscAccWhenBlank: stored.deriveEscAccWhenBlank !== false,
    };
  }

  function isConfigured() {
    return normalizeSupabaseConfig(getConfig()).valid;
  }

  function saveConfig(next = {}) {
    const current = getConfig();
    const merged = {
      url: next.url !== undefined ? String(next.url ?? '').trim() : current.url,
      anonKey: next.anonKey !== undefined ? String(next.anonKey ?? '').trim() : current.anonKey,
      projectCode:
        (next.projectCode !== undefined ? String(next.projectCode ?? '').trim() : current.projectCode) ||
        'DEFAULT',
      conflictMode:
        (next.conflictMode ?? current.conflictMode) === 'fill-empty' ? 'fill-empty' : 'prefer-remote',
      deriveEscAccWhenBlank:
        next.deriveEscAccWhenBlank !== undefined
          ? Boolean(next.deriveEscAccWhenBlank)
          : current.deriveEscAccWhenBlank,
    };
    writeStoredSettings(merged);
    api.taggingAuxBar?.syncUi?.();
    api.refreshRibbon?.();
    return merged;
  }

  function clearConfig() {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        /* noop */
      }
    }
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
    if (!urlInput) return getConfig();
    return saveConfig({
      url: urlInput.value,
      anonKey: keyInput.value,
      projectCode: projectInput.value,
      conflictMode: conflictSelect.value,
      deriveEscAccWhenBlank: deriveCheckbox.checked,
    });
  }

  async function runSyncOperation(label, { openSettingsIfMissing = true, missingPrompt = '' } = {}, worker) {
    if (busy) return { ok: false, reason: 'busy' };
    flushPendingPaletteEdits();

    const cfg = modalBackdrop && modalBackdrop.style.display !== 'none' ? readFormIntoConfig() : getConfig();
    const normalized = normalizeSupabaseConfig(cfg);
    if (!normalized.valid) {
      if (openSettingsIfMissing && missingPrompt) {
        openDialog(missingPrompt);
      } else {
        reportStatus(`${label} · Missing configuration`, 'error');
      }
      return { ok: false, reason: 'unconfigured', error: normalized.error };
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      reportStatus(`${label} · Offline`, 'error');
      return { ok: false, reason: 'offline' };
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    activeAbort = controller;
    cancelledByUser = false;
    setBusy(true);
    reportStatus(`${label} · Working...`, 'info', { persistToast: true, canCancel: Boolean(controller) });

    try {
      const client = createClientImpl(normalized.config);
      const outcome = await worker({ cfg, normalized, client, signal: controller?.signal });
      reportStatus(outcome.detailMessage ?? outcome.toastMessage, outcome.tone ?? 'success', {
        toastMessage: outcome.toastMessage,
      });
      return outcome.result;
    } catch (err) {
      const mapped = mapSafeFailure(label, err);
      reportStatus(mapped.message, mapped.tone);
      return { ok: false, reason: mapped.reason, error: mapped.message };
    } finally {
      activeAbort = null;
      cancelledByUser = false;
      setBusy(false);
    }
  }

  async function synchronize({ openSettingsIfMissing = true } = {}) {
    return runSyncOperation(
      SUPABASE_SYNC_COMMANDS.fromDb.label,
      {
        openSettingsIfMissing,
        missingPrompt: 'Enter your Supabase Project URL and Publishable/Anon Key to synchronize tags.',
      },
      async ({ cfg, normalized, client, signal }) => {
        const taggedElements = api.getEffectiveTaggedElements?.() || [];
        if (taggedElements.length === 0) {
          return {
            tone: 'warning',
            toastMessage: 'From DB · No tagged elements',
            detailMessage: 'From DB · No tagged elements',
            result: { ok: false, reason: 'no-tags' },
          };
        }

        const registryRows = await client.fetchByProject(normalized.config.projectCode, { signal });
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
            `${toastMessage} across ${matchedTagCount} UNIQUE TAG(s) from [${normalized.config.projectCode}]` +
            (plan.summary.unmatchedTags.length > 0 ? ` (${plan.summary.unmatchedTags.length} not in DB)` : '') +
            ' — Ctrl+Z to undo.';
        } else if (plan.summary.matchedElements > 0) {
          toastMessage = 'From DB · Already up to date';
          detailMessage = `${toastMessage} (${plan.summary.matchedElements} element(s), ${matchedTagCount} UNIQUE TAGs).`;
        } else {
          tone = 'warning';
          toastMessage = 'From DB · No matching tags';
          detailMessage = `${toastMessage} in [${normalized.config.projectCode}] (${registryRows.length} row(s) in DB).`;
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

  async function pushToRegistry({ openSettingsIfMissing = true } = {}) {
    return runSyncOperation(
      SUPABASE_SYNC_COMMANDS.toDb.label,
      {
        openSettingsIfMissing,
        missingPrompt: 'Configure Supabase connection before pushing model tags to the registry.',
      },
      async ({ cfg, normalized, client, signal }) => {
        const taggedElements = api.getEffectiveTaggedElements?.() || [];
        const rows = extractRegistryUpsertRows(taggedElements, {
          deriveEscAccWhenBlank: cfg.deriveEscAccWhenBlank,
        });
        if (rows.length === 0) {
          return {
            tone: 'warning',
            toastMessage: 'To DB · No tagged elements',
            detailMessage: 'To DB · No tagged elements',
            result: { ok: false, reason: 'no-tags' },
          };
        }

        const res = await client.upsertRows(normalized.config.projectCode, rows, { signal });
        const n = res.upsertedCount;
        const toastMessage = `To DB · ${n} tag${n === 1 ? '' : 's'} saved`;
        const detailMessage = `${toastMessage} to [${normalized.config.projectCode}].`;
        return {
          tone: 'success',
          toastMessage,
          detailMessage,
          result: { ok: true, upsertedCount: n, summaryText: detailMessage },
        };
      },
    );
  }

  async function testCurrentConnection() {
    return runSyncOperation('DB Test', { openSettingsIfMissing: false }, async ({ normalized, client, signal }) => {
      const res = await client.testConnection({ signal });
      if (res.ok) {
        const toastMessage = `DB Test · Connected (${res.latencyMs} ms)`;
        return {
          tone: 'success',
          toastMessage,
          detailMessage: `${toastMessage}. Project: ${normalized.config.projectCode}.`,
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
      'width:min(500px,calc(100vw - 24px));background:#0f172a;color:#e2e8f0;border:1px solid #38bdf8;' +
      'border-radius:8px;padding:16px;box-shadow:0 20px 48px rgba(0,0,0,0.65);display:flex;flex-direction:column;gap:12px;';

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #1e293b;padding-bottom:8px;';
    const title = document.createElement('div');
    title.textContent = 'Supabase Engineering Tag Registry (Compare & Update)';
    title.style.cssText = 'font-size:13px;font-weight:700;color:#f8fafc;letter-spacing:0.01em;';
    const btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.textContent = 'Close';
    btnClose.style.cssText =
      'background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;';
    btnClose.addEventListener('click', closeDialog);
    header.append(title, btnClose);

    const desc = document.createElement('div');
    desc.textContent =
      'Synchronizes SUB_TIPO, TENSION, and ESC/ACC across all 3D elements sharing each UNIQUE TAG in public.tray_tag_registry.';
    desc.style.cssText = 'font-size:11px;color:#94a3b8;';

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

    urlInput = document.createElement('input');
    urlInput.type = 'url';
    urlInput.placeholder = 'https://<project-ref>.supabase.co';
    urlInput.style.cssText = inputCss;

    const keyRow = document.createElement('div');
    keyRow.style.cssText = 'display:flex;gap:6px;align-items:center;';
    keyInput = document.createElement('input');
    keyInput.type = 'password';
    keyInput.placeholder = 'Supabase anon / publishable key';
    keyInput.style.cssText = inputCss;
    const btnReveal = document.createElement('button');
    btnReveal.type = 'button';
    btnReveal.textContent = 'Show';
    btnReveal.style.cssText =
      'background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:4px;padding:6px 8px;font-size:11px;cursor:pointer;white-space:nowrap;';
    btnReveal.addEventListener('click', () => {
      const nextType = keyInput.type === 'password' ? 'text' : 'password';
      keyInput.type = nextType;
      btnReveal.textContent = nextType === 'password' ? 'Show' : 'Hide';
    });
    keyRow.append(keyInput, btnReveal);

    const twoCol = document.createElement('div');
    twoCol.style.cssText = 'display:grid;grid-template-columns:1fr 1.4fr;gap:10px;';

    projectInput = document.createElement('input');
    projectInput.type = 'text';
    projectInput.placeholder = 'DEFAULT';
    projectInput.style.cssText = inputCss;

    conflictSelect = document.createElement('select');
    conflictSelect.style.cssText = inputCss.replace('monospace', 'system-ui,sans-serif');
    const optPreferRemote = document.createElement('option');
    optPreferRemote.value = 'prefer-remote';
    optPreferRemote.textContent = 'Master DB wins (overwrite differing local)';
    const optFillEmpty = document.createElement('option');
    optFillEmpty.value = 'fill-empty';
    optFillEmpty.textContent = 'Fill empty only (keep existing local)';
    conflictSelect.append(optPreferRemote, optFillEmpty);

    twoCol.append(
      mkField('Project Code (project_code)', projectInput),
      mkField('Conflict Mode', conflictSelect),
    );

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
    footer.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:4px;';

    const leftBtns = document.createElement('div');
    leftBtns.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';
    const btnTest = document.createElement('button');
    modalBtnTest = btnTest;
    btnTest.type = 'button';
    btnTest.textContent = 'Test Connection';
    btnTest.style.cssText =
      'background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:4px;padding:6px 10px;font-size:11px;font-weight:600;cursor:pointer;';
    btnTest.addEventListener('click', () => {
      void testCurrentConnection();
    });

    const btnSave = document.createElement('button');
    btnSave.type = 'button';
    btnSave.textContent = 'Save Settings';
    btnSave.style.cssText =
      'background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:4px;padding:6px 10px;font-size:11px;font-weight:600;cursor:pointer;';
    btnSave.addEventListener('click', () => {
      const saved = readFormIntoConfig();
      const check = normalizeSupabaseConfig(saved);
      if (check.valid) {
        reportStatus(`Saved Supabase settings for project "${check.config.projectCode}".`, 'success');
      } else {
        reportStatus(`Saved draft settings (${check.error})`, 'warning');
      }
    });
    leftBtns.append(btnTest, btnSave);

    const rightBtns = document.createElement('div');
    rightBtns.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';

    const btnPush = document.createElement('button');
    modalBtnPush = btnPush;
    btnPush.type = 'button';
    btnPush.textContent = SUPABASE_SYNC_COMMANDS.toDb.label;
    btnPush.title = SUPABASE_SYNC_COMMANDS.toDb.tooltip;
    btnPush.style.cssText =
      'background:#0f766e;color:#f0fdfa;border:none;border-radius:4px;padding:6px 10px;font-size:11px;font-weight:600;cursor:pointer;';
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
    rightBtns.append(btnPush, btnSync);

    footer.append(leftBtns, rightBtns);

    panel.append(
      header,
      desc,
      mkField('Supabase Project URL', urlInput),
      mkField('Publishable / Anon Key', keyRow),
      twoCol,
      checkLabel,
      statusBox,
      footer,
    );
    modalBackdrop.appendChild(panel);

    modalBackdrop.addEventListener('click', (e) => {
      if (e.target === modalBackdrop) closeDialog();
    });
    modalBackdrop.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeDialog();
      }
    });

    (document.getElementById('app') || document.body).appendChild(modalBackdrop);
  }

  function openDialog(initialMessage = '') {
    ensureModalDom();
    if (!modalBackdrop) return;
    const cfg = getConfig();
    urlInput.value = cfg.url;
    keyInput.value = cfg.anonKey;
    projectInput.value = cfg.projectCode;
    conflictSelect.value = cfg.conflictMode;
    deriveCheckbox.checked = cfg.deriveEscAccWhenBlank;

    const taggedCount = (api.getEffectiveTaggedElements?.() || []).length;
    if (initialMessage) {
      reportStatus(initialMessage, 'warning');
    } else if (isConfigured()) {
      statusBox.textContent = `Configured for project "${cfg.projectCode}". Loaded model currently has ${taggedCount} tagged element(s).`;
      statusBox.style.borderColor = '#334155';
      statusBox.style.color = '#cbd5e1';
    } else {
      statusBox.textContent =
        'Enter your Supabase URL and Anon Key (or define VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.local).';
      statusBox.style.borderColor = '#334155';
      statusBox.style.color = '#cbd5e1';
    }

    modalBackdrop.style.display = 'flex';
    (cfg.url ? projectInput : urlInput).focus();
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
