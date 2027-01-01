// supabase/functions/tray-registry-gateway/index.ts
// Authenticated gateway for Cable Tray Engineering Tag Registry.
// Same-project access only. Auth and PostgREST share the caller session.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

const IFC_GLOBAL_ID_RE = /^[0-3][0-9A-Za-z_$]{21}$/;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})$/;
const ALLOWED_OPERATIONS = new Set([
  'test',
  'pull',
  'list_sources',
  'create_source',
  'pull_by_global_ids',
  'push_by_global_id',
  'push_with_dimensions',
]);
const WRITE_OPERATIONS = new Set(['create_source', 'push_by_global_id', 'push_with_dimensions']);

function quoteIn(val: string) {
  return `"${String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// Strictly validates PostgREST exact Content-Range header against the returned slice length:
// - Empty slice (0 rows): requires exact "*/0"
// - Non-empty slice (N rows): requires exact "0-(N-1)/N"
// Rejects missing, wildcard ("*"), malformed, or inconsistent totals.
function parseAndValidateExactContentRange(headerValue: string | null, returnedCount: number): boolean {
  if (typeof headerValue !== 'string') return false;
  const trimmed = headerValue.trim();
  if (!trimmed) return false;
  if (returnedCount === 0) {
    return trimmed === '*/0';
  }
  const m = /^(\d+)-(\d+)\/(\d+)$/.exec(trimmed);
  if (!m) return false;
  const start = Number.parseInt(m[1], 10);
  const end = Number.parseInt(m[2], 10);
  const total = Number.parseInt(m[3], 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(total)) return false;
  return start === 0 && end === returnedCount - 1 && total === returnedCount;
}

export async function handleGatewayRequest(
  req: Request,
  {
    fetchImpl = fetch,
    envOverride = null,
  }: {
    fetchImpl?: typeof fetch;
    envOverride?: Record<string, string | undefined> | null;
  } = {},
): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return json({ error: 'Authentication required' }, 401);
  }

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return json({ error: 'Expected a JSON object' }, 400);
  }

  // Reject any client attempt to override target URL, table, or project code
  if ('url' in payload || 'targetUrl' in payload || 'tableName' in payload || 'projectCode' in payload || 'project_code' in payload) {
    return json({ error: 'Target overrides are not permitted' }, 400);
  }

  const connectionId = String(payload.connectionId ?? '').trim();
  const operation = String(payload.operation ?? '').trim();
  if (operation === 'push') {
    return json({ error: 'Legacy tag-based push/delete is retired. Use push_by_global_id with optimistic concurrency.' }, 410);
  }
  if (!connectionId || !ALLOWED_OPERATIONS.has(operation)) {
    return json({ error: 'Valid connectionId and operation are required' }, 400);
  }

  const rawProjectUrl = envOverride ? envOverride.SUPABASE_URL : Deno.env.get('SUPABASE_URL');
  const anonKey = envOverride ? envOverride.SUPABASE_ANON_KEY : Deno.env.get('SUPABASE_ANON_KEY');
  const projectUrl = (rawProjectUrl ?? '').replace(/\/+$/, '');
  if (!projectUrl || !anonKey) return json({ error: 'Gateway configuration missing' }, 500);

  const targetHeaders = { apikey: anonKey, Authorization: authHeader, Accept: 'application/json' };
  const baseRestUrl = projectUrl + '/rest/v1';
  const options = { headers: targetHeaders, redirect: 'error' as const };
  let user: { id: string; email?: string };
  let membership: { id: string; project_code: string; can_read: boolean; can_write: boolean };
  try {
    const auth = await fetchImpl(projectUrl + '/auth/v1/user', options);
    if (auth.status === 401 || auth.status === 403) return json({ error: 'Expired or invalid session' }, 401);
    if (!auth.ok) return json({ error: 'Authentication unavailable' }, 503);
    user = await auth.json();
    if (!user?.id) return json({ error: 'Invalid session' }, 401);

    // The view restricts rows by auth.uid() and local destination.
    const access = await fetchImpl(
      baseRestUrl + '/tray_local_access?select=id,project_code,can_read,can_write' +
      '&id=eq.' + encodeURIComponent(connectionId) + '&limit=2',
      options,
    );
    if (!access.ok) return json({ error: 'Local registry permissions unavailable' }, 503);
    const rows = await access.json();
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== connectionId) {
      return json({ error: 'Access denied for this connection' }, 403);
    }
    membership = rows[0];
  } catch {
    return json({ error: 'Registry authentication or permissions unavailable' }, 503);
  }

  const needWrite = WRITE_OPERATIONS.has(operation);
  if (!membership.can_read || (needWrite && !membership.can_write)) {
    return json({ error: 'Insufficient permissions for this operation' }, 403);
  }
  const projectCode = membership.project_code?.trim();
  if (!projectCode) return json({ error: 'Missing local project code' }, 503);

  const tableUrl = `${baseRestUrl}/tray_tag_registry`;
  const sourcesUrl = `${baseRestUrl}/tray_source_models`;

  async function verifySourceModelInProject(sourceModelId: string) {
    if (!sourceModelId) return false;
    const checkUrl =
      `${sourcesUrl}?select=id&project_code=eq.${encodeURIComponent(projectCode)}` +
      `&id=eq.${encodeURIComponent(sourceModelId)}&limit=1`;
    const res = await fetchImpl(checkUrl, { headers: targetHeaders, redirect: 'error' as const });
    if (!res.ok) return false;
    const arr = await res.json();
    return Array.isArray(arr) && arr.length > 0;
  }

  if (operation === 'list_sources') {
    const res = await fetchImpl(
      `${sourcesUrl}?select=id,project_code,label,created_at&project_code=eq.${encodeURIComponent(projectCode)}&order=label.asc`,
      { headers: targetHeaders, redirect: 'error' as const },
    );
    if (res.status === 404) return json({ error: 'Table missing' }, 404);
    if (!res.ok) return json({ error: 'Failed to list source models' }, 502);
    const sources = await res.json();
    return json({ sources: Array.isArray(sources) ? sources : [] });
  }

  if (operation === 'create_source') {
    const label = String(payload.label ?? '').trim();
    if (!label || label.length > 160) return json({ error: 'Valid source model label is required' }, 400);
    const res = await fetchImpl(sourcesUrl, {
      method: 'POST',
      headers: {
        ...targetHeaders,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      redirect: 'error' as const,
      body: JSON.stringify([{ project_code: projectCode, label }]),
    });
    if (res.status === 404) return json({ error: 'Table missing' }, 404);
    if (res.status === 403) return json({ error: 'Access denied for this project' }, 403);
    if (!res.ok) return json({ error: 'Failed to create source model' }, 502);
    const created = await res.json();
    return json({ source: Array.isArray(created) ? created[0] : created });
  }

  if (operation === 'pull_by_global_ids') {
    const sourceModelId = String(payload.sourceModelId ?? '').trim();
    if (!sourceModelId) return json({ error: 'sourceModelId is required' }, 400);
    const validSource = await verifySourceModelInProject(sourceModelId);
    if (!validSource) return json({ error: 'Source model does not belong to this project' }, 403);

    const selectCols = 'id,source_model_id,ifc_global_id,unique_tag,sub_tipo,tension,esc_acc,dimensions,updated_at';
    const rawGlobalIds = Array.isArray(payload.globalIds) ? payload.globalIds : null;
    const rows: unknown[] = [];

    if (rawGlobalIds) {
      const requested = rawGlobalIds.map((g) => String(g ?? ''));
      for (const g of requested) {
        if (!IFC_GLOBAL_ID_RE.test(g)) {
          return json({ error: `Malformed IFC GlobalId in pull request: "${g}"` }, 400);
        }
      }
      const cleanGids = Array.from(new Set(requested));
      const seenReturnedGids = new Set<string>();
      for (let i = 0; i < cleanGids.length; i += 200) {
        const slice = cleanGids.slice(i, i + 200);
        const sliceSet = new Set(slice);
        const inExpr = `in.(${slice.map(quoteIn).join(',')})`;
        const url =
          `${tableUrl}?select=${selectCols}` +
          `&project_code=eq.${encodeURIComponent(projectCode)}` +
          `&source_model_id=eq.${encodeURIComponent(sourceModelId)}` +
          `&ifc_global_id=${encodeURIComponent(inExpr)}` +
          `&limit=${slice.length + 1}`;
        const res = await fetchImpl(url, {
          headers: { ...targetHeaders, Prefer: 'count=exact' },
          redirect: 'error' as const,
        });
        if (res.status === 401) return json({ error: 'Expired or invalid session' }, 401);
        if (res.status === 403) return json({ error: 'Access denied for this project/source' }, 403);
        if (res.status === 404) return json({ error: 'Table missing' }, 404);
        if (!res.ok) return json({ error: 'Target GlobalId pull failed' }, 502);

        let part: unknown;
        try {
          part = await res.json();
        } catch {
          return json({ error: 'Malformed JSON in GlobalId pull response' }, 502);
        }
        if (!Array.isArray(part)) return json({ error: 'Invalid GlobalId pull response' }, 502);

        // Require valid exact Content-Range matching full returned count (including */0 for empty)
        const contentRange = res.headers.get('content-range');
        if (!parseAndValidateExactContentRange(contentRange, part.length)) {
          return json({ error: 'Incomplete, missing, or inconsistent Content-Range in GlobalId pull response' }, 502);
        }
        if (part.length > slice.length) {
          return json({ error: 'Ambiguous GlobalId pull response: more rows returned than requested' }, 502);
        }

        for (const row of part as Array<Record<string, unknown>>) {
          const rgid = String(row?.ifc_global_id ?? '');
          const rsrc = String(row?.source_model_id ?? '');
          const rver = String(row?.updated_at ?? '').trim();
          if (!IFC_GLOBAL_ID_RE.test(rgid) || !sliceSet.has(rgid)) {
            return json({ error: `Unexpected or invalid GlobalId "${rgid}" in pull response` }, 502);
          }
          if (rsrc !== sourceModelId) {
            return json({ error: `Mismatched source_model_id "${rsrc}" in pull response` }, 502);
          }
          if (!rver || !ISO_TIMESTAMP_RE.test(rver) || Number.isNaN(Date.parse(rver))) {
            return json({ error: `Missing or malformed updated_at on "${rgid}" in pull response` }, 502);
          }
          if (seenReturnedGids.has(rgid)) {
            return json({ error: `Duplicate GlobalId "${rgid}" in pull response` }, 502);
          }
          seenReturnedGids.add(rgid);
          rows.push(row);
        }
      }
    } else {
      let offset = 0;
      const limit = 1000;
      while (true) {
        const url =
          `${tableUrl}?select=${selectCols}` +
          `&project_code=eq.${encodeURIComponent(projectCode)}` +
          `&source_model_id=eq.${encodeURIComponent(sourceModelId)}` +
          `&order=ifc_global_id.asc&limit=${limit}&offset=${offset}`;
        const res = await fetchImpl(url, {
          headers: { ...targetHeaders, Prefer: 'count=exact' },
          redirect: 'error' as const,
        });
        if (res.status === 401) return json({ error: 'Expired or invalid session' }, 401);
        if (res.status === 403) return json({ error: 'Access denied for this project/source' }, 403);
        if (res.status === 404) return json({ error: 'Table missing' }, 404);
        if (!res.ok) return json({ error: 'Target GlobalId pull failed' }, 502);
        const part = await res.json();
        if (!Array.isArray(part)) return json({ error: 'Invalid GlobalId pull response' }, 502);
        if (part.length === 0) break;
        rows.push(...part);
        if (part.length < limit) break;
        offset += limit;
      }
    }
    return json({ rows, complete: true });
  }

  if (operation === 'push_by_global_id' || operation === 'push_with_dimensions') {
    const sourceModelId = String(payload.sourceModelId ?? '').trim();
    if (!sourceModelId) return json({ error: 'sourceModelId is required' }, 400);
    const validSource = await verifySourceModelInProject(sourceModelId);
    if (!validSource) return json({ error: 'Source model does not belong to this project' }, 403);

    if (!Array.isArray(payload.rows)) {
      return json({ error: 'rows must be an array' }, 400);
    }
    const rawRows = payload.rows;
    const seenGids = new Set<string>();
    const seenNormTags = new Set<string>();
    const rpcRows: Array<{
      ifc_global_id: string;
      unique_tag: string | null;
      sub_tipo: string;
      tension: string;
      esc_acc: string;
      dimensions?: unknown;
      insert_only: boolean;
      expected_updated_at: string | null;
    }> = [];

    // Validate the ENTIRE batch before issuing any write
    for (let i = 0; i < rawRows.length; i += 1) {
      const r = rawRows[i] as Record<string, unknown>;
      if (!r || typeof r !== 'object') {
        return json({ error: `Row ${i} must be an object` }, 400);
      }
      const gid = String(r.ifcGlobalId ?? '');
      if (!IFC_GLOBAL_ID_RE.test(gid)) {
        return json({ error: `Malformed IFC GlobalId at row ${i}: "${gid}"` }, 400);
      }
      if (seenGids.has(gid)) {
        return json({ error: `Duplicate IFC GlobalId in request: "${gid}"` }, 400);
      }
      seenGids.add(gid);

      const rawTag = r.uniqueTag;
      const cleanTag = rawTag === null || rawTag === undefined ? null : (String(rawTag).trim() || null);
      if (cleanTag !== null) {
        const normTag = cleanTag.toUpperCase();
        if (seenNormTags.has(normTag)) {
          return json({ error: `Duplicate UNIQUE TAG in request: "${cleanTag}"` }, 400);
        }
        seenNormTags.add(normTag);
      }

      // Strict concurrency mode validation: EXACTLY ONE of insertOnly=true OR valid ISO expectedUpdatedAt
      if (r.insertOnly !== undefined && typeof r.insertOnly !== 'boolean') {
        return json({ error: `Row ${i} (${gid}): insertOnly must be a boolean` }, 400);
      }
      const insertOnly = r.insertOnly === true;
      const rawExpected = r.expectedUpdatedAt;
      const hasExpected = rawExpected !== undefined && rawExpected !== null && rawExpected !== '';
      let expectedUpdatedAt: string | null = null;
      if (hasExpected) {
        if (typeof rawExpected !== 'string' || !ISO_TIMESTAMP_RE.test(rawExpected.trim()) || Number.isNaN(Date.parse(rawExpected.trim()))) {
          return json({ error: `Row ${i} (${gid}): malformed expectedUpdatedAt timestamp` }, 400);
        }
        expectedUpdatedAt = rawExpected.trim();
      }

      if (insertOnly && expectedUpdatedAt !== null) {
        return json({ error: `Row ${i} (${gid}): cannot specify both insertOnly and expectedUpdatedAt` }, 400);
      }
      if (!insertOnly && expectedUpdatedAt === null) {
        return json({ error: `Row ${i} (${gid}): must specify either insertOnly=true or expectedUpdatedAt` }, 400);
      }

      rpcRows.push({
        ifc_global_id: gid,
        unique_tag: cleanTag,
        sub_tipo: String(r.subTipo ?? '').trim(),
        tension: String(r.tension ?? '').trim(),
        esc_acc: String(r.escAcc ?? '').trim(),
        ...(r.dimensions !== undefined ? { dimensions: r.dimensions } : {}),
        insert_only: insertOnly,
        expected_updated_at: expectedUpdatedAt,
      });
    }

    if (rpcRows.length === 0) {
      return json({ rows: [], upsertedCount: 0 });
    }

    // Single-transaction atomic batch execution via DB RPC (preserves RLS under SECURITY INVOKER)
    const rpcUrl = `${baseRestUrl}/rpc/tray_registry_apply_batch_v2`;
    const res = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: {
        ...targetHeaders,
        'Content-Type': 'application/json',
      },
      redirect: 'error' as const,
      body: JSON.stringify({
        p_project_code: projectCode,
        p_source_model_id: sourceModelId,
        p_updated_by: user.email || user.id,
        p_rows: rpcRows,
      }),
    });

    if (!res.ok) {
      let pgCode = '';
      let pgMsg = '';
      try {
        const errJson = await res.json();
        pgCode = String(errJson?.code ?? '');
        pgMsg = String(errJson?.message ?? errJson?.error ?? '');
      } catch {
        pgMsg = '';
      }
      if (res.status === 409 || pgCode === '23505') {
        return json({ error: pgMsg || 'Concurrent insert or duplicate UNIQUE TAG conflict', code: 'CONFLICT' }, 409);
      }
      if (pgCode === '40001') {
        return json({ error: pgMsg || 'Stale edit conflict. Pull latest before retrying.', code: 'STALE_CONFLICT' }, 409);
      }
      if (pgCode === '22023' || pgCode === '23514') {
        return json({ error: pgMsg || 'Invalid batch payload', code: 'INVALID_PAYLOAD' }, 400);
      }
      if (res.status === 403 || pgCode === '42501') {
        return json({ error: pgMsg || 'Access denied for this project/source', code: 'FORBIDDEN' }, 403);
      }
      if (res.status === 404 || pgCode === '42883' || pgCode === 'PGRST202') {
        return json({ error: 'Registry batch RPC missing. Apply migration 202612300001 first.', code: 'MIGRATION_REQUIRED' }, 503);
      }
      return json({ error: 'Target atomic batch write failed' }, 502);
    }

    const savedRows = await res.json();
    const arr = Array.isArray(savedRows) ? savedRows : [];
    return json({ rows: arr, upsertedCount: arr.length });
  }

  if (operation === 'test') {
    const res = await fetchImpl(`${tableUrl}?select=unique_tag&project_code=eq.${encodeURIComponent(projectCode)}&limit=1`, {
      headers: targetHeaders,
      redirect: 'error' as const,
    });
    if (res.status === 404) return json({ error: 'Table missing' }, 404);
    if (!res.ok) return json({ error: 'Target connection check failed' }, 502);
    return json({ ok: true, projectCode });
  }

  if (operation === 'pull') {
    const tags = Array.isArray(payload.tags)
      ? Array.from(new Set(payload.tags.map((t) => String(t ?? '').trim()).filter(Boolean)))
      : null;
    const selectCols = 'unique_tag,sub_tipo,tension,esc_acc,updated_at';
    const rows: unknown[] = [];

    if (tags && tags.length > 0) {
      for (let i = 0; i < tags.length; i += 200) {
        const slice = tags.slice(i, i + 200);
        const inExpr = `in.(${slice.map(quoteIn).join(',')})`;
        const url = `${tableUrl}?select=${selectCols}&project_code=eq.${encodeURIComponent(projectCode)}&unique_tag=${encodeURIComponent(inExpr)}`;
        const res = await fetchImpl(url, { headers: targetHeaders, redirect: 'error' as const });
        if (res.status === 404) return json({ error: 'Table missing' }, 404);
        if (!res.ok) return json({ error: 'Target pull failed' }, 502);
        const part = await res.json();
        if (Array.isArray(part)) rows.push(...part);
      }
    } else if (!tags) {
      let offset = 0;
      const limit = 1000;
      while (true) {
        const url = `${tableUrl}?select=${selectCols}&project_code=eq.${encodeURIComponent(projectCode)}&order=unique_tag.asc&limit=${limit}&offset=${offset}`;
        const res = await fetchImpl(url, { headers: targetHeaders, redirect: 'error' as const });
        if (res.status === 404) return json({ error: 'Table missing' }, 404);
        if (!res.ok) return json({ error: 'Target pull failed' }, 502);
        const part = await res.json();
        if (!Array.isArray(part) || part.length === 0) break;
        rows.push(...part);
        if (part.length < limit) break;
        offset += limit;
      }
    }
    return json({ rows });
  }

  return json({ error: 'Unsupported operation' }, 400);
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  Deno.serve((req) => handleGatewayRequest(req));
}
