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
const ALLOWED_OPERATIONS = new Set([
  'test',
  'pull',
  'push',
  'list_sources',
  'create_source',
  'pull_by_global_ids',
  'push_by_global_id',
]);
const WRITE_OPERATIONS = new Set(['push', 'create_source', 'push_by_global_id']);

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
  if ((needWrite && !membership.can_write) || (!needWrite && !membership.can_read)) {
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
      const cleanGids = Array.from(new Set(rawGlobalIds.map((g) => String(g ?? '')).filter((g) => IFC_GLOBAL_ID_RE.test(g))));
      for (let i = 0; i < cleanGids.length; i += 200) {
        const slice = cleanGids.slice(i, i + 200);
        const inExpr = `in.(${slice.map(quoteIn).join(',')})`;
        const url =
          `${tableUrl}?select=${selectCols}` +
          `&project_code=eq.${encodeURIComponent(projectCode)}` +
          `&source_model_id=eq.${encodeURIComponent(sourceModelId)}` +
          `&ifc_global_id=${encodeURIComponent(inExpr)}`;
        const res = await fetch(url, { headers: targetHeaders });
        if (res.status === 404) return json({ error: 'Table missing' }, 404);
        if (!res.ok) return json({ error: 'Target GlobalId pull failed' }, 502);
        const part = await res.json();
        if (Array.isArray(part)) rows.push(...part);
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
        if (res.status === 404) return json({ error: 'Table missing' }, 404);
        if (!res.ok) return json({ error: 'Target GlobalId pull failed' }, 502);
        const part = await res.json();
        if (!Array.isArray(part) || part.length === 0) break;
        rows.push(...part);
        if (part.length < limit) break;
        offset += limit;
      }
    }
    return json({ rows });
  }

  if (operation === 'push_by_global_id') {
    const sourceModelId = String(payload.sourceModelId ?? '').trim();
    if (!sourceModelId) return json({ error: 'sourceModelId is required' }, 400);
    const validSource = await verifySourceModelInProject(sourceModelId);
    if (!validSource) return json({ error: 'Source model does not belong to this project' }, 403);

    const rawRows = Array.isArray(payload.rows) ? payload.rows : [];
    const seenGids = new Set<string>();
    const seenNormTags = new Set<string>();
    const normalized: Array<{
      project_code: string;
      source_model_id: string;
      ifc_global_id: string;
      unique_tag: string | null;
      sub_tipo: string;
      tension: string;
      esc_acc: string;
      updated_by: string;
      expectedUpdatedAt: string | null;
      insertOnly: boolean;
    }> = [];

    for (const r of rawRows as Array<Record<string, unknown>>) {
      const gid = String(r?.ifcGlobalId ?? '');
      if (!IFC_GLOBAL_ID_RE.test(gid)) {
        return json({ error: `Malformed IFC GlobalId: "${gid}"` }, 400);
      }
      if (seenGids.has(gid)) {
        return json({ error: `Duplicate IFC GlobalId in request: "${gid}"` }, 400);
      }
      seenGids.add(gid);

      const rawTag = r?.uniqueTag;
      const cleanTag = rawTag === null || rawTag === undefined ? null : (String(rawTag).trim() || null);
      if (cleanTag !== null) {
        const normTag = cleanTag.toUpperCase();
        if (seenNormTags.has(normTag)) {
          return json({ error: `Duplicate UNIQUE TAG in request: "${cleanTag}"` }, 400);
        }
        seenNormTags.add(normTag);
      }

      normalized.push({
        project_code: projectCode,
        source_model_id: sourceModelId,
        ifc_global_id: gid,
        unique_tag: cleanTag,
        sub_tipo: String(r?.subTipo ?? '').trim(),
        tension: String(r?.tension ?? '').trim(),
        esc_acc: String(r?.escAcc ?? '').trim(),
        updated_by: userData.user.email || userId,
        expectedUpdatedAt: r?.expectedUpdatedAt ? String(r.expectedUpdatedAt) : null,
        insertOnly: Boolean(r?.insertOnly),
      });
    }

    if (normalized.length === 0) {
      return json({ rows: [], upsertedCount: 0 });
    }

    const selectCols = 'id,source_model_id,ifc_global_id,unique_tag,sub_tipo,tension,esc_acc,updated_at';
    const savedRows: unknown[] = [];
    const versioned = normalized.filter((r) => r.expectedUpdatedAt);
    const insertOnlyRows = normalized.filter((r) => !r.expectedUpdatedAt && r.insertOnly);
    const unversioned = normalized.filter((r) => !r.expectedUpdatedAt && !r.insertOnly);

    // Atomic optimistic concurrency check for versioned updates
    for (const row of versioned) {
      const patchUrl =
        `${tableUrl}?select=${selectCols}` +
        `&project_code=eq.${encodeURIComponent(projectCode)}` +
        `&source_model_id=eq.${encodeURIComponent(sourceModelId)}` +
        `&ifc_global_id=eq.${encodeURIComponent(row.ifc_global_id)}` +
        `&updated_at=eq.${encodeURIComponent(row.expectedUpdatedAt!)}`;
      const res = await fetch(patchUrl, {
        method: 'PATCH',
        headers: {
          ...targetHeaders,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify({
          unique_tag: row.unique_tag,
          sub_tipo: row.sub_tipo,
          tension: row.tension,
          esc_acc: row.esc_acc,
          updated_by: row.updated_by,
        }),
      });
      if (res.status === 409) return json({ error: 'Duplicate UNIQUE TAG conflict in project registry' }, 409);
      if (!res.ok) return json({ error: 'Target conditional update failed' }, 502);
      const updated = await res.json();
      if (!Array.isArray(updated) || updated.length === 0) {
        return json({ error: `Stale edit conflict on ${row.ifc_global_id}. Pull latest before retrying.` }, 409);
      }
      savedRows.push(...updated);
    }

    // Insert-only creation for unseen rows (fails with 409 if concurrently created by another user)
    if (insertOnlyRows.length > 0) {
      const insertBody = insertOnlyRows.map(({ expectedUpdatedAt: _e, insertOnly: _i, ...dbRow }) => dbRow);
      const insertUrl = `${tableUrl}?select=${selectCols}`;
      const res = await fetch(insertUrl, {
        method: 'POST',
        headers: {
          ...targetHeaders,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify(insertBody),
      });
      if (res.status === 409) return json({ error: 'Concurrent insert or duplicate UNIQUE TAG conflict' }, 409);
      if (res.status === 404) return json({ error: 'Table missing' }, 404);
      if (!res.ok) return json({ error: 'Target insert failed' }, 502);
      const part = await res.json();
      if (Array.isArray(part)) savedRows.push(...part);
    }

    if (unversioned.length > 0) {
      const upsertBody = unversioned.map(({ expectedUpdatedAt: _ignored, insertOnly: _i, ...dbRow }) => dbRow);
      const upsertUrl = `${tableUrl}?select=${selectCols}&on_conflict=project_code,source_model_id,ifc_global_id`;
      const res = await fetch(upsertUrl, {
        method: 'POST',
        headers: {
          ...targetHeaders,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=representation',
        },
        body: JSON.stringify(upsertBody),
      });
      if (res.status === 409) return json({ error: 'Duplicate UNIQUE TAG conflict in project registry' }, 409);
      if (res.status === 404) return json({ error: 'Table missing' }, 404);
      if (!res.ok) return json({ error: 'Target GlobalId push failed' }, 502);
      const part = await res.json();
      if (Array.isArray(part)) savedRows.push(...part);
    }

    return json({ rows: savedRows, upsertedCount: savedRows.length });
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

  // operation === 'push'
  const rawRows = Array.isArray(payload.rows) ? payload.rows : [];
  const validRows = rawRows
    .map((r: Record<string, unknown>) => ({
      project_code: projectCode,
      unique_tag: String(r?.uniqueTag ?? '').trim(),
      sub_tipo: String(r?.subTipo ?? '').trim(),
      tension: String(r?.tension ?? '').trim(),
      esc_acc: String(r?.escAcc ?? '').trim(),
      updated_by: userData.user.email || userId,
    }))
    .filter((r) => r.unique_tag.length > 0);

  const rawDeleteTags = Array.isArray(payload.deleteTags) ? payload.deleteTags : [];
  const deleteTags = Array.from(
    new Set(rawDeleteTags.map((t) => String(t ?? '').trim()).filter(Boolean)),
  );

  if (validRows.length === 0 && deleteTags.length === 0) {
    return json({ upsertedCount: 0, deletedCount: 0 });
  }

  if (validRows.length > 0) {
    const res = await fetch(`${tableUrl}?on_conflict=project_code,unique_tag`, {
      method: 'POST',
      headers: {
        ...targetHeaders,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(validRows),
    });
    if (res.status === 404) return json({ error: 'Table missing' }, 404);
    if (!res.ok) return json({ error: 'Target push failed' }, 502);
  }

  let deletedCount = 0;
  for (let i = 0; i < deleteTags.length; i += 200) {
    const slice = deleteTags.slice(i, i + 200);
    const inExpr = `in.(${slice.map(quoteIn).join(',')})`;
    const delUrl = `${tableUrl}?project_code=eq.${encodeURIComponent(projectCode)}&unique_tag=${encodeURIComponent(inExpr)}`;
    const res = await fetch(delUrl, {
      method: 'DELETE',
      headers: { ...targetHeaders, Prefer: 'return=minimal' },
    });
    if (res.status === 404) return json({ error: 'Table missing' }, 404);
    if (!res.ok) return json({ error: 'Target delete failed' }, 502);
    deletedCount += slice.length;
  }

  return json({ upsertedCount: validRows.length, deletedCount });
});
