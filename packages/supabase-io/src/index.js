// packages/supabase-io/src/index.js
// Standalone Supabase PostgREST client for engineering tag registry synchronization.
// Zero workspace dependencies (ARCHITECTURE.md D4 / scripts/check-boundaries.py T1).

export { createSavedSetsStore } from './saved-sets-store.js';

export class SupabaseIoError extends Error {
  constructor(message, { status = 0, code = 'SUPABASE_IO_ERROR', details = '', partial = null } = {}) {
    super(message);
    this.name = 'SupabaseIoError';
    this.status = status;
    this.code = code;
    this.details = details;
    if (partial) this.partial = partial;
  }
}

/**
 * Validates and normalizes a raw Supabase connection configuration object.
 * @param {object} raw
 * @returns {{ valid: boolean, config?: { url: string, anonKey: string, projectCode: string }, error?: string }}
 */
export function normalizeSupabaseConfig(raw = {}) {
  const rawUrl = String(raw?.url ?? '').trim().replace(/\/+$/, '');
  const anonKey = String(raw?.anonKey ?? '').trim();
  const projectCode = String(raw?.projectCode ?? '').trim() || 'DEFAULT';

  if (!rawUrl) {
    return { valid: false, error: 'Supabase URL is required.' };
  }
  if (!/^https?:\/\//i.test(rawUrl)) {
    return { valid: false, error: 'Supabase URL must start with https:// or http://.' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, error: 'Supabase URL is not a valid URL.' };
  }
  if (!parsed.hostname) {
    return { valid: false, error: 'Supabase URL hostname is missing.' };
  }

  if (!anonKey) {
    return { valid: false, error: 'Supabase anon/publishable key is required.' };
  }

  return {
    valid: true,
    config: {
      url: rawUrl,
      anonKey,
      projectCode,
    },
  };
}

function quotePostgrestInValue(value) {
  const escaped = String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

const IFC_GLOBAL_ID_RE = /^[0-3][0-9A-Za-z_$]{21}$/;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})$/;

// JSONB may reorder keys. Canonicalize both previews and write receipts.
export function registryDimensions(input) {
  if (input == null) return undefined;
  const result = {};
  const invalid = () => { throw new SupabaseIoError('Invalid dimension mapping', {code:'INVALID_PAYLOAD',status:400}); };
  if (typeof input !== 'object' || Object.keys(input).some(k => !['width','length'].includes(k))) invalid();
  for (const axis of ['width', 'length']) {
    if (!(axis in input)) continue;
    const d = input[axis];
    const units = ['mm','cm','m','ft','in'];
    if (!d || !['auto','property'].includes(d.mode) ||
        !(d.value === null || (Number.isFinite(d.value) && d.value >= 0)) ||
        !(d.sourceUnit == null || units.includes(d.sourceUnit)) ||
        !(d.fallbackUnit == null || units.includes(d.fallbackUnit))) invalid();
    const ref = d.source;
    let source = null;
    if (ref != null) {
      const { psetName, propertyName, origin, isQuantity, occurrenceIndex } = ref;
      if (![psetName, propertyName].every(v => typeof v === 'string' && v.trim() && v.length <= 512) ||
          /^CCP_/i.test(psetName.trim()) || !['unknown','instance','type'].includes(origin) ||
          typeof isQuantity !== 'boolean' || !Number.isSafeInteger(occurrenceIndex) || occurrenceIndex < 0) invalid();
      source = {mode:'property', psetName, propertyName, origin, isQuantity, occurrenceIndex};
    } else if (d.mode === 'property') invalid();
    result[axis] = {value:d.value, mode:d.mode, source, sourceUnit:d.sourceUnit ?? null, fallbackUnit:d.fallbackUnit ?? null};
  }
  if (!Object.keys(result).length) invalid();
  return result;
}

