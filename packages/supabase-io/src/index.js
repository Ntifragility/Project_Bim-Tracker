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

    async upsertRows(projectCode = config.projectCode, rows = [], { deleteTags = [], signal, onChunk } = {}) {
      if (!Array.isArray(rows)) {
        throw new SupabaseIoError('rows must be an array.', { code: 'INVALID_PAYLOAD' });
      }
      const proj = String(projectCode ?? '').trim() || config.projectCode || 'DEFAULT';
      const validRows = rows
        .map((r) => ({
          project_code: proj,
          unique_tag: String(r?.uniqueTag ?? '').trim(),
          sub_tipo: String(r?.subTipo ?? '').trim(),
          tension: String(r?.tension ?? '').trim(),
          esc_acc: String(r?.escAcc ?? '').trim(),
          ...(r?.updatedBy ? { updated_by: String(r.updatedBy).trim() } : {}),
        }))
        .filter((r) => r.unique_tag.length > 0);
      const cleanDeleteTags = Array.from(
        new Set((Array.isArray(deleteTags) ? deleteTags : []).map((t) => String(t ?? '').trim()).filter(Boolean)),
      );

      if (validRows.length === 0 && cleanDeleteTags.length === 0) {
        return { upsertedCount: 0, deletedCount: 0, confirmedChunks: 0, totalChunks: 0 };
      }

      const upsertChunks = Math.ceil(validRows.length / safeBatchSize);
      const deleteChunks = Math.ceil(cleanDeleteTags.length / safeBatchSize);
      const totalCount = validRows.length + cleanDeleteTags.length;
      const totalChunks = upsertChunks + deleteChunks;
      let confirmedChunks = 0;
      let confirmedCount = 0;
      let deletedCount = 0;

      for (let i = 0; i < validRows.length; i += safeBatchSize) {
        const chunk = validRows.slice(i, i + safeBatchSize);
        const url = `${baseTableUrl}?on_conflict=project_code,unique_tag`;
        try {
          await requestJson(
            url,
            {
              method: 'POST',
              headers: buildHeaders({
                'Content-Type': 'application/json',
                Prefer: 'resolution=merge-duplicates,return=minimal',
              }),
              body: JSON.stringify(chunk),
            },
            { signal },
          );
        } catch (err) {
          const partial = { confirmedChunks, totalChunks, confirmedCount, totalCount };
          if (err instanceof SupabaseIoError) {
            err.partial = partial;
            throw err;
          }
          throw new SupabaseIoError(err?.message || String(err), {
            code: err?.code || 'CHUNK_FAILED',
            status: err?.status || 0,
            partial,
          });
        }
        confirmedChunks += 1;
        confirmedCount += chunk.length;
        onChunk?.({ confirmedChunks, totalChunks, confirmedCount, totalCount });
      }

      for (let i = 0; i < cleanDeleteTags.length; i += safeBatchSize) {
        const slice = cleanDeleteTags.slice(i, i + safeBatchSize);
        const inExpr = `in.(${slice.map(quotePostgrestInValue).join(',')})`;
        const url =
          `${baseTableUrl}?project_code=eq.${encodeURIComponent(proj)}` +
          `&unique_tag=${encodeURIComponent(inExpr)}`;
        try {
          await requestJson(
            url,
            {
              method: 'DELETE',
              headers: buildHeaders({ Prefer: 'return=minimal' }),
            },
            { signal },
          );
        } catch (err) {
          const partial = { confirmedChunks, totalChunks, confirmedCount, totalCount };
          if (err instanceof SupabaseIoError) {
            err.partial = partial;
            throw err;
          }
          throw new SupabaseIoError(err?.message || String(err), {
            code: err?.code || 'CHUNK_FAILED',
            status: err?.status || 0,
            partial,
          });
        }
        confirmedChunks += 1;
        confirmedCount += slice.length;
        deletedCount += slice.length;
        onChunk?.({ confirmedChunks, totalChunks, confirmedCount, totalCount });
      }

      return { upsertedCount: confirmedCount - deletedCount, deletedCount, confirmedChunks, totalChunks };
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
      if (!srcId) throw new SupabaseIoError('sourceModelId is required.', { code: 'INVALID_PAYLOAD' });
      const data = await callGateway(
        {
          operation: 'pull_by_global_ids',
          sourceModelId: srcId,
          ...(Array.isArray(globalIds) ? { globalIds } : {}),
        },
        { signal },
      );
      const rows = Array.isArray(data?.rows) ? data.rows : [];
      return rows.map(mapDbRowToGlobalIdRegistryRow).filter((r) => r.ifcGlobalId);
    },

    async upsertByGlobalId({ sourceModelId, rows = [], signal, onChunk } = {}) {
      const srcId = String(sourceModelId ?? '').trim();
      if (!srcId) throw new SupabaseIoError('sourceModelId is required.', { code: 'INVALID_PAYLOAD' });
      if (!Array.isArray(rows)) throw new SupabaseIoError('rows must be an array.', { code: 'INVALID_PAYLOAD' });
      const payloadRows = rows.map((r) => {
        const rawTag = r?.uniqueTag;
        const cleanTag = rawTag === null || rawTag === undefined ? null : (String(rawTag).trim() || null);
        return {
          ifcGlobalId: String(r?.ifcGlobalId ?? ''),
          uniqueTag: cleanTag,
          subTipo: String(r?.subTipo ?? '').trim(),
          tension: String(r?.tension ?? '').trim(),
          escAcc: String(r?.escAcc ?? '').trim(),
          ...(r?.expectedUpdatedAt ? { expectedUpdatedAt: String(r.expectedUpdatedAt) } : {}),
          ...(r?.insertOnly ? { insertOnly: true } : {}),
        };
      });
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
        let res;
        try {
          res = await callGateway(
            { operation: 'push_by_global_id', sourceModelId: srcId, rows: chunk },
            { signal },
          );
        } catch (err) {
          const partial = { confirmedChunks, totalChunks, confirmedCount, totalCount };
          if (err instanceof SupabaseIoError) {
            err.partial = partial;
            throw err;
          }
          throw new SupabaseIoError(err?.message || String(err), {
            code: err?.code || 'CHUNK_FAILED',
            status: err?.status || 0,
            partial,
          });
        }
        const returned = Array.isArray(res?.rows) ? res.rows.map(mapDbRowToGlobalIdRegistryRow) : [];
        savedRows.push(...returned);
        confirmedChunks += 1;
        confirmedCount += chunk.length;
        onChunk?.({ confirmedChunks, totalChunks, confirmedCount, totalCount });
      }

      return { rows: savedRows, upsertedCount: confirmedCount, confirmedChunks, totalChunks };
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

    async upsertRows(_ignoredProject, rows = [], { deleteTags = [], signal, onChunk } = {}) {
      if (!Array.isArray(rows)) throw new SupabaseIoError('rows must be an array.', { code: 'INVALID_PAYLOAD' });
      const validRows = rows
        .map((r) => ({
          uniqueTag: String(r?.uniqueTag ?? '').trim(),
          subTipo: String(r?.subTipo ?? '').trim(),
          tension: String(r?.tension ?? '').trim(),
          escAcc: String(r?.escAcc ?? '').trim(),
        }))
        .filter((r) => r.uniqueTag.length > 0);
      const cleanDeleteTags = Array.from(
        new Set((Array.isArray(deleteTags) ? deleteTags : []).map((t) => String(t ?? '').trim()).filter(Boolean)),
      );
      if (validRows.length === 0 && cleanDeleteTags.length === 0) {
        return { upsertedCount: 0, deletedCount: 0, confirmedChunks: 0, totalChunks: 0 };
      }

      const upsertChunks = Math.ceil(validRows.length / safeBatchSize);
      const deleteChunks = Math.ceil(cleanDeleteTags.length / safeBatchSize);
      const totalCount = validRows.length + cleanDeleteTags.length;
      const totalChunks = upsertChunks + deleteChunks;
      let confirmedChunks = 0;
      let confirmedCount = 0;
      let deletedCount = 0;

      for (let i = 0; i < validRows.length; i += safeBatchSize) {
        const chunk = validRows.slice(i, i + safeBatchSize);
        try {
          await callGateway({ operation: 'push', rows: chunk }, { signal });
        } catch (err) {
          const partial = { confirmedChunks, totalChunks, confirmedCount, totalCount };
          if (err instanceof SupabaseIoError) {
            err.partial = partial;
            throw err;
          }
          throw new SupabaseIoError(err?.message || String(err), {
            code: err?.code || 'CHUNK_FAILED',
            status: err?.status || 0,
            partial,
          });
        }
        confirmedChunks += 1;
        confirmedCount += chunk.length;
        onChunk?.({ confirmedChunks, totalChunks, confirmedCount, totalCount });
      }

      for (let i = 0; i < cleanDeleteTags.length; i += safeBatchSize) {
        const slice = cleanDeleteTags.slice(i, i + safeBatchSize);
        try {
          await callGateway({ operation: 'push', rows: [], deleteTags: slice }, { signal });
        } catch (err) {
          const partial = { confirmedChunks, totalChunks, confirmedCount, totalCount };
          if (err instanceof SupabaseIoError) {
            err.partial = partial;
            throw err;
          }
          throw new SupabaseIoError(err?.message || String(err), {
            code: err?.code || 'CHUNK_FAILED',
            status: err?.status || 0,
            partial,
          });
        }
        confirmedChunks += 1;
        confirmedCount += slice.length;
        deletedCount += slice.length;
        onChunk?.({ confirmedChunks, totalChunks, confirmedCount, totalCount });
      }

      return { upsertedCount: confirmedCount - deletedCount, deletedCount, confirmedChunks, totalChunks };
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
      if (!srcId) throw new SupabaseIoError('sourceModelId is required.', { code: 'INVALID_PAYLOAD' });
      const data = await callGateway(
        {
          operation: 'pull_by_global_ids',
          sourceModelId: srcId,
          ...(Array.isArray(globalIds) ? { globalIds } : {}),
        },
        { signal },
      );
      const rows = Array.isArray(data?.rows) ? data.rows : [];
      return rows.map(mapDbRowToGlobalIdRegistryRow).filter((r) => r.ifcGlobalId);
    },

    async upsertByGlobalId({ sourceModelId, rows = [], signal, onChunk } = {}) {
      const srcId = String(sourceModelId ?? '').trim();
      if (!srcId) throw new SupabaseIoError('sourceModelId is required.', { code: 'INVALID_PAYLOAD' });
      if (!Array.isArray(rows)) throw new SupabaseIoError('rows must be an array.', { code: 'INVALID_PAYLOAD' });
      const payloadRows = rows.map((r) => {
        const rawTag = r?.uniqueTag;
        const cleanTag = rawTag === null || rawTag === undefined ? null : (String(rawTag).trim() || null);
        return {
          ifcGlobalId: String(r?.ifcGlobalId ?? ''),
          uniqueTag: cleanTag,
          subTipo: String(r?.subTipo ?? '').trim(),
          tension: String(r?.tension ?? '').trim(),
          escAcc: String(r?.escAcc ?? '').trim(),
          ...(r?.expectedUpdatedAt ? { expectedUpdatedAt: String(r.expectedUpdatedAt) } : {}),
          ...(r?.insertOnly ? { insertOnly: true } : {}),
        };
      });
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
        let res;
        try {
          res = await callGateway(
            { operation: 'push_by_global_id', sourceModelId: srcId, rows: chunk },
            { signal },
          );
        } catch (err) {
          const partial = { confirmedChunks, totalChunks, confirmedCount, totalCount };
          if (err instanceof SupabaseIoError) {
            err.partial = partial;
            throw err;
          }
          throw new SupabaseIoError(err?.message || String(err), {
            code: err?.code || 'CHUNK_FAILED',
            status: err?.status || 0,
            partial,
          });
        }
        const returned = Array.isArray(res?.rows) ? res.rows.map(mapDbRowToGlobalIdRegistryRow) : [];
        savedRows.push(...returned);
        confirmedChunks += 1;
        confirmedCount += chunk.length;
        onChunk?.({ confirmedChunks, totalChunks, confirmedCount, totalCount });
      }

      return { rows: savedRows, upsertedCount: confirmedCount, confirmedChunks, totalChunks };
    },
  };
}
