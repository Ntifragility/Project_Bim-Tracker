import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SupabaseIoError,
  normalizeSupabaseConfig,
  createSupabaseRegistryClient,
  normalizeCentralAuthConfig,
  createCentralAuthClient,
  createSupabaseGatewayClient,
} from 'supabase-io';

function makeJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return body === null ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}

describe('supabase-io standalone PostgREST plugin', () => {
  it('validates and normalizes configuration safely', () => {
    assert.equal(normalizeSupabaseConfig({}).valid, false);
    assert.equal(normalizeSupabaseConfig({ url: 'ftp://example.com', anonKey: 'k' }).valid, false);
    assert.equal(normalizeSupabaseConfig({ url: 'https://demo.supabase.co', anonKey: ' ' }).valid, false);

    const ok = normalizeSupabaseConfig({
      url: ' https://demo.supabase.co/// ',
      anonKey: ' anon-test-key ',
      projectCode: '',
    });
    assert.equal(ok.valid, true);
    assert.deepEqual(ok.config, {
      url: 'https://demo.supabase.co',
      anonKey: 'anon-test-key',
      projectCode: 'DEFAULT',
    });
  });

  it('testConnection sends apikey and Bearer headers and reports latency and HTTP errors', async () => {
    const calls = [];
    let clock = 100;
    const client = createSupabaseRegistryClient(
      { url: 'https://demo.supabase.co', anonKey: 'test-key', projectCode: 'P1' },
      {
        nowImpl: () => (clock += 15),
        fetchImpl: async (url, init) => {
          calls.push({ url, init });
          return makeJsonResponse([{ unique_tag: 'CT01.01.01' }], 200);
        },
      },
    );

    const res = await client.testConnection();
    assert.equal(res.ok, true);
    assert.equal(res.latencyMs, 15);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers.apikey, 'test-key');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer test-key');

    const unauthorizedClient = createSupabaseRegistryClient(
      { url: 'https://demo.supabase.co', anonKey: 'bad-key' },
      {
        fetchImpl: async () =>
          makeJsonResponse({ message: 'Invalid API key', code: 'PGRST301' }, 401),
      },
    );
    const badRes = await unauthorizedClient.testConnection();
    assert.equal(badRes.ok, false);
    assert.equal(badRes.status, 401);
    assert.match(badRes.error, /Invalid API key/);
  });

  it('fetchByProject paginates full project queries and chunks explicit tag filters', async () => {
    const urls = [];
    const client = createSupabaseRegistryClient(
      { url: 'https://demo.supabase.co', anonKey: 'test-key', projectCode: 'PROJ_A' },
      {
        batchSize: 2,
        fetchImpl: async (url) => {
          urls.push(url);
          if (url.includes('offset=0')) {
            return makeJsonResponse([
              { unique_tag: 'CT01.01.01', sub_tipo: 'ESCALERILLA', tension: 'MT', esc_acc: 'Bandeja' },
              { unique_tag: 'CT01.02.01', sub_tipo: 'CURVA 90', tension: 'BT', esc_acc: 'Accesorio' },
            ]);
          }
          if (url.includes('offset=2')) {
            return makeJsonResponse([
              { unique_tag: 'CT01.01.03', sub_tipo: 'BANDEJA LISA', tension: 'CTRL', esc_acc: 'Bandeja' },
            ]);
          }
          return makeJsonResponse([
            { unique_tag: 'CT01.01.01', sub_tipo: 'ESCALERILLA', tension: 'MT', esc_acc: 'Bandeja' },
          ]);
        },
      },
    );

    const paged = await client.fetchByProject('PROJ_A', { pageSize: 2 });
    assert.equal(paged.length, 3);
    assert.equal(paged[0].uniqueTag, 'CT01.01.01');
    assert.equal(paged[0].subTipo, 'ESCALERILLA');
    assert.equal(paged[1].escAcc, 'Accesorio');
    assert.equal(urls.length, 2);

    urls.length = 0;
    const tagFiltered = await client.fetchByProject('PROJ_A', {
      tags: ['CT01.01.01', 'CT01.01.02', 'CT01.01.03', 'CT01.01.01'],
    });
    assert.equal(urls.length, 2, '3 distinct tags with batchSize=2 should issue 2 chunked GET requests');
    assert.equal(tagFiltered.length, 2);
  });

  it('upsertRows sends merge-duplicates Prefer header and throws SupabaseIoError on 500', async () => {
    const requests = [];
    const client = createSupabaseRegistryClient(
      { url: 'https://demo.supabase.co', anonKey: 'test-key', projectCode: 'PROJ_B' },
      {
        batchSize: 2,
        fetchImpl: async (url, init) => {
          requests.push({ url, init, body: JSON.parse(init.body) });
          return makeJsonResponse(null, 204);
        },
      },
    );

    const out = await client.upsertRows('PROJ_B', [
      { uniqueTag: 'CT01.01.01', subTipo: 'ESCALERILLA', tension: 'MT', escAcc: 'Bandeja' },
      { uniqueTag: 'CT01.02.01', subTipo: 'TEE', tension: 'BT', escAcc: 'Accesorio' },
      { uniqueTag: '   ', subTipo: 'IGNORED' },
      { uniqueTag: 'CT01.01.09', subTipo: 'LISA', tension: 'INST', escAcc: 'Bandeja' },
    ]);

    assert.equal(out.upsertedCount, 3);
    assert.equal(requests.length, 2);
    assert.match(requests[0].url, /on_conflict=project_code,unique_tag/);
    assert.equal(
      requests[0].init.headers.Prefer,
      'resolution=merge-duplicates,return=minimal',
    );
    assert.deepEqual(requests[0].body[0], {
      project_code: 'PROJ_B',
      unique_tag: 'CT01.01.01',
      sub_tipo: 'ESCALERILLA',
      tension: 'MT',
      esc_acc: 'Bandeja',
    });

    const failingClient = createSupabaseRegistryClient(
      { url: 'https://demo.supabase.co', anonKey: 'test-key' },
      {
        fetchImpl: async () =>
          makeJsonResponse({ message: 'permission denied for table tray_tag_registry', code: '42501' }, 403),
      },
    );
    await assert.rejects(
      () => failingClient.upsertRows('DEFAULT', [{ uniqueTag: 'CT01.01.01' }]),
      (err) => err instanceof SupabaseIoError && err.status === 403 && err.code === '42501',
    );
  });

  it('upsertRows attaches partial chunk progress when a later chunk fails and respects AbortSignal/timeout', async () => {
    let callCount = 0;
    const partialClient = createSupabaseRegistryClient(
      { url: 'https://demo.supabase.co', anonKey: 'test-key', projectCode: 'P1' },
      {
        batchSize: 2,
        fetchImpl: async () => {
          callCount += 1;
          if (callCount === 1) return makeJsonResponse(null, 204);
          return makeJsonResponse({ message: 'Server error' }, 500);
        },
      },
    );

    await assert.rejects(
      () =>
        partialClient.upsertRows('P1', [
          { uniqueTag: 'T1' },
          { uniqueTag: 'T2' },
          { uniqueTag: 'T3' },
        ]),
      (err) =>
        err instanceof SupabaseIoError &&
        err.status === 500 &&
        err.partial?.confirmedChunks === 1 &&
        err.partial?.totalChunks === 2 &&
        err.partial?.confirmedCount === 2 &&
        err.partial?.totalCount === 3,
    );

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => partialClient.fetchByProject('P1', { signal: ac.signal }),
      (err) => err instanceof SupabaseIoError && err.code === 'CANCELLED',
    );

    const slowClient = createSupabaseRegistryClient(
      { url: 'https://demo.supabase.co', anonKey: 'test-key', projectCode: 'P1' },
      {
        timeoutMs: 15,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => {
              const e = new Error('Aborted');
              e.name = 'AbortError';
              reject(e);
            });
          }),
      },
    );
    await assert.rejects(
      () => slowClient.fetchByProject('P1'),
      (err) => err instanceof SupabaseIoError && err.code === 'TIMEOUT',
    );
  });

  it('supports central Auth client and gateway transport without exposing target keys', async () => {
    assert.equal(normalizeCentralAuthConfig({}).valid, false);
    const norm = normalizeCentralAuthConfig({
      centralUrl: 'https://central.supabase.co/',
      publishableKey: 'pub-123',
    });
    assert.equal(norm.valid, true);

    const calls = [];
    const auth = createCentralAuthClient(norm.config, {
      nowImpl: () => 1000,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (url.includes('/auth/v1/token')) {
          return makeJsonResponse({
            access_token: 'jwt-1',
            refresh_token: 'ref-1',
            expires_in: 3600,
            user: { id: 'u-1', email: 'eng@example.com' },
          });
        }
        if (url.includes('/rest/v1/authorized_connections')) {
          return makeJsonResponse([
            { id: 'c1', label: 'Plant A', project_code: 'PA', can_read: true, can_write: true },
          ]);
        }
        if (url.includes('/rest/v1/preferences')) {
          return makeJsonResponse([{ last_connection_id: 'c1' }]);
        }
        return makeJsonResponse(null, 204);
      },
    });

    const sess = await auth.signInWithPassword({ email: 'eng@example.com', password: 'pw' });
    assert.equal(sess.accessToken, 'jwt-1');
    const dir = await auth.listAuthorizedConnections({ accessToken: sess.accessToken });
    assert.equal(dir.lastConnectionId, 'c1');
    assert.equal(dir.connections[0].projectCode, 'PA');

    const gw = createSupabaseGatewayClient(norm.config, {
      connectionId: 'c1',
      getAccessToken: async () => sess.accessToken,
      batchSize: 1,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(url, 'https://central.supabase.co/functions/v1/tray-registry-gateway');
        assert.equal(init.headers.Authorization, 'Bearer jwt-1');
        assert.equal(body.connectionId, 'c1');
        assert.equal('url' in body, false);
        assert.equal('projectCode' in body, false);
        if (body.operation === 'pull') {
          return makeJsonResponse({
            rows: [{ unique_tag: 'CT01.01.01', sub_tipo: 'ESCALERA', tension: 'MT', esc_acc: 'Bandeja' }],
          });
        }
        if (body.operation === 'push') {
          return makeJsonResponse({ upsertedCount: body.rows.length });
        }
        return makeJsonResponse({ ok: true, projectCode: 'PA' });
      },
    });

    const testRes = await gw.testConnection();
    assert.equal(testRes.ok, true);
    const pulled = await gw.fetchByProject('IGNORED');
    assert.equal(pulled.length, 1);
    const pushed = await gw.upsertRows('IGNORED', [{ uniqueTag: 'T1' }, { uniqueTag: 'T2' }], {
      deleteTags: ['T-DEL'],
    });
    assert.equal(pushed.upsertedCount, 2);
    assert.equal(pushed.deletedCount, 1);
    assert.equal(pushed.confirmedChunks, 3);
  });
});