function validateAndNormalizeGlobalIdBatch(rows) {
  if (!Array.isArray(rows)) {
    throw new SupabaseIoError('rows must be an array.', { status: 400, code: 'INVALID_PAYLOAD' });
  }
  const seenGids = new Set();
  const seenTags = new Set();
  const normalized = [];

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r || typeof r !== 'object') {
      throw new SupabaseIoError(`Row ${i} must be an object.`, { status: 400, code: 'INVALID_PAYLOAD' });
    }
    const gid = String(r.ifcGlobalId ?? '');
    if (!IFC_GLOBAL_ID_RE.test(gid)) {
      throw new SupabaseIoError(`Row ${i}: malformed IFC GlobalId "${gid}".`, { status: 400, code: 'INVALID_PAYLOAD' });
    }
    if (seenGids.has(gid)) {
      throw new SupabaseIoError(`Row ${i}: duplicate IFC GlobalId "${gid}" in batch.`, { status: 400, code: 'INVALID_PAYLOAD' });
    }
    seenGids.add(gid);

    const rawTag = r.uniqueTag;
    const cleanTag = rawTag === null || rawTag === undefined ? null : (String(rawTag).trim() || null);
    if (cleanTag !== null) {
      const norm = cleanTag.toUpperCase();
      if (seenTags.has(norm)) {
        throw new SupabaseIoError(`Row ${i}: duplicate UNIQUE TAG "${cleanTag}" in batch.`, { status: 400, code: 'INVALID_PAYLOAD' });
      }
      seenTags.add(norm);
    }

    if (r.insertOnly !== undefined && typeof r.insertOnly !== 'boolean') {
      throw new SupabaseIoError(`Row ${i} (${gid}): insertOnly must be a boolean.`, { status: 400, code: 'INVALID_BATCH_MODE' });
    }
    const insertOnly = r.insertOnly === true;
    const rawExpected = r.expectedUpdatedAt;
    const hasExpected = rawExpected !== undefined && rawExpected !== null && rawExpected !== '';
    let expectedUpdatedAt = null;
    if (hasExpected) {
      if (
        typeof rawExpected !== 'string' ||
        !ISO_TIMESTAMP_RE.test(rawExpected.trim()) ||
        Number.isNaN(Date.parse(rawExpected.trim()))
      ) {
        throw new SupabaseIoError(`Row ${i} (${gid}): malformed expectedUpdatedAt timestamp.`, {
          status: 400,
          code: 'INVALID_BATCH_MODE',
        });
      }
      expectedUpdatedAt = rawExpected.trim();
    }

    if (insertOnly && expectedUpdatedAt !== null) {
      throw new SupabaseIoError(`Row ${i} (${gid}): cannot specify both insertOnly and expectedUpdatedAt.`, {
        status: 400,
        code: 'INVALID_BATCH_MODE',
      });
    }
    if (!insertOnly && expectedUpdatedAt === null) {
      throw new SupabaseIoError(`Row ${i} (${gid}): must specify either insertOnly=true or expectedUpdatedAt.`, {
        status: 400,
        code: 'INVALID_BATCH_MODE',
      });
    }

    normalized.push({
      ifcGlobalId: gid,
      uniqueTag: cleanTag,
      subTipo: String(r.subTipo ?? '').trim(),
      tension: String(r.tension ?? '').trim(),
      escAcc: String(r.escAcc ?? '').trim(),
      ...(r.dimensions && {dimensions:registryDimensions(r.dimensions)}),
      ...(insertOnly ? { insertOnly: true } : { expectedUpdatedAt }),
    });
  }

  return normalized;
}

function mapDbRowToRegistryRow(row) {
  return {
    uniqueTag: String(row?.unique_tag ?? '').trim(),
    subTipo: String(row?.sub_tipo ?? '').trim(),
    tension: String(row?.tension ?? '').trim(),
    escAcc: String(row?.esc_acc ?? '').trim(),
    updatedAt: row?.updated_at ? String(row.updated_at) : '',
  };
}

function mapDbRowToGlobalIdRegistryRow(row) {
  const rawTag = row?.unique_tag !== undefined ? row.unique_tag : row?.uniqueTag;
  const trimmedTag = rawTag === null || rawTag === undefined ? null : (String(rawTag).trim() || null);
  return {
    ...(row?.dimensions != null && {dimensions:registryDimensions(row.dimensions)}),
    id: String(row?.id ?? ''),
    sourceModelId: String(row?.source_model_id ?? row?.sourceModelId ?? ''),
    ifcGlobalId: String(row?.ifc_global_id ?? row?.ifcGlobalId ?? ''),
    uniqueTag: trimmedTag,
    subTipo: String(row?.sub_tipo ?? row?.subTipo ?? '').trim(),
    tension: String(row?.tension ?? '').trim(),
    escAcc: String(row?.esc_acc ?? row?.escAcc ?? '').trim(),
    updatedAt: row?.updated_at || row?.updatedAt ? String(row.updated_at ?? row.updatedAt) : '',
  };
}

