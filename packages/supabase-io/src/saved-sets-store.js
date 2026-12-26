// packages/supabase-io/src/saved-sets-store.js
// Stateless PostgREST repository for public.saved_sets, public.user_viewpoints,
// and public.preferences.ui_prefs using existing anon key + authenticated user JWT.
// Zero browser storage, zero service_role keys, zero workspace dependencies.

import { SupabaseIoError, normalizeSupabaseConfig } from './index.js';

function randomUuidV4() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function parseRestError(res) {
  let text = '';
  try {
    text = await res.text();
  } catch {
    text = '';
  }
  if (text) {
    try {
      const json = JSON.parse(text);
      const code = String(json?.code || `HTTP_${res.status}`);
      const message = json?.message || json?.error_description || json?.error || `HTTP ${res.status}`;
      const details = json?.details || json?.hint || '';
      return new SupabaseIoError(details ? `${message} (${details})` : message, {
        status: res.status,
        code,
        details: String(details),
      });
    } catch {
      return new SupabaseIoError(`HTTP ${res.status}: ${text.slice(0, 200)}`, {
        status: res.status,
        code: `HTTP_${res.status}`,
      });
    }
  }
  return new SupabaseIoError(`Supabase request failed with HTTP ${res.status}.`, {
    status: res.status,
    code: `HTTP_${res.status}`,
  });
}

function mapDbRowToSavedSet(row) {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    connectionId: String(row.connection_id),
    name: String(row.name),
    kind: row.kind === 'search' ? 'search' : 'selection',
    schemaVersion: Number(row.schema_version) || 1,
    definition: row.definition && typeof row.definition === 'object' ? row.definition : {},
    revision: Number(row.revision) || 1,
    createdAt: row.created_at ? String(row.created_at) : '',
    updatedAt: row.updated_at ? String(row.updated_at) : '',
  };
}

/**
 * Creates a stateless PostgREST repository for user-scoped `public.saved_sets`.
 */
