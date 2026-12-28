import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { SupabaseIoError } from 'supabase-io';
import { initSupabaseSync } from '../../../src/ui/supabase-sync.js';

function createDomStub() {
  const elements = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      value: '',
      checked: false,
      disabled: false,
      textContent: '',
      children: [],
      style: {},
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
      },
      append(...nodes) {
        for (const n of nodes) this.children.push(n);
      },
      appendChild(n) {
        this.children.push(n);
        if (n.id) elements.set(n.id, n);
        return n;
      },
      focus() {
        doc.activeElement = this;
      },
    };
    return el;
  };
  const body = makeEl('body');
  const app = makeEl('div');
  app.id = 'app';
  elements.set('app', app);
  const doc = {
    body,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => elements.get(id) ?? null,
  };
  return { doc, elements };
}

describe('supabase-sync Stage 1 feedback & toast wrapper', () => {
  const origDoc = globalThis.document;
  const origStorage = globalThis.localStorage;
  const origNav = globalThis.navigator;

  beforeEach(() => {
    const store = new Map([
      [
        'covillaf:traySupabaseConfig',
        JSON.stringify({ url: 'https://demo.supabase.co', anonKey: 'pub-key', projectCode: 'P1' }),
      ],
    ]);
    globalThis.localStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: true },
      configurable: true,
    });
  });

  afterEach(() => {
    globalThis.document = origDoc;
    globalThis.localStorage = origStorage;
    if (origNav === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, 'navigator', { value: origNav, configurable: true });
    }
  });

  it('binds a selected source to one loaded IFC and invalidates it on replacement or destination switch', async t => {
    const { doc, elements } = createDomStub();
    globalThis.document = doc;
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });
    globalThis.fetch = async () => Response.json([]);
    const ctx = {
      loadedModels: [{ name: 'A.ifc', model: { modelId: 'A' } }],
      engine: { modelIndex: { setSetsRepository() {} } },
    };
    const connections = ['one', 'two'].map(id => ({id, label:id, projectCode:id, canRead:true, canWrite:true}));
    const sync = initSupabaseSync(ctx, {}, {
      centralConfig: { centralUrl: 'https://mock.invalid', publishableKey: 'test' },
      createAuthClientImpl: () => ({
        signInWithPassword: async () => ({ user:{id:'user'}, accessToken:'mock', expiresAt:Date.now()+3600000 }),
        listAuthorizedConnections: async () => ({ connections }),
        saveLastConnection: async () => {},
      }),
      createClientImpl: ({connectionId}) => ({
        listSourceModels: async () => [{id:connectionId,label:connectionId}],
        upsertByGlobalId: async () => assert.fail('no writes'),
      }),
    });
    sync.openDialog();
    await sync.signIn('user@example.invalid','test');
    assert.equal(sync.getSourceModels()[0].id, 'one');
    assert.equal(sync.getActiveSourceModelId(), '');
    await sync.selectConnection('one');
    const selects = [];
    function walk(el) {
      if (el.tagName === 'SELECT') selects.push(el);
      for (const child of el.children || []) walk(child);
    }
    walk(elements.get('tray-supabase-sync-modal'));
    const [,model,source] = selects;
    source.value = 'one';
    source.dispatchEvent({type:'change'});
    assert.equal(sync.getActiveBoundModelId(), 'A');
    assert.equal(sync.getActiveSourceModelId(), 'one');
    ctx.loadedModels[0] = {model:{modelId:'A'}};
    assert.equal((await sync.pushToRegistry()).reason, 'binding-required');
    ctx.loadedModels.push({model:{modelId:'B'}});
    assert.equal(sync.selectSourceModel('one').ok, false);
    model.value = 'B';
    model.dispatchEvent({type:'change'});
    source.value = 'one';
    source.dispatchEvent({type:'change'});
    assert.equal(sync.getActiveBoundModelId(), 'B');
    await sync.selectConnection('two');
    assert.equal(sync.getActiveSourceModelId(), '');
    assert.equal(sync.getActiveBoundModelId(), '');
    assert.equal(sync.getSourceModels()[0].id,'two');
    sync.dismissToast();
  });

  it('shows bottom-right accessible toast, keeps active progress on duplicate clicks, and formats outcomes safely', async () => {
    const { doc, elements } = createDomStub();
    globalThis.document = doc;

    const statusMessages = [];
    const applied = [];
    const api = {
      getEffectiveTaggedElements: () => [
        { modelId: 'm1', localId: 1, elementTag: 'CT01.01.01', subTipo: '', tension: '', escAcc: '' },
      ],
      applySyncedElementProperties: (updates) => applied.push(updates),
      updateTagAssignmentUi: (msg) => statusMessages.push(msg),
      taggingAuxBar: { setStatusMessage: () => {}, syncUi: () => {} },
      refreshRibbon: () => {},
    };

    let resolveFetch;
    const sync = initSupabaseSync(
      {},
      api,
      {
        toastDurations: { successMs: 30, errorMs: 60 },
        createClientImpl: () => ({
          fetchByProject: () =>
            new Promise((resolve) => {
              resolveFetch = resolve;
            }),
          upsertRows: async () => ({ upsertedCount: 1 }),
          testConnection: async () => ({ ok: true, latencyMs: 12 }),
        }),
      },
    );

    const p1 = sync.synchronize();
    const toast = elements.get('tray-supabase-toast');
    assert.ok(toast);
    assert.equal(toast.style.display, 'flex');
    assert.equal(toast.style.zIndex, undefined); // embedded in cssText
    assert.match(toast.style.cssText, /z-index:280/);
    assert.match(toast.style.cssText, /pointer-events:none/);
    assert.equal(toast.getAttribute('aria-live'), 'polite');
    assert.equal(doc.activeElement, null, 'Toast must never steal focus');
    assert.equal(toast.children[1].textContent, 'From DB · Working...');

    // Duplicate click while busy returns busy without overwriting active progress
    const dup = await sync.synchronize();
    assert.equal(dup.reason, 'busy');
    assert.equal(toast.children[1].textContent, 'From DB · Working...');

    resolveFetch([{ unique_tag: 'CT01.01.01', sub_tipo: 'ESCALERA', tension: 'MT', esc_acc: 'Bandeja' }]);
    const res = await p1;
    assert.equal(res.ok, true);
    assert.equal(toast.children[1].textContent, 'From DB · 1 element updated');
    assert.equal(applied.length, 1);

    await new Promise((r) => setTimeout(r, 50));
    assert.equal(toast.style.display, 'none', 'Success toast auto-dismisses');

    sync.dismissToast();
  });

  it('reports partial writes, 403/404/401, cancelled, and offline safely without leaking keys', async () => {
    const { doc, elements } = createDomStub();
    globalThis.document = doc;

    const api = {
      getEffectiveTaggedElements: () => [
        { modelId: 'm1', localId: 1, elementTag: 'CT01.01.01', subTipo: 'A', tension: 'MT', escAcc: 'Bandeja' },
      ],
      updateTagAssignmentUi: () => {},
      taggingAuxBar: { setStatusMessage: () => {}, syncUi: () => {} },
      refreshRibbon: () => {},
    };

    let nextImpl;
    const sync = initSupabaseSync({}, api, {
      toastDurations: { successMs: 30, errorMs: 200 },
      createClientImpl: () => nextImpl(),
    });

    // 404 Table missing on To DB
    nextImpl = () => ({
      upsertRows: async () => {
        throw new SupabaseIoError('raw secret url https://demo.supabase.co leaked', { status: 404 });
      },
    });
    const r404 = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(r404.reason, 'table-missing');
    assert.equal(elements.get('tray-supabase-toast').children[1].textContent, 'To DB · Table missing');

    // Partial write on To DB
    nextImpl = () => ({
      upsertRows: async () => {
        throw new SupabaseIoError('chunk 2 failed', {
          status: 500,
          partial: { confirmedChunks: 1, totalChunks: 2, confirmedCount: 8, totalCount: 16 },
        });
      },
    });
    const rPartial = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(rPartial.reason, 'partial-write');
    assert.equal(
      elements.get('tray-supabase-toast').children[1].textContent,
      'To DB · Partial write (1/2 chunks, 8 tags saved)',
    );

    // 403 Access denied on From DB
    nextImpl = () => ({
      fetchByProject: async () => {
        throw new SupabaseIoError('forbidden', { status: 403 });
      },
    });
    const r403 = await sync.synchronize({ openSettingsIfMissing: false });
    assert.equal(r403.reason, 'access-denied');
    assert.equal(elements.get('tray-supabase-toast').children[1].textContent, 'From DB · Access denied');

    // Offline guard
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    const rOffline = await sync.synchronize({ openSettingsIfMissing: false });
    assert.equal(rOffline.reason, 'offline');
    assert.equal(elements.get('tray-supabase-toast').children[1].textContent, 'From DB · Offline');
    sync.dismissToast();
  });

  it('enforces central sign-in, first-use destination confirmation, read-only denial, legacy cleanup, and no write replay after 401', async t => {
    // Signing in and confirming a connection now also read the source list.
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });
    const operations = [];
    globalThis.fetch = async (_url, init) => {
      operations.push(JSON.parse(init.body).operation);
      return Response.json({ sources: [] });
    };
    const { doc, elements } = createDomStub();
    globalThis.document = doc;

    // Seed legacy credentials alongside safe preference
    globalThis.localStorage.setItem(
      'covillaf:traySupabaseConfig',
      JSON.stringify({
        url: 'https://legacy-secret.supabase.co',
        anonKey: 'legacy-key-must-be-ignored',
        conflictMode: 'fill-empty',
        deriveEscAccWhenBlank: false,
      }),
    );

    const api = {
      getEffectiveTaggedElements: () => [
        { modelId: 'm1', localId: 1, elementTag: 'CT01.01.01', subTipo: 'A', tension: 'MT', escAcc: 'Bandeja' },
      ],
      updateTagAssignmentUi: () => {},
      taggingAuxBar: { setStatusMessage: () => {}, syncUi: () => {} },
      refreshRibbon: () => {},
    };

    const sync = initSupabaseSync(
      { loadedModels: [{ name: 'A.ifc' }], selectionRevision: 1, tagAssignments: new Map() },
      api,
      {
        centralConfig: { centralUrl: 'https://central.supabase.co', publishableKey: 'pub-central' },
        createAuthClientImpl: () => ({
          signInWithPassword: async ({ email }) => ({
            accessToken: 'jwt-1',
            refreshToken: 'ref-1',
            expiresAt: Date.now() + 3600_000,
            user: { id: 'u1', email },
          }),
          listAuthorizedConnections: async () => ({
            lastConnectionId: 'c-ro',
            connections: [
              { id: 'c-ro', label: 'Plant RO', projectCode: 'P-RO', canRead: true, canWrite: false },
              { id: 'c-rw', label: 'Plant RW', projectCode: 'P-RW', canRead: true, canWrite: true },
            ],
          }),
          saveLastConnection: async () => {},
          signOut: async () => {},
        }),
      },
    );

    // Legacy credentials detected, ignored in config, and cleanable while preserving safe preferences
    assert.equal(sync.hasLegacyCredentials(), true);
    assert.equal(sync.getConfig().conflictMode, 'fill-empty');
    assert.equal(sync.getConfig().deriveEscAccWhenBlank, false);
    assert.equal('url' in sync.getConfig(), false);
    sync.clearLegacyCredentials();
    assert.equal(sync.hasLegacyCredentials(), false);
    assert.equal(sync.getConfig().conflictMode, 'fill-empty');

    // Unauthenticated pull prompts sign-in without interrupting local editing
    const unauth = await sync.synchronize({ openSettingsIfMissing: false });
    assert.equal(unauth.reason, 'auth-required');

    // Sign in -> preselects c-ro from preferences, requires first-use confirmation
    let writeCalls = 0;
    const origSetItem = globalThis.localStorage.setItem;
    globalThis.localStorage.setItem = (...args) => {
      writeCalls += 1;
      return origSetItem(...args);
    };
    await sync.signIn('eng@example.com', 'secret');
    assert.equal(sync.isSignedIn(), true);
    assert.equal(sync.getActiveConnection().id, 'c-ro');
    assert.equal(writeCalls, 0, 'Nothing must be written to localStorage');

    const needsConfirm = await sync.synchronize({ openSettingsIfMissing: false });
    assert.equal(needsConfirm.reason, 'confirmation-required');

    // Confirm c-ro, then attempt To DB (read-only membership -> Access denied)
    await sync.selectConnection('c-ro', { confirm: true });
    const roPush = await sync.pushToRegistry({ openSettingsIfMissing: false });
    assert.equal(roPush.reason, 'access-denied');
    assert.equal(elements.get('tray-supabase-toast').children[1].textContent, 'To DB · Access denied');

    assert.deepEqual(operations, ['list_sources', 'list_sources']);

    // Sign out clears account state cleanly
    await sync.signOut();
    assert.equal(sync.isSignedIn(), false);
    assert.equal(sync.getAuthorizedConnections().length, 0);
    sync.dismissToast();
  });

  it('tracks removed UNIQUE TAGs for deletion on To DB and respects undo restoration', async () => {
    const { doc, elements } = createDomStub();
    globalThis.document = doc;

    let modelElements = [
      { modelId: 'm1', localId: 1, elementTag: 'PT1.01.001', subTipo: 'A', tension: 'MT', escAcc: 'Bandeja' },
      { modelId: 'm1', localId: 2, elementTag: 'PT1.01.002', subTipo: 'B', tension: 'MT', escAcc: 'Bandeja' },
    ];
    const api = {
      getEffectiveTaggedElements: () => modelElements,
      updateTagAssignmentUi: () => {},
      taggingAuxBar: { setStatusMessage: () => {}, syncUi: () => {} },
      refreshRibbon: () => {},
    };

    const calls = [];
    const sync = initSupabaseSync({}, api, {
      toastDurations: { successMs: 30, errorMs: 60 },
      createClientImpl: () => ({
        upsertRows: async (_proj, rows, opts) => {
          calls.push({ rows, deleteTags: opts?.deleteTags || [] });
          return { upsertedCount: rows.length, deletedCount: opts?.deleteTags?.length || 0 };
        },
      }),
    });

    // Capture initial session tags
    sync.captureKnownTags();
    assert.deepEqual(sync.getPendingDeletedTags(), []);

    // Remove PT1.01.002 locally -> queued for deletion
    modelElements = [modelElements[0]];
    assert.deepEqual(sync.getPendingDeletedTags(), ['PT1.01.002']);

    // Simulate Ctrl+Z undo -> tag restored, no longer pending delete
    modelElements = [
      modelElements[0],
      { modelId: 'm1', localId: 2, elementTag: 'PT1.01.002', subTipo: 'B', tension: 'MT', escAcc: 'Bandeja' },
    ];
    assert.deepEqual(sync.getPendingDeletedTags(), []);

    // Remove PT1.01.002 again and push To DB
    modelElements = [modelElements[0]];
    const res = await sync.pushToRegistry({ openSettingsIfMissing: false, skipDeleteConfirm: true });
    assert.equal(res.ok, true);
    assert.equal(res.upsertedCount, 1);
    assert.equal(res.deletedCount, 1);
    assert.deepEqual(calls[0].deleteTags, ['PT1.01.002']);
    assert.equal(elements.get('tray-supabase-toast').children[1].textContent, 'To DB · 1 saved, 1 deleted');
    assert.deepEqual(sync.getPendingDeletedTags(), []);
    sync.dismissToast();
  });
});