// A successful HTTP response alone does not confirm a committed batch.
function confirmedRegistryRows(response, sourceId, chunk) {
  let rows;
  try {
    rows = Array.isArray(response?.rows) ? response.rows.map(mapDbRowToGlobalIdRegistryRow) : [];
  } catch {
    throw new SupabaseIoError('Invalid registry receipt. Read again before retrying.',
      {code:'UNVERIFIED_WRITE', status:502});
  }
  const expected = new Map(chunk.map(row => [row.ifcGlobalId, row]));
  const matches = rows.length === chunk.length && response.upsertedCount === chunk.length &&
    rows.every(row => {
      const sent = expected.get(row.ifcGlobalId);
      if (!sent || row.sourceModelId !== sourceId || !ISO_TIMESTAMP_RE.test(row.updatedAt)
          || Number.isNaN(Date.parse(row.updatedAt))) return false;
      expected.delete(row.ifcGlobalId);
      if (sent.dimensions && !Object.keys(sent.dimensions).every(axis =>
        JSON.stringify(sent.dimensions[axis]) === JSON.stringify(row.dimensions?.[axis]))) return false;
      return ['uniqueTag','subTipo','tension','escAcc'].every(key => row[key] === sent[key]);
    });
  if (!matches) throw new SupabaseIoError('Registry did not confirm the submitted values. Read again before retrying.',
    {code:'UNVERIFIED_WRITE', status:502});
  return rows;
}

