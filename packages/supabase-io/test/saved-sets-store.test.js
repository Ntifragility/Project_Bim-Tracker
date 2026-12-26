import test from 'node:test';
import assert from 'node:assert/strict';
import { createSavedSetsStore, SupabaseIoError } from 'supabase-io';

function createMockFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    return handler(calls.at(-1), calls);
  };
  fn.calls = calls;
  return fn;
}

const BASE_CFG = { url: 'https://central.supabase.co', anonKey: 'sb_publishable_test', projectCode: 'CENTRAL' };
const AUTH = { accessToken: 'user-jwt-123', ownerId: '11111111-1111-4111-8111-111111111111', connectionId: '22222222-2222-4222-8222-222222222222' };

test('createSavedSetsStore: rejects anonymous calls without user JWT or connection', async () => {
  const store = createSavedSetsStore(BASE_CFG, { fetchImpl: createMockFetch(() => new Response('[]', { status: 200 })) });
  await assert.rejects(() => store.list({ accessToken: '', ownerId: AUTH.ownerId, connectionId: AUTH.connectionId }), (e) => e instanceof SupabaseIoError && e.code === 'AUTH_REQUIRED');
  await assert.rejects(() => store.list({ accessToken: AUTH.accessToken, ownerId: AUTH.ownerId, connectionId: '' }), (e) => e instanceof SupabaseIoError && e.code === 'CONNECTION_REQUIRED');
});

test('createSavedSetsStore: create sends user JWT + anonKey only and deduplicates retries by stable UUID', async () => {
  const createdRow = {
    id: '33333333-3333-4333-8333-333333333333',
    owner_id: AUTH.ownerId,
    connection_id: AUTH.connectionId,
    name: 'QA arc',
    kind: 'search',
    schema_version: 1,
    definition: { rules: [] },
    revision: 1,
    created_at: '2026-12-26T00:00:00Z',
    updated_at: '2026-12-26T00:00:00Z',
  };
  let postAttempt = 0;
  const fetchImpl = createMockFetch((req) => {
    if (req.method === 'POST') {
      postAttempt += 1;
      if (postAttempt === 1) return new Response(JSON.stringify([createdRow]), { status: 201 });
      // Simulated duplicate PK retry
      return new Response(JSON.stringify({ code: '23505', message: 'duplicate key value' }), { status: 409 });
    }
    return new Response(JSON.stringify([createdRow]), { status: 200 });
  });

  const store = createSavedSetsStore(BASE_CFG, { fetchImpl });
  const first = await store.create({ ...AUTH, set: { id: createdRow.id, name: 'QA arc', kind: 'search', definition: { rules: [] } } });
  assert.equal(first.id, createdRow.id);
  assert.equal(fetchImpl.calls[0].headers.apikey, 'sb_publishable_test');
  assert.equal(fetchImpl.calls[0].headers.Authorization, 'Bearer user-jwt-123');

  // Retry with same UUID returns existing row idempotently
  const retry = await store.create({ ...AUTH, set: { id: createdRow.id, name: 'QA arc', kind: 'search', definition: { rules: [] } } });
  assert.equal(retry.id, createdRow.id);
});

test('createSavedSetsStore: update and remove enforce optimistic revision checks', async () => {
  const fetchImpl = createMockFetch((req) => {
    if (req.url.includes('revision=eq.1')) {
      return new Response(JSON.stringify([{
        id: '33333333-3333-4333-8333-333333333333',
        owner_id: AUTH.ownerId,
        connection_id: AUTH.connectionId,
        name: 'Renamed',
        kind: 'search',
        schema_version: 1,
        definition: { rules: [] },
        revision: 2,
      }]), { status: 200 });
    }
    // Stale revision -> 0 rows returned by PostgREST
    return new Response(JSON.stringify([]), { status: 200 });
  });

  const store = createSavedSetsStore(BASE_CFG, { fetchImpl });
  const updated = await store.update({ ...AUTH, id: '33333333-3333-4333-8333-333333333333', expectedRevision: 1, patch: { name: 'Renamed' } });
  assert.equal(updated.revision, 2);

  await assert.rejects(
    () => store.update({ ...AUTH, id: '33333333-3333-4333-8333-333333333333', expectedRevision: 99, patch: { name: 'Stale' } }),
    (e) => e instanceof SupabaseIoError && e.code === 'REVISION_CONFLICT',
  );
  await assert.rejects(
    () => store.remove({ ...AUTH, id: '33333333-3333-4333-8333-333333333333', expectedRevision: 99 }),
    (e) => e instanceof SupabaseIoError && e.code === 'REVISION_CONFLICT',
  );
});
