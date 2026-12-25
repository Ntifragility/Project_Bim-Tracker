-- Run after the central and target schemas. Substitute the exact central project URL.
begin;
do $$
begin
  if not exists (select 1 from public.connections where rtrim(target_url, '/') = '__CENTRAL_URL__') then
    raise exception 'No local connection matches the central URL';
  end if;
end $$;

-- Only local memberships can authorize local data, even if remote codes overlap.
create or replace view public.tray_local_access with (security_barrier = true) as
select c.id, c.project_code, m.can_read, m.can_write
from public.connections c join public.memberships m on m.connection_id=c.id
where m.user_id=(select auth.uid()) and rtrim(c.target_url, '/')='__CENTRAL_URL__';
revoke all on public.tray_local_access from public, anon, authenticated;
grant select on public.tray_local_access to authenticated;
alter table public.tray_tag_registry enable row level security;
revoke all on public.tray_tag_registry from public, anon, authenticated;
grant select, insert, update, delete on public.tray_tag_registry to authenticated;

drop policy if exists "Deny direct client access to tray_tag_registry" on public.tray_tag_registry;
drop policy if exists tray_member_read on public.tray_tag_registry;
drop policy if exists tray_member_write on public.tray_tag_registry;
drop policy if exists tray_member_update on public.tray_tag_registry;
drop policy if exists tray_member_delete on public.tray_tag_registry;
-- Fail closed on unknown permissive policies.
do $$
begin
  if exists(select 1 from pg_policies where schemaname='public' and tablename='tray_tag_registry'
            and permissive='PERMISSIVE' and roles && array['authenticated','public']::name[]) then
    raise exception 'Review existing registry policies before migration';
  end if;
end $$;
create policy tray_member_read on public.tray_tag_registry for select to authenticated
  using (project_code in (select project_code from public.tray_local_access where can_read));
create policy tray_member_write on public.tray_tag_registry for insert to authenticated
  with check (btrim(unique_tag) <> '' and project_code in (select project_code from public.tray_local_access where can_read and can_write));
create policy tray_member_update on public.tray_tag_registry for update to authenticated
  using (project_code in (select project_code from public.tray_local_access where can_read and can_write))
  with check (btrim(unique_tag) <> '' and project_code in (select project_code from public.tray_local_access where can_read and can_write));
create policy tray_member_delete on public.tray_tag_registry for delete to authenticated
  using (project_code in (select project_code from public.tray_local_access where can_read and can_write));
commit;
