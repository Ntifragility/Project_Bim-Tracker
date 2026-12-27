// supabase/functions/tray-registry-gateway/index.ts
// Authenticated gateway for Cable Tray Engineering Tag Registry.
// Validates user JWT, membership permissions, and resolves target DB URL + project_code + secret_ref server-side.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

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
]);
const WRITE_OPERATIONS = new Set(['create_source', 'push_by_global_id']);

function quoteIn(val: string) {
  return `"${String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

Deno.serve(async (req) => {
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

  const centralUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const centralServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const centralAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  if (!centralUrl || !centralServiceKey || !centralAnonKey) {
    return json({ error: 'Gateway configuration missing' }, 500);
  }

  // 1. Validate caller JWT
  const userClient = createClient(centralUrl, centralAnonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) {
    return json({ error: 'Expired or invalid session' }, 401);
  }
  const userId = userData.user.id;

  // 2. Check membership and resolve connection server-side
  const adminClient = createClient(centralUrl, centralServiceKey);
  const { data: membership, error: memErr } = await adminClient
    .from('memberships')
    .select('can_read, can_write, connections(id, label, project_code, target_url, secret_ref)')
    .eq('user_id', userId)
    .eq('connection_id', connectionId)
    .maybeSingle();

  if (memErr || !membership || !membership.connections) {
    return json({ error: 'Access denied for this connection' }, 403);
  }

  const needWrite = WRITE_OPERATIONS.has(operation);
  if (!membership.can_read || (needWrite && !membership.can_write)) {
    return json({ error: 'Insufficient permissions for this operation' }, 403);
  }

  const conn = Array.isArray(membership.connections) ? membership.connections[0] : membership.connections;
  const targetUrl = String(conn.target_url || '').replace(/\/+$/, '');
  const projectCode = String(conn.project_code || '').trim();
  // Never send a caller token to a URL supplied by a connection.
  const local = targetUrl === centralUrl.replace(/\/+$/, '');
  if (local) {
    const { data: access, error } = await userClient.from('tray_local_access')
      .select('can_read,can_write').eq('id', connectionId).eq('project_code', projectCode).maybeSingle();
    if (error) return json({ error: 'Local registry permissions unavailable' }, 503);
    if (!access?.can_read || (needWrite && !access.can_write)) {
      return json({ error: 'Insufficient local registry permissions' }, 403);
    }
  }
  const secretRef = local ? '' : String(conn.secret_ref || '').trim();
  const targetKey = secretRef ? Deno.env.get(secretRef) ?? '' : '';
  if (!targetUrl || !projectCode || (!local && !targetKey)) {
    return json({ error: 'Connection target secret unavailable' }, 500);
  }

  const targetHeaders = {
    apikey: local ? centralAnonKey : targetKey,
    Authorization: local ? authHeader : `Bearer ${targetKey}`,
    Accept: 'application/json',
  };
  const baseRestUrl = `${local ? centralUrl.replace(/\/+$/, '') : targetUrl}/rest/v1`;
  const tableUrl = `${baseRestUrl}/tray_tag_registry`;
  const sourcesUrl = `${baseRestUrl}/tray_source_models`;

  async function verifySourceModelInProject(sourceModelId: string) {
    if (!sourceModelId) return false;
    const checkUrl =
      `${sourcesUrl}?select=id&project_code=eq.${encodeURIComponent(projectCode)}` +
      `&id=eq.${encodeURIComponent(sourceModelId)}&limit=1`;
    const res = await fetch(checkUrl, { headers: targetHeaders });
    if (!res.ok) return false;
    const arr = await res.json();
    return Array.isArray(arr) && arr.length > 0;
  }

  // 3. Execute fixed-target operation without ever leaking target URL or key
  if (operation === 'list_sources') {
    const res = await fetch(
      `${sourcesUrl}?select=id,project_code,label,created_at&project_code=eq.${encodeURIComponent(projectCode)}&order=label.asc`,
      { headers: targetHeaders },
    );
    if (res.status === 404) return json({ error: 'Table missing' }, 404);
    if (!res.ok) return json({ error: 'Failed to list source models' }, 502);
    const sources = await res.json();
    return json({ sources: Array.isArray(sources) ? sources : [] });
  }

  if (operation === 'create_source') {
    const label = String(payload.label ?? '').trim();
    if (!label || label.length > 160) return json({ error: 'Valid source model label is required' }, 400);
    const res = await fetch(sourcesUrl, {
      method: 'POST',
      headers: {
        ...targetHeaders,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify([{ project_code: projectCode, label }]),
    });
    if (res.status === 404) return json({ error: 'Table missing' }, 404);
    if (!res.ok) return json({ error: 'Failed to create source model' }, 502);
    const created = await res.json();
    return json({ source: Array.isArray(created) ? created[0] : created });
  }

  if (operation === 'pull_by_global_ids') {
    const sourceModelId = String(payload.sourceModelId ?? '').trim();
    if (!sourceModelId) return json({ error: 'sourceModelId is required' }, 400);
    const validSource = await verifySourceModelInProject(sourceModelId);
    if (!validSource) return json({ error: 'Source model does not belong to this project' }, 403);

    const selectCols = 'id,source_model_id,ifc_global_id,unique_tag,sub_tipo,tension,esc_acc,updated_at';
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
        const inExpr = `in.(${slice.map(quoteIn).join(',')})`;
        const url =
          `${tableUrl}?select=${selectCols}` +
          `&project_code=eq.${encodeURIComponent(projectCode)}` +
          `&source_model_id=eq.${encodeURIComponent(sourceModelId)}` +
          `&ifc_global_id=${encodeURIComponent(inExpr)}` +
          `&limit=${slice.length + 1}`;
        const res = await fetch(url, {
          headers: { ...targetHeaders, Prefer: 'count=exact' },
        });
        if (res.status === 401) return json({ error: 'Expired or invalid session' }, 401);
        if (res.status === 403) return json({ error: 'Access denied for this project/source' }, 403);
        if (res.status === 404) return json({ error: 'Table missing' }, 404);
        if (!res.ok) return json({ error: 'Target GlobalId pull failed' }, 502);
        const part = await res.json();
        if (!Array.isArray(part)) return json({ error: 'Invalid GlobalId pull response' }, 502);

        // Verify exact count / Content-Range so truncated reads can never make existing rows appear new
        const contentRange = res.headers.get('content-range') || '';
        const slashIdx = contentRange.lastIndexOf('/');
        if (slashIdx >= 0) {
          const totalStr = contentRange.slice(slashIdx + 1).trim();
          const totalCount = Number.parseInt(totalStr, 10);
          if (Number.isFinite(totalCount) && totalCount > part.length) {
            return json({ error: 'Truncated GlobalId pull response detected' }, 502);
          }
        }
        if (part.length > slice.length) {
          return json({ error: 'Ambiguous GlobalId pull response: more rows returned than requested' }, 502);
        }
        for (const row of part as Array<Record<string, unknown>>) {
          const rgid = String(row?.ifc_global_id ?? '');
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
        const res = await fetch(url, { headers: targetHeaders });
        if (res.status === 401) return json({ error: 'Expired or invalid session' }, 401);
        if (res.status === 403) return json({ error: 'Access denied for this project/source' }, 403);
        if (res.status === 404) return json({ error: 'Table missing' }, 404);
        if (!res.ok) return json({ error: 'Target GlobalId pull failed' }, 502);
        const part = await res.json();
        if (!Array.isArray(part) || part.length === 0) break;
        rows.push(...part);
        if (part.length < limit) break;
        offset += limit;
      }
    }
    return json({ rows, complete: true });
  }

  if (operation === 'push_by_global_id') {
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
        // Preserve exact microsecond timestamp precision verbatim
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
        insert_only: insertOnly,
        expected_updated_at: expectedUpdatedAt,
      });
    }

    if (rpcRows.length === 0) {
      return json({ rows: [], upsertedCount: 0 });
    }

    // Single-transaction atomic batch execution via DB RPC (preserves RLS under SECURITY INVOKER)
    const rpcUrl = `${baseRestUrl}/rpc/tray_registry_apply_batch`;
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: {
        ...targetHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_project_code: projectCode,
        p_source_model_id: sourceModelId,
        p_updated_by: userData.user.email || userId,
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
        return json({ error: 'Registry batch RPC missing. Apply migration 202612260002 first.', code: 'MIGRATION_REQUIRED' }, 503);
      }
      return json({ error: 'Target atomic batch write failed' }, 502);
    }

    const savedRows = await res.json();
    const arr = Array.isArray(savedRows) ? savedRows : [];
    return json({ rows: arr, upsertedCount: arr.length });
  }

  if (operation === 'test') {
    const res = await fetch(`${tableUrl}?select=unique_tag&project_code=eq.${encodeURIComponent(projectCode)}&limit=1`, { headers: targetHeaders });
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
        const res = await fetch(url, { headers: targetHeaders });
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
        const res = await fetch(url, { headers: targetHeaders });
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
});