async function parseErrorFromResponse(res) {
  let bodyText = '';
  try {
    bodyText = await res.text();
  } catch {
    bodyText = '';
  }

  if (bodyText) {
    try {
      const json = JSON.parse(bodyText);
      const msg = json?.message || json?.error_description || json?.error || `HTTP ${res.status}`;
      const details = json?.details || json?.hint || '';
      const code = json?.code || `HTTP_${res.status}`;
      return new SupabaseIoError(details ? `${msg} (${details})` : msg, {
        status: res.status,
        code: String(code),
        details: String(details),
      });
    } catch {
      return new SupabaseIoError(`Supabase HTTP ${res.status}: ${bodyText.slice(0, 240)}`, {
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

/**
 * Creates a stateless PostgREST client for `public.tray_tag_registry`.
 *
 * @param {object} rawConfig
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.tableName]
 * @param {number} [options.batchSize]
 * @param {() => number} [options.nowImpl]
 */
export function createSupabaseRegistryClient(
  rawConfig,
  {
    fetchImpl = globalThis.fetch,
    tableName = 'tray_tag_registry',
    batchSize = 200,
    timeoutMs = 30000,
    nowImpl = () => Date.now(),
  } = {},
) {
  const normalized = normalizeSupabaseConfig(rawConfig);
  if (!normalized.valid) {
    throw new SupabaseIoError(normalized.error, { code: 'INVALID_CONFIG' });
  }
  if (typeof fetchImpl !== 'function') {
    throw new SupabaseIoError('No fetch implementation available.', { code: 'NO_FETCH' });
  }

  const { config } = normalized;
  const safeBatchSize = Math.max(1, Math.floor(Number(batchSize) || 200));
  const baseTableUrl = `${config.url}/rest/v1/${encodeURIComponent(tableName)}`;

  function buildHeaders(extra = {}) {
    return {
      apikey: config.anonKey,
      Authorization: `Bearer ${config.anonKey}`,
      Accept: 'application/json',
      ...extra,
    };
  }

  async function requestJson(url, init = {}, { signal } = {}) {
    if (signal?.aborted) {
      throw new SupabaseIoError('Operation cancelled.', { code: 'CANCELLED' });
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new SupabaseIoError('Browser is offline.', { code: 'OFFLINE' });
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timedOut = false;
    let timerId = null;
    const onAbort = () => controller?.abort();
    if (signal && controller) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    if (controller && timeoutMs > 0) {
      timerId = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
    }

    let res;
    try {
      res = await fetchImpl(url, {
        ...init,
        ...(controller ? { signal: controller.signal } : signal ? { signal } : {}),
      });
    } catch (err) {
      if (signal?.aborted) {
        throw new SupabaseIoError('Operation cancelled.', { code: 'CANCELLED' });
      }
      if (timedOut || err?.name === 'AbortError') {
        throw new SupabaseIoError('Request timed out.', { code: 'TIMEOUT' });
      }
      throw new SupabaseIoError(
        `Network error connecting to Supabase: ${err?.message || String(err)}`,
        { code: 'NETWORK_ERROR' },
      );
    } finally {
      if (timerId !== null) clearTimeout(timerId);
      if (signal && controller) signal.removeEventListener('abort', onAbort);
    }

    if (!res.ok) {
      throw await parseErrorFromResponse(res);
    }
    if (res.status === 204) return null;
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new SupabaseIoError('Invalid JSON response from Supabase.', {
        status: res.status,
        code: 'INVALID_JSON',
      });
    }
  }

  return {
    config,

    async testConnection({ signal } = {}) {
      const start = nowImpl();
      try {
        const url = `${baseTableUrl}?select=unique_tag&limit=1`;
        await requestJson(
          url,
          {
            method: 'GET',
            headers: buildHeaders(),
          },
          { signal },
        );
        return { ok: true, latencyMs: Math.max(0, nowImpl() - start) };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Math.max(0, nowImpl() - start),
          status: err?.status || 0,
          code: err?.code || 'SUPABASE_IO_ERROR',
          error: err?.message || String(err),
        };
      }
    },

    async fetchByProject(projectCode = config.projectCode, { tags, pageSize = 1000, signal } = {}) {
      const proj = String(projectCode ?? '').trim() || config.projectCode || 'DEFAULT';
      const selectCols = 'unique_tag,sub_tipo,tension,esc_acc,updated_at';

      if (Array.isArray(tags)) {
        const distinctTags = Array.from(
          new Set(tags.map((t) => String(t ?? '').trim()).filter(Boolean)),
        );
        if (distinctTags.length === 0) return [];

        const collected = [];
        for (let i = 0; i < distinctTags.length; i += safeBatchSize) {
          const slice = distinctTags.slice(i, i + safeBatchSize);
          const inExpr = `in.(${slice.map(quotePostgrestInValue).join(',')})`;
          const url =
            `${baseTableUrl}?select=${selectCols}` +
            `&project_code=eq.${encodeURIComponent(proj)}` +
            `&unique_tag=${encodeURIComponent(inExpr)}`;
          const data = await requestJson(
            url,
            {
              method: 'GET',
              headers: buildHeaders(),
            },
            { signal },
          );
          if (Array.isArray(data)) {
            for (const row of data) {
              const mapped = mapDbRowToRegistryRow(row);
              if (mapped.uniqueTag) collected.push(mapped);
            }
          }
        }
        return collected;
      }

      const safePageSize = Math.max(1, Math.floor(Number(pageSize) || 1000));
      const collected = [];
      let offset = 0;
      while (true) {
        const url =
          `${baseTableUrl}?select=${selectCols}` +
          `&project_code=eq.${encodeURIComponent(proj)}` +
          `&order=unique_tag.asc&limit=${safePageSize}&offset=${offset}`;
        const data = await requestJson(
          url,
          {
            method: 'GET',
            headers: buildHeaders(),
          },
          { signal },
        );
        if (!Array.isArray(data) || data.length === 0) break;
        for (const row of data) {
          const mapped = mapDbRowToRegistryRow(row);
          if (mapped.uniqueTag) collected.push(mapped);
        }
        if (data.length < safePageSize) break;
        offset += safePageSize;
      }
      return collected;
    },

    async upsertRows() {
      throw new SupabaseIoError(
        'Legacy tag-based upsertRows/deleteTags is retired. Use the authenticated gateway upsertByGlobalId with explicit insertOnly or expectedUpdatedAt.',
        { status: 410, code: 'RETIRED_LEGACY_WRITE' },
      );
    },
  };
}

/**
 * Validates central Supabase Auth & Gateway client configuration.
 * @param {object} raw
 * @returns {{ valid: boolean, config?: { centralUrl: string, publishableKey: string }, error?: string }}
 */
export function normalizeCentralAuthConfig(raw = {}) {
  const centralUrl = String(raw?.centralUrl ?? '').trim().replace(/\/+$/, '');
  const publishableKey = String(raw?.publishableKey ?? '').trim();

  if (!centralUrl) return { valid: false, error: 'Central Supabase URL is required.' };
  if (!/^https?:\/\//i.test(centralUrl)) {
    return { valid: false, error: 'Central Supabase URL must start with https:// or http://.' };
  }
  try {
    const parsed = new URL(centralUrl);
    if (!parsed.hostname) return { valid: false, error: 'Central Supabase URL hostname is missing.' };
  } catch {
    return { valid: false, error: 'Central Supabase URL is not a valid URL.' };
  }
  if (!publishableKey) return { valid: false, error: 'Central publishable key is required.' };

  return { valid: true, config: { centralUrl, publishableKey } };
}

async function fetchJsonWithGuard(fetchImpl, url, init = {}, { signal, timeoutMs = 30000 } = {}) {
  if (signal?.aborted) throw new SupabaseIoError('Operation cancelled.', { code: 'CANCELLED' });
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new SupabaseIoError('Browser is offline.', { code: 'OFFLINE' });
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  let timerId = null;
  const onAbort = () => controller?.abort();
  if (signal && controller) signal.addEventListener('abort', onAbort, { once: true });
  if (controller && timeoutMs > 0) {
    timerId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }
  let res;
  try {
    res = await fetchImpl(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : signal ? { signal } : {}),
    });
  } catch (err) {
    if (signal?.aborted) throw new SupabaseIoError('Operation cancelled.', { code: 'CANCELLED' });
    if (timedOut || err?.name === 'AbortError') {
      throw new SupabaseIoError('Request timed out.', { code: 'TIMEOUT' });
    }
    throw new SupabaseIoError('Network error connecting to Supabase.', { code: 'NETWORK_ERROR' });
  } finally {
    if (timerId !== null) clearTimeout(timerId);
    if (signal && controller) signal.removeEventListener('abort', onAbort);
  }
  if (!res.ok) throw await parseErrorFromResponse(res);
  if (res.status === 204) return null;
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new SupabaseIoError('Invalid JSON response from Supabase.', { status: res.status, code: 'INVALID_JSON' });
  }
}

/**
 * Central Supabase Auth & authorized destination directory client.
 */
export function createCentralAuthClient(
  rawConfig,
  { fetchImpl = globalThis.fetch, timeoutMs = 30000, nowImpl = () => Date.now() } = {},
) {
  const normalized = normalizeCentralAuthConfig(rawConfig);
  if (!normalized.valid) throw new SupabaseIoError(normalized.error, { code: 'INVALID_CONFIG' });
  if (typeof fetchImpl !== 'function') throw new SupabaseIoError('No fetch implementation available.', { code: 'NO_FETCH' });

  const { centralUrl, publishableKey } = normalized.config;
  const authHeaders = (accessToken) => ({
    apikey: publishableKey,
    Accept: 'application/json',
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  });

  function mapSession(data) {
    const expiresIn = Number(data?.expires_in ?? 3600);
    return {
      accessToken: String(data?.access_token ?? ''),
      refreshToken: String(data?.refresh_token ?? ''),
      expiresAt: nowImpl() + expiresIn * 1000,
      user: {
        id: String(data?.user?.id ?? ''),
        email: String(data?.user?.email ?? ''),
      },
    };
  }

  return {
    config: normalized.config,

    async signInWithPassword({ email, password, signal } = {}) {
      const data = await fetchJsonWithGuard(
        fetchImpl,
        `${centralUrl}/auth/v1/token?grant_type=password`,
        {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: String(email ?? '').trim(), password: String(password ?? '') }),
        },
        { signal, timeoutMs },
      );
      return mapSession(data);
    },

    async refreshSession({ refreshToken, signal } = {}) {
      const data = await fetchJsonWithGuard(
        fetchImpl,
        `${centralUrl}/auth/v1/token?grant_type=refresh_token`,
        {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: String(refreshToken ?? '') }),
        },
        { signal, timeoutMs },
      );
      return mapSession(data);
    },

    async signOut({ accessToken, signal } = {}) {
      if (!accessToken) return;
      try {
        await fetchJsonWithGuard(
          fetchImpl,
          `${centralUrl}/auth/v1/logout`,
          { method: 'POST', headers: authHeaders(accessToken) },
          { signal, timeoutMs },
        );
      } catch {
        /* local sign-out always proceeds */
      }
    },

    async listAuthorizedConnections({ accessToken, signal } = {}) {
      const [conns, prefs] = await Promise.all([
        fetchJsonWithGuard(
          fetchImpl,
          `${centralUrl}/rest/v1/authorized_connections?select=id,label,project_code,can_read,can_write&order=label.asc`,
          { method: 'GET', headers: authHeaders(accessToken) },
          { signal, timeoutMs },
        ),
        fetchJsonWithGuard(
          fetchImpl,
          `${centralUrl}/rest/v1/preferences?select=last_connection_id&limit=1`,
          { method: 'GET', headers: authHeaders(accessToken) },
          { signal, timeoutMs },
        ).catch(() => []),
      ]);
      const connections = (Array.isArray(conns) ? conns : []).map((c) => ({
        id: String(c.id),
        label: String(c.label ?? ''),
        projectCode: String(c.project_code ?? ''),
        canRead: Boolean(c.can_read),
        canWrite: Boolean(c.can_write),
      }));
      const lastConnectionId = Array.isArray(prefs) && prefs[0]?.last_connection_id ? String(prefs[0].last_connection_id) : '';
      return { connections, lastConnectionId };
    },

    async saveLastConnection({ accessToken, userId, connectionId, signal } = {}) {
      await fetchJsonWithGuard(
        fetchImpl,
        `${centralUrl}/rest/v1/preferences?on_conflict=user_id`,
        {
          method: 'POST',
          headers: {
            ...authHeaders(accessToken),
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: JSON.stringify({ user_id: userId, last_connection_id: connectionId }),
        },
        { signal, timeoutMs },
      );
    },
  };
}