export function createSavedSetsStore(
  rawConfig,
  { fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {},
) {
  const normalized = normalizeSupabaseConfig(rawConfig);
  if (!normalized.valid) {
    throw new SupabaseIoError(normalized.error, { code: 'INVALID_CONFIG' });
  }
  if (typeof fetchImpl !== 'function') {
    throw new SupabaseIoError('No fetch implementation available.', { code: 'NO_FETCH' });
  }
  const { url, anonKey } = normalized.config;
  const setsEndpoint = `${url}/rest/v1/saved_sets`;
  const viewpointsEndpoint = `${url}/rest/v1/user_viewpoints`;
  const prefsEndpoint = `${url}/rest/v1/preferences`;

  function requireAuth(accessToken, ownerId, connectionId) {
    if (!String(accessToken || '').trim()) {
      throw new SupabaseIoError('Sign in is required for durable saved sets.', { status: 401, code: 'AUTH_REQUIRED' });
    }
    if (!String(ownerId || '').trim()) {
      throw new SupabaseIoError('Authenticated user ID is required.', { status: 401, code: 'AUTH_REQUIRED' });
    }
    if (!String(connectionId || '').trim()) {
      throw new SupabaseIoError('Authorized project connection is required.', { status: 400, code: 'CONNECTION_REQUIRED' });
    }
  }

  async function request(endpoint, { method = 'GET', accessToken, headers = {}, body = null } = {}) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(endpoint, {
        method,
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          ...headers,
        },
        body: body !== null ? JSON.stringify(body) : undefined,
        signal: controller?.signal,
      });
      if (!res.ok) throw await parseRestError(res);
      if (res.status === 204) return null;
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    } catch (err) {
      if (err instanceof SupabaseIoError) throw err;
      if (err?.name === 'AbortError') {
        throw new SupabaseIoError('Request timed out.', { status: 408, code: 'TIMEOUT' });
      }
      throw new SupabaseIoError(err?.message || 'Network request failed.', { code: 'NETWORK_ERROR' });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function list({ accessToken, ownerId, connectionId }) {
    requireAuth(accessToken, ownerId, connectionId);
    const q = new URLSearchParams({
      select: 'id,owner_id,connection_id,name,kind,schema_version,definition,revision,created_at,updated_at',
      owner_id: `eq.${ownerId}`,
      connection_id: `eq.${connectionId}`,
      order: 'updated_at.desc',
    });
    const rows = await request(`${setsEndpoint}?${q.toString()}`, { accessToken });
    return Array.isArray(rows) ? rows.map(mapDbRowToSavedSet) : [];
  }

  async function get({ accessToken, ownerId, connectionId, id }) {
    requireAuth(accessToken, ownerId, connectionId);
    const q = new URLSearchParams({
      select: 'id,owner_id,connection_id,name,kind,schema_version,definition,revision,created_at,updated_at',
      id: `eq.${id}`,
      owner_id: `eq.${ownerId}`,
      connection_id: `eq.${connectionId}`,
    });
    const rows = await request(`${setsEndpoint}?${q.toString()}`, { accessToken });
    return Array.isArray(rows) && rows[0] ? mapDbRowToSavedSet(rows[0]) : null;
  }

  async function create({ accessToken, ownerId, connectionId, set }) {
    requireAuth(accessToken, ownerId, connectionId);
    const id = String(set?.id || '').trim() || randomUuidV4();
    const payload = {
      id,
      owner_id: ownerId,
      connection_id: connectionId,
      name: String(set?.name || '').trim(),
      kind: set?.kind === 'search' ? 'search' : 'selection',
      schema_version: Number(set?.schemaVersion) || 1,
      definition: set?.definition && typeof set.definition === 'object' ? set.definition : {},
      revision: 1,
    };
    try {
      const rows = await request(setsEndpoint, {
        method: 'POST',
        accessToken,
        headers: { Prefer: 'return=representation' },
        body: payload,
      });
      if (!Array.isArray(rows) || !rows[0]) {
        throw new SupabaseIoError('Saved set create returned no row.', { status: 500, code: 'EMPTY_RESPONSE' });
      }
      return mapDbRowToSavedSet(rows[0]);
    } catch (err) {
      // Idempotent retry: if the exact same client-generated UUID already exists, read it back.
      if (err instanceof SupabaseIoError && (err.code === '23505' || err.status === 409)) {
        const existing = await get({ accessToken, ownerId, connectionId, id }).catch(() => null);
        if (existing) return existing;
        throw new SupabaseIoError(`A saved set named "${payload.name}" already exists in this project.`, {
          status: 409,
          code: 'DUPLICATE_NAME',
        });
      }
      throw err;
    }
  }

  async function update({ accessToken, ownerId, connectionId, id, expectedRevision, patch }) {
    requireAuth(accessToken, ownerId, connectionId);
    const rev = Number(expectedRevision);
    if (!Number.isInteger(rev) || rev < 1) {
      throw new SupabaseIoError('A valid expectedRevision is required for updates.', { status: 400, code: 'INVALID_REVISION' });
    }
    const body = { revision: rev + 1 };
    if (patch?.name !== undefined) body.name = String(patch.name).trim();
    if (patch?.definition !== undefined) body.definition = patch.definition;
    if (patch?.schemaVersion !== undefined) body.schema_version = Number(patch.schemaVersion) || 1;

    const q = new URLSearchParams({
      id: `eq.${id}`,
      owner_id: `eq.${ownerId}`,
      connection_id: `eq.${connectionId}`,
      revision: `eq.${rev}`,
    });
    const rows = await request(`${setsEndpoint}?${q.toString()}`, {
      method: 'PATCH',
      accessToken,
      headers: { Prefer: 'return=representation' },
      body,
    });
    if (!Array.isArray(rows) || !rows[0]) {
      throw new SupabaseIoError('This set was modified or deleted elsewhere. Reload and try again.', {
        status: 409,
        code: 'REVISION_CONFLICT',
      });
    }
    return mapDbRowToSavedSet(rows[0]);
  }

  async function remove({ accessToken, ownerId, connectionId, id, expectedRevision }) {
    requireAuth(accessToken, ownerId, connectionId);
    const rev = Number(expectedRevision);
    const q = new URLSearchParams({
      id: `eq.${id}`,
      owner_id: `eq.${ownerId}`,
      connection_id: `eq.${connectionId}`,
    });
    if (Number.isInteger(rev) && rev >= 1) q.set('revision', `eq.${rev}`);

    const rows = await request(`${setsEndpoint}?${q.toString()}`, {
      method: 'DELETE',
      accessToken,
      headers: { Prefer: 'return=representation' },
    });
    if (!Array.isArray(rows) || !rows[0]) {
      throw new SupabaseIoError('This set was modified or already deleted.', {
        status: 409,
        code: 'REVISION_CONFLICT',
      });
    }
    return { deletedId: String(rows[0].id) };
  }

  // Durable user viewpoints (replaces localStorage viewpoints)
  async function loadViewpoints({ accessToken, ownerId, connectionId, modelKey = 'default' }) {
    requireAuth(accessToken, ownerId, connectionId);
    const q = new URLSearchParams({
      select: 'id,payload,revision,updated_at',
      owner_id: `eq.${ownerId}`,
      connection_id: `eq.${connectionId}`,
      model_key: `eq.${modelKey}`,
    });
    const rows = await request(`${viewpointsEndpoint}?${q.toString()}`, { accessToken });
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function saveViewpoints({ accessToken, ownerId, connectionId, modelKey = 'default', payload, id = null }) {
    requireAuth(accessToken, ownerId, connectionId);
    const rows = await request(`${viewpointsEndpoint}?on_conflict=owner_id,connection_id,model_key`, {
      method: 'POST',
      accessToken,
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: {
        id: id || randomUuidV4(),
        owner_id: ownerId,
        connection_id: connectionId,
        model_key: modelKey,
        payload,
      },
    });
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  // Durable user UI preferences (preferences.ui_prefs)
  async function loadUiPreferences({ accessToken, ownerId }) {
    if (!accessToken || !ownerId) return {};
    const q = new URLSearchParams({
      select: 'ui_prefs',
      user_id: `eq.${ownerId}`,
    });
    const rows = await request(`${prefsEndpoint}?${q.toString()}`, { accessToken });
    return Array.isArray(rows) && rows[0]?.ui_prefs && typeof rows[0].ui_prefs === 'object'
      ? rows[0].ui_prefs
      : {};
  }

  async function saveUiPreferences({ accessToken, ownerId, uiPrefs }) {
    if (!accessToken || !ownerId) return null;
    const rows = await request(`${prefsEndpoint}?on_conflict=user_id`, {
      method: 'POST',
      accessToken,
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: { user_id: ownerId, ui_prefs: uiPrefs && typeof uiPrefs === 'object' ? uiPrefs : {} },
    });
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  return {
    list,
    get,
    create,
    update,
    remove,
    loadViewpoints,
    saveViewpoints,
    loadUiPreferences,
    saveUiPreferences,
  };
}
