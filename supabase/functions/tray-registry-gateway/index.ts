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
  if (!connectionId || !['test', 'pull', 'push'].includes(operation)) {
    return json({ error: 'Valid connectionId and operation (test|pull|push) are required' }, 400);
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

  const needWrite = operation === 'push';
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
  const tableUrl = `${local ? centralUrl.replace(/\/+$/, '') : targetUrl}/rest/v1/tray_tag_registry`;

  // 3. Execute fixed-target operation without ever leaking target URL or key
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
