// packages/supabase-io/src/index.js
// Standalone Supabase PostgREST client for engineering tag registry synchronization.
// Zero workspace dependencies (ARCHITECTURE.md D4 / scripts/check-boundaries.py T1).

export class SupabaseIoError extends Error {
  constructor(message, { status = 0, code = 'SUPABASE_IO_ERROR', details = '' } = {}) {
    super(message);
    this.name = 'SupabaseIoError';
    this.status = status;
    this.code = code;
    this.details = details;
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

  async function requestJson(url, init = {}) {
    let res;
    try {
      res = await fetchImpl(url, init);
    } catch (err) {
      throw new SupabaseIoError(
        `Network error connecting to Supabase: ${err?.message || String(err)}`,
        { code: 'NETWORK_ERROR' },
      );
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

    async testConnection() {
      const start = nowImpl();
      try {
        const url = `${baseTableUrl}?select=unique_tag&limit=1`;
        await requestJson(url, {
          method: 'GET',
          headers: buildHeaders(),
        });
        return { ok: true, latencyMs: Math.max(0, nowImpl() - start) };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Math.max(0, nowImpl() - start),
          status: err?.status || 0,
          error: err?.message || String(err),
        };
      }
    },

    async fetchByProject(projectCode = config.projectCode, { tags, pageSize = 1000 } = {}) {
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
          const data = await requestJson(url, {
            method: 'GET',
            headers: buildHeaders(),
          });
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
        const data = await requestJson(url, {
          method: 'GET',
          headers: buildHeaders(),
        });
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

    async upsertRows(projectCode = config.projectCode, rows = []) {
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

      if (validRows.length === 0) {
        return { upsertedCount: 0 };
      }

      let upsertedCount = 0;
      for (let i = 0; i < validRows.length; i += safeBatchSize) {
        const chunk = validRows.slice(i, i + safeBatchSize);
        const url = `${baseTableUrl}?on_conflict=project_code,unique_tag`;
        await requestJson(url, {
          method: 'POST',
          headers: buildHeaders({
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal',
          }),
          body: JSON.stringify(chunk),
        });
        upsertedCount += chunk.length;
      }

      return { upsertedCount };
    },
  };
}