/**
 * Authenticated Edge Function gateway transport implementing the registry client interface.
 * Never holds or exposes target DB URLs or keys.
 */
export function createSupabaseGatewayClient(
  rawConfig,
  {
    getAccessToken,
    connectionId,
    fetchImpl = globalThis.fetch,
    batchSize = 200,
    timeoutMs = 30000,
    nowImpl = () => Date.now(),
  } = {},
) {
  const normalized = normalizeCentralAuthConfig(rawConfig);
  if (!normalized.valid) throw new SupabaseIoError(normalized.error, { code: 'INVALID_CONFIG' });
  if (typeof fetchImpl !== 'function') throw new SupabaseIoError('No fetch implementation available.', { code: 'NO_FETCH' });
  const connId = String(connectionId ?? '').trim();
  if (!connId) throw new SupabaseIoError('Authorized connection selection is required.', { code: 'NO_CONNECTION' });

  const { centralUrl, publishableKey } = normalized.config;
  const gatewayUrl = `${centralUrl}/functions/v1/tray-registry-gateway`;
  const safeBatchSize = Math.max(1, Math.floor(Number(batchSize) || 200));

  async function callGateway(body, { signal } = {}) {
    const token = typeof getAccessToken === 'function' ? await getAccessToken() : '';
    if (!token) throw new SupabaseIoError('Session expired.', { status: 401, code: 'EXPIRED_SESSION' });
    return fetchJsonWithGuard(
      fetchImpl,
      gatewayUrl,
      {
        method: 'POST',
        headers: {
          apikey: publishableKey,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ connectionId: connId, ...body }),
      },
      { signal, timeoutMs },
    );
  }

  return {
    config: { ...normalized.config, connectionId: connId },

    async testConnection({ signal } = {}) {
      const start = nowImpl();
      try {
        const res = await callGateway({ operation: 'test' }, { signal });
        return { ok: true, latencyMs: Math.max(0, nowImpl() - start), projectCode: res?.projectCode || '' };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Math.max(0, nowImpl() - start),
          status: err?.status || 0,
          code: err?.code || 'GATEWAY_ERROR',
          error: err?.message || String(err),
        };
      }
    },

    async fetchByProject(_ignoredProject, { tags, signal } = {}) {
      const data = await callGateway(
        {
          operation: 'pull',
          ...(Array.isArray(tags) ? { tags } : {}),
        },
        { signal },
      );
      const rows = Array.isArray(data?.rows) ? data.rows : [];
      return rows.map(mapDbRowToRegistryRow).filter((r) => r.uniqueTag);
    },

    async upsertRows() {
      throw new SupabaseIoError(
        'Legacy tag-based upsertRows/deleteTags is retired. Use upsertByGlobalId with explicit insertOnly or expectedUpdatedAt.',
        { status: 410, code: 'RETIRED_LEGACY_WRITE' },
      );
    },

    async listSourceModels({ signal } = {}) {
      const data = await callGateway({ operation: 'list_sources' }, { signal });
      const list = Array.isArray(data?.sources) ? data.sources : [];
      return list.map((s) => ({
        id: String(s.id ?? ''),
        projectCode: String(s.project_code ?? s.projectCode ?? ''),
        label: String(s.label ?? ''),
        createdAt: s.created_at ? String(s.created_at) : '',
      }));
    },

    async createSourceModel(label, { signal } = {}) {
      const cleanLabel = String(label ?? '').trim();
      if (!cleanLabel) throw new SupabaseIoError('Source model label is required.', { code: 'INVALID_PAYLOAD' });
      const data = await callGateway({ operation: 'create_source', label: cleanLabel }, { signal });
      const s = data?.source || data;
      return {
        id: String(s?.id ?? ''),
        projectCode: String(s?.project_code ?? s?.projectCode ?? ''),
        label: String(s?.label ?? cleanLabel),
        createdAt: s?.created_at ? String(s.created_at) : '',
      };
    },

    async fetchByGlobalIds({ sourceModelId, globalIds = null, signal } = {}) {
      const srcId = String(sourceModelId ?? '').trim();
      if (!srcId) throw new SupabaseIoError('sourceModelId is required.', { status: 400, code: 'INVALID_PAYLOAD' });

      const validateBatchResponse = (data, requestedSliceSet = null, seenGids = new Set()) => {
        if (!data || data.complete !== true || !Array.isArray(data.rows)) {
          throw new SupabaseIoError('Incomplete or unverified GlobalId read response (missing complete=true or rows array).', {
            status: 502,
            code: 'TRUNCATED_READ',
          });
        }
        const validated = [];
        for (const raw of data.rows) {
          if (!raw || typeof raw !== 'object') {
            throw new SupabaseIoError('Malformed row in GlobalId read response.', {
              status: 502,
              code: 'AMBIGUOUS_READ',
            });
          }
          const mapped = mapDbRowToGlobalIdRegistryRow(raw);
          if (!IFC_GLOBAL_ID_RE.test(mapped.ifcGlobalId)) {
            throw new SupabaseIoError(`Invalid IFC GlobalId "${mapped.ifcGlobalId}" returned by gateway.`, {
              status: 502,
              code: 'AMBIGUOUS_READ',
            });
          }
          if (requestedSliceSet && !requestedSliceSet.has(mapped.ifcGlobalId)) {
            throw new SupabaseIoError(`Unrequested IFC GlobalId "${mapped.ifcGlobalId}" returned by gateway.`, {
              status: 502,
              code: 'AMBIGUOUS_READ',
            });
          }
          if (!mapped.sourceModelId || mapped.sourceModelId !== srcId) {
            throw new SupabaseIoError(`Missing or mismatched sourceModelId "${mapped.sourceModelId}" returned.`, {
              status: 502,
              code: 'AMBIGUOUS_READ',
            });
          }
          if (
            !mapped.updatedAt ||
            !ISO_TIMESTAMP_RE.test(mapped.updatedAt) ||
            Number.isNaN(Date.parse(mapped.updatedAt))
          ) {
            throw new SupabaseIoError(`Missing or malformed updated_at on "${mapped.ifcGlobalId}".`, {
              status: 502,
              code: 'MISSING_VERSION',
            });
          }
          if (seenGids.has(mapped.ifcGlobalId)) {
            throw new SupabaseIoError(`Duplicate GlobalId "${mapped.ifcGlobalId}" returned across batches.`, {
              status: 502,
              code: 'AMBIGUOUS_READ',
            });
          }
          seenGids.add(mapped.ifcGlobalId);
          validated.push(mapped);
        }
        return validated;
      };

      if (Array.isArray(globalIds)) {
        const distinctGids = Array.from(new Set(globalIds.map((g) => String(g ?? '')).filter(Boolean)));
        if (distinctGids.length === 0) return [];
        const collected = [];
        const seen = new Set();
        for (let i = 0; i < distinctGids.length; i += safeBatchSize) {
          const slice = distinctGids.slice(i, i + safeBatchSize);
          const sliceSet = new Set(slice);
          const data = await callGateway(
            { operation: 'pull_by_global_ids', sourceModelId: srcId, globalIds: slice },
            { signal },
          );
          collected.push(...validateBatchResponse(data, sliceSet, seen));
        }
        return collected;
      }

      const data = await callGateway(
        { operation: 'pull_by_global_ids', sourceModelId: srcId },
        { signal },
      );
      return validateBatchResponse(data, null, new Set());
    },

    async upsertByGlobalId({ sourceModelId, rows = [], signal, onChunk, beforeChunk } = {}) {
      const srcId = String(sourceModelId ?? '').trim();
      if (!srcId) throw new SupabaseIoError('sourceModelId is required.', { status: 400, code: 'INVALID_PAYLOAD' });
      const payloadRows = validateAndNormalizeGlobalIdBatch(rows);
      if (payloadRows.length === 0) {
        return { rows: [], upsertedCount: 0, confirmedChunks: 0, totalChunks: 0 };
      }

      const totalChunks = Math.ceil(payloadRows.length / safeBatchSize);
      const totalCount = payloadRows.length;
      let confirmedChunks = 0;
      let confirmedCount = 0;
      const savedRows = [];

      for (let i = 0; i < payloadRows.length; i += safeBatchSize) {
        const chunk = payloadRows.slice(i, i + safeBatchSize);
        let returned;
        let dispatched = false;
        try {
          if (typeof beforeChunk === 'function') {
            await beforeChunk({ chunkIndex: confirmedChunks, totalChunks, chunk });
          }
          dispatched = true;
          const res = await callGateway(
            { operation: chunk.some(r => r.dimensions) ? 'push_with_dimensions' : 'push_by_global_id', sourceModelId: srcId, rows: chunk },
            { signal },
          );
          returned = confirmedRegistryRows(res, srcId, chunk);
        } catch (err) {
          const isPreSendAbort = !dispatched;
          const unknownOutcome = dispatched && (err?.code === 'UNVERIFIED_WRITE' || err?.code === 'TIMEOUT' || err?.code === 'NETWORK_ERROR');
          const partial = {
            confirmedChunks,
            totalChunks,
            confirmedCount,
            totalCount,
            savedRows: savedRows.slice(),
            failedRows: isPreSendAbort ? [] : chunk.slice(),
            unsentRows: isPreSendAbort ? payloadRows.slice(i) : payloadRows.slice(i + chunk.length),
            unknownOutcome,
          };
          if (err instanceof SupabaseIoError) {
            err.partial = partial;
            throw err;
          }
          const wrapped = new SupabaseIoError(err?.message || String(err), {
            code: err?.code || 'CHUNK_FAILED',
            status: err?.status || 0,
            partial,
          });
          throw wrapped;
        }
        savedRows.push(...returned);
        confirmedChunks += 1;
        confirmedCount += chunk.length;
        onChunk?.({ confirmedChunks, totalChunks, confirmedCount, totalCount, chunkSavedRows: returned });
      }

      return { rows: savedRows, upsertedCount: confirmedCount, confirmedChunks, totalChunks };
    },
  };
}
