-- ============================================================
-- ugc_reports_v2.sql  (idempotent)
-- Run order: ugc_compliance.sql → ugc_reports_v1b_enum.sql → this file.
-- See supabase/README_UGC.md for full instructions.
-- ============================================================

alter table public.content_reports
  add column if not exists message_body      text,
  add column if not exists reporter_name     text,
  add column if not exists reported_name     text,
  add column if not exists conversation_kind text;

-- Ensure the direct-insert policy is gone regardless of run order.
drop policy if exists "users can insert own reports" on public.content_reports;

-- ── report_content RPC ───────────────────────────────────────

create or replace function public.report_content(
  p_message_id uuid,
  p_reason     text,
  p_note       text default null
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_m     public.messages;
  v_c     public.conversations;
  v_rname text;
  v_ok    boolean;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'invalid_input';
  end if;

  select * into v_m from public.messages where id = p_message_id;
  if not found then raise exception 'not_found'; end if;

  select * into v_c from public.conversations where id = v_m.conversation_id;

  -- Participant check with explicit coalesce on every term.
  -- NOT (false OR NULL) = NOT NULL = NULL, which would skip the exception.
  -- coalesce forces each arm to false when the function returns NULL.
  v_ok :=
      coalesce(private.is_admin() and v_c.kind in ('parent_staff', 'teacher_staff'), false)
   or coalesce(v_c.teacher_id is not null and v_c.teacher_id = private.my_teacher_id(), false)
   or coalesce(v_c.family_id  is not null and private.is_family_member(v_c.family_id), false);
  if not v_ok then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Rate-limit: max 20 reports per hour per user
  if (
    select count(*)
      from public.content_reports
     where reporter_id = v_uid
       and created_at > now() - interval '1 hour'
  ) >= 20 then
    raise exception 'rate_limited';
  end if;

  select full_name into v_rname from public.profiles where id = v_uid;

  insert into public.content_reports
    (reporter_id, reported_user_id, message_id, conversation_id,
     reason, note,
     message_body, reporter_name, reported_name, conversation_kind)
  values
    (v_uid, v_m.sender_id, v_m.id, v_m.conversation_id,
     left(btrim(p_reason), 200), left(p_note, 1000),
     v_m.body, v_rname, v_m.sender_name, v_c.kind::text);

  perform private.notify_admins(
    'content_report',
    'Message reported',
    left(p_reason, 100),
    '/admin/content-reports',
    jsonb_build_object('conversation_id', v_m.conversation_id)
  );
end $$;

revoke all on function public.report_content(uuid, text, text) from public, anon;
grant  execute on function public.report_content(uuid, text, text) to authenticated;

-- ── get_blocked_users RPC ────────────────────────────────────

create or replace function public.get_blocked_users()
returns table (blocked_id uuid, display_name text, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select
    b.blocked_id,
    coalesce(nullif(t.name, ''), nullif(p.full_name, ''), 'User'),
    b.created_at
  from public.user_blocks b
  join public.profiles p on p.id = b.blocked_id
  left join public.teachers t on t.profile_id = b.blocked_id
 where b.blocker_id = (select auth.uid())
 order by b.created_at desc
$$;

revoke all on function public.get_blocked_users() from public, anon;
grant  execute on function public.get_blocked_users() to authenticated;

-- ── Retention: delete reports older than 12 months (weekly, Sunday 18:00 UTC)
-- Requires pg_cron. Schedule is idempotent: cron.schedule replaces any job
-- with the same name.

select cron.schedule(
  'fb-purge-content-reports',
  '0 18 * * 0',
  $$delete from public.content_reports where created_at < now() - interval '12 months'$$
);
