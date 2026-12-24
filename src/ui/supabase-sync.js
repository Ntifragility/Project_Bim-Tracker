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

export function initSupabaseSync(ctx, api) {
  const envDefaults = readEnvDefaults();
  let busy = false;
  let modalBackdrop = null;
  let statusBox = null;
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

  function reportStatus(message, tone = 'info') {
    if (statusBox) {
      statusBox.textContent = message;
      statusBox.style.borderColor =
        tone === 'error' ? '#b91c1c' : tone === 'warning' ? '#b45309' : tone === 'success' ? '#0f766e' : '#334155';
      statusBox.style.color =
        tone === 'error' ? '#fecaca' : tone === 'warning' ? '#fde68a' : tone === 'success' ? '#99f6e4' : '#cbd5e1';
    }
    api.updateTagAssignmentUi?.(message, tone === 'error' ? 'warning' : tone);
    api.taggingAuxBar?.setStatusMessage?.(message);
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

  async function synchronize({ openSettingsIfMissing = true } = {}) {
    if (busy) return { ok: false, reason: 'busy' };
    flushPendingPaletteEdits();

    const cfg = modalBackdrop && modalBackdrop.style.display !== 'none' ? readFormIntoConfig() : getConfig();
    const normalized = normalizeSupabaseConfig(cfg);
    if (!normalized.valid) {
      if (openSettingsIfMissing) {
        openDialog('Enter your Supabase Project URL and Publishable/Anon Key to synchronize tags.');
      }
      return { ok: false, reason: 'unconfigured', error: normalized.error };
    }

    const taggedElements = api.getEffectiveTaggedElements?.() || [];
    if (taggedElements.length === 0) {
      const msg = 'No elements with UNIQUE TAG found in the loaded model. Tag elements first, then synchronize.';
      reportStatus(msg, 'warning');
      return { ok: false, reason: 'no-tags' };
    }

    setBusy(true);
    reportStatus(
      `Querying Supabase registry [${normalized.config.projectCode}] for ${taggedElements.length} tagged element(s)...`,
      'info',
    );

    try {
      const client = createSupabaseRegistryClient(normalized.config);
      const registryRows = await client.fetchByProject(normalized.config.projectCode);
      const plan = computeSyncPlan(taggedElements, registryRows, {
        conflictMode: cfg.conflictMode,
        deriveEscAccWhenBlank: cfg.deriveEscAccWhenBlank,
      });

      const matchedTagCount = plan.summary.distinctTagsInModel - plan.summary.unmatchedTags.length;
      let summaryText;
      if (plan.updates.length > 0) {
        summaryText =
          `Synchronized ${plan.summary.updatedElements} element(s) across ${matchedTagCount} UNIQUE TAG(s) ` +
          `from [${normalized.config.projectCode}]` +
          (plan.summary.unmatchedTags.length > 0
            ? ` (${plan.summary.unmatchedTags.length} tag(s) not in DB)`
            : '') +
          ' — Ctrl+Z to undo.';
      } else if (plan.summary.matchedElements > 0) {
        summaryText =
          `All ${plan.summary.matchedElements} matched element(s) (${matchedTagCount} UNIQUE TAGs) ` +
          `are already up to date with [${normalized.config.projectCode}].`;
      } else {
        summaryText =
          `0 of ${plan.summary.distinctTagsInModel} model UNIQUE TAG(s) found in Supabase project "${normalized.config.projectCode}" ` +
          `(${registryRows.length} row(s) in DB). Use "${SUPABASE_SYNC_COMMANDS.toDb.label}" to seed the registry.`;
      }

      api.applySyncedElementProperties?.(plan.updates, { summaryText });
      reportStatus(summaryText, plan.summary.matchedElements > 0 ? 'success' : 'warning');
      return { ok: true, plan, registryCount: registryRows.length, summaryText };
    } catch (err) {
      const hint =
        err?.status === 404
          ? ' Ensure table public.tray_tag_registry exists (run docs/specs/tray/supabase-schema.sql).'
          : '';
      const msg = `Supabase sync failed: ${err?.message || String(err)}.${hint}`;
      reportStatus(msg, 'error');
      return { ok: false, reason: 'network', error: msg };
    } finally {
      setBusy(false);
    }
  }

  async function pushToRegistry({ openSettingsIfMissing = true } = {}) {
    if (busy) return { ok: false, reason: 'busy' };
    flushPendingPaletteEdits();

    const cfg = modalBackdrop && modalBackdrop.style.display !== 'none' ? readFormIntoConfig() : getConfig();
    const normalized = normalizeSupabaseConfig(cfg);
    if (!normalized.valid) {
      if (openSettingsIfMissing) {
        openDialog('Configure Supabase connection before pushing model tags to the registry.');
      }
      return { ok: false, reason: 'unconfigured', error: normalized.error };
    }

    const taggedElements = api.getEffectiveTaggedElements?.() || [];
    const rows = extractRegistryUpsertRows(taggedElements, {
      deriveEscAccWhenBlank: cfg.deriveEscAccWhenBlank,
    });
    if (rows.length === 0) {
      const msg = 'No tagged elements in the model to push to Supabase.';
      reportStatus(msg, 'warning');
      return { ok: false, reason: 'no-tags' };
    }

    setBusy(true);
    reportStatus(
      `Pushing ${rows.length} distinct UNIQUE TAG record(s) to Supabase [${normalized.config.projectCode}]...`,
      'info',
    );
    try {
      const client = createSupabaseRegistryClient(normalized.config);
      const res = await client.upsertRows(normalized.config.projectCode, rows);
      const msg = `Pushed ${res.upsertedCount} distinct UNIQUE TAG record(s) (SUB_TIPO, TENSION, ESC/ACC) to Supabase [${normalized.config.projectCode}].`;
      reportStatus(msg, 'success');
      return { ok: true, upsertedCount: res.upsertedCount, summaryText: msg };
    } catch (err) {
      const hint =
        err?.status === 404
          ? ' Ensure table public.tray_tag_registry exists (run docs/specs/tray/supabase-schema.sql).'
          : '';
      const msg = `Supabase push failed: ${err?.message || String(err)}.${hint}`;
      reportStatus(msg, 'error');
      return { ok: false, reason: 'network', error: msg };
    } finally {
      setBusy(false);
    }
  }

  async function testCurrentConnection() {
    if (busy) return;
    const cfg = readFormIntoConfig();
    const normalized = normalizeSupabaseConfig(cfg);
    if (!normalized.valid) {
      reportStatus(normalized.error, 'error');
      return;
    }

    setBusy(true);
    reportStatus(`Testing connection to ${normalized.config.url}...`, 'info');
    try {
      const client = createSupabaseRegistryClient(normalized.config);
      const res = await client.testConnection();
      if (res.ok) {
        reportStatus(
          `Connected to Supabase table public.tray_tag_registry (${res.latencyMs} ms). Project: ${normalized.config.projectCode}.`,
          'success',
        );
      } else {
        const hint =
          res.status === 404
            ? ' Run docs/specs/tray/supabase-schema.sql in Supabase SQL Editor to create tray_tag_registry.'
            : '';
        reportStatus(`Connection failed: ${res.error}.${hint}`, 'error');
      }
    } finally {
      setBusy(false);
    }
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
    openDialog,
    closeDialog,
  };

  api.supabaseSync = syncApi;
  if (ctx) ctx.supabaseSync = syncApi;
  return syncApi;
}
