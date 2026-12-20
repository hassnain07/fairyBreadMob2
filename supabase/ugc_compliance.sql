-- Migration: UGC compliance tables (Google Play policy 1.7)
-- Re-runnable: every statement is idempotent.

-- ── content_reports ───────────────────────────────────────────────────────────

create table if not exists public.content_reports (
  id               uuid primary key default gen_random_uuid(),
  reporter_id      uuid not null references public.profiles(id) on delete cascade,
  reported_user_id uuid references public.profiles(id) on delete set null,
  message_id       uuid,
  conversation_id  uuid,
  reason           text not null,
  note             text,
  status           text not null default 'open',  -- open | reviewed | actioned
  created_at       timestamptz not null default now()
);

alter table public.content_reports enable row level security;

drop policy if exists "users can insert own reports"  on public.content_reports;
drop policy if exists "admins can manage reports"     on public.content_reports;

-- Insert is intentionally NOT granted here: reports are created only through
-- the report_content() security-definer RPC (ugc_reports_v2.sql).
-- Dropping the policy above ensures re-running this file does not reopen
-- the direct-insert hole.

create policy "admins can manage reports"
  on public.content_reports for all
  to authenticated
  using (
    exists (
      select 1 from public.profiles
      where id = auth.uid() and role = 'admin'
    )
  );

-- ── user_blocks ───────────────────────────────────────────────────────────────

create table if not exists public.user_blocks (
  blocker_id uuid not null references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id)
);

alter table public.user_blocks enable row level security;

drop policy if exists "users can manage own blocks" on public.user_blocks;

create policy "users can manage own blocks"
  on public.user_blocks for all
  to authenticated
  using  (blocker_id = auth.uid())
  with check (blocker_id = auth.uid());

-- ── Server-side block enforcement ─────────────────────────────────────────────
-- private.either_blocked: returns true if either party has blocked the other.
-- Used by send_message and start_conversation (both security definer), so no
-- grant to authenticated is needed or correct.

create or replace function private.either_blocked(p_a uuid, p_b uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.user_blocks
    where (blocker_id = p_a and blocked_id = p_b)
       or (blocker_id = p_b and blocked_id = p_a)
  );
$$;

-- Patch send_message: original function from 0001_consolidated_schema.sql with
-- the block check inserted after the role if/elsif/else chain.
-- Only parent_teacher conversations are blockable; parent_staff and
-- teacher_staff involve the business account (no single profile to block).
-- For teacher senders we check ALL family members, not just limit 1, so a
-- block by any member of the family is honoured.
create or replace function public.send_message(p_conversation_id uuid, p_body text, p_is_reminder boolean default false)
returns public.messages language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid()); v_c public.conversations; v_msg public.messages;
  v_party public.participant_kind; v_role public.message_sender_role; v_name text;
  v_body text := btrim(coalesce(p_body, ''));
  v_biz text := coalesce(private.setting('business')->>'name', 'Fairybread & Fractions');
  v_other uuid;
begin
  select * into v_c from public.conversations where id = p_conversation_id;
  if not found then raise exception 'conversation_not_found'; end if;
  if char_length(v_body) not between 1 and 4000 then raise exception 'invalid_message'; end if;

  if private.is_admin() and v_c.kind in ('parent_staff', 'teacher_staff') then
    v_party := 'staff'; v_role := 'admin'; v_name := case when v_c.kind = 'parent_staff' then v_biz else 'Admin' end;
  elsif v_c.teacher_id is not null and v_c.teacher_id = private.my_teacher_id() then
    v_party := 'teacher'; v_role := 'teacher'; select name into v_name from public.teachers where id = v_c.teacher_id;
  elsif v_c.family_id is not null and private.is_family_member(v_c.family_id) then
    v_party := 'family'; v_role := 'parent'; select full_name into v_name from public.profiles where id = v_uid;
  else
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- UGC block enforcement (parent_teacher only; staff conversations are not blockable)
  if v_c.kind = 'parent_teacher' then
    if v_party = 'family' then
      select profile_id into v_other from public.teachers where id = v_c.teacher_id;
      if v_other is not null and private.either_blocked(v_uid, v_other) then
        raise exception 'blocked';
      end if;
    elsif v_party = 'teacher' then
      if exists (select 1 from public.family_members fm
                  where fm.family_id = v_c.family_id
                    and private.either_blocked(v_uid, fm.profile_id)) then
        raise exception 'blocked';
      end if;
    end if;
  end if;

  insert into public.messages (conversation_id, sender_id, sender_role, sender_name, body, is_reminder)
  values (p_conversation_id, v_uid, v_role, coalesce(nullif(v_name, ''), 'Member'), v_body, coalesce(p_is_reminder, false))
  returning * into v_msg;

  update public.conversations set last_message_at = v_msg.created_at, last_message_preview = left(v_body, 140) where id = p_conversation_id;
  insert into public.conversation_reads (conversation_id, party, last_read_at) values (p_conversation_id, v_party, now())
  on conflict (conversation_id, party) do update set last_read_at = excluded.last_read_at;

  if v_party = 'family' then
    if v_c.kind = 'parent_staff' then
      perform private.notify_admins('message_received', 'New message from ' || v_msg.sender_name, left(v_body, 100), '/admin/messages', jsonb_build_object('conversation_id', v_c.id));
    else
      perform private.notify_teacher(v_c.teacher_id, 'message_received', 'New message from ' || v_msg.sender_name, left(v_body, 100), '/teacher/messages', jsonb_build_object('conversation_id', v_c.id));
    end if;
  elsif v_party = 'teacher' then
    if v_c.kind = 'parent_teacher' then
      perform private.notify_family(v_c.family_id, 'message_received', 'New message from ' || v_msg.sender_name, left(v_body, 100), '/parent/messages', jsonb_build_object('conversation_id', v_c.id));
    else
      perform private.notify_admins('message_received', 'New message from ' || v_msg.sender_name, left(v_body, 100), '/admin/messages', jsonb_build_object('conversation_id', v_c.id));
    end if;
  else
    if v_c.kind = 'parent_staff' then
      perform private.notify_family(v_c.family_id, 'message_received', 'New message from ' || v_biz, left(v_body, 100), '/parent/messages', jsonb_build_object('conversation_id', v_c.id));
    else
      perform private.notify_teacher(v_c.teacher_id, 'message_received', 'New message from Admin', left(v_body, 100), '/teacher/messages', jsonb_build_object('conversation_id', v_c.id));
    end if;
  end if;
  return v_msg;
end $$;

grant execute on function public.send_message(uuid, text, boolean) to authenticated;

-- Patch start_conversation: original function from 0001_consolidated_schema.sql
-- with the block check inserted for parent_teacher conversations.
-- For teacher callers we check ALL family members (not limit 1).
create or replace function public.start_conversation(p_kind public.conversation_kind, p_family_id uuid default null, p_teacher_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_admin boolean := private.is_admin();
  v_other uuid;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_kind = 'parent_staff' then
    if p_family_id is null or not (v_admin or private.is_family_member(p_family_id)) then raise exception 'forbidden' using errcode = '42501'; end if;
    return private.ensure_conversation(p_kind, p_family_id, null, v_uid);
  elsif p_kind = 'parent_teacher' then
    if p_family_id is null or p_teacher_id is null then raise exception 'invalid_input'; end if;
    if not ((private.is_family_member(p_family_id) or p_teacher_id = private.my_teacher_id())
            and private.teacher_teaches_family(p_teacher_id, p_family_id)) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    -- Block check: parent caller checks the teacher's profile; teacher caller
    -- checks all family members so any member's block is honoured.
    if private.is_family_member(p_family_id) then
      select profile_id into v_other from public.teachers where id = p_teacher_id;
      if v_other is not null and private.either_blocked(v_uid, v_other) then raise exception 'blocked'; end if;
    else
      if exists (select 1 from public.family_members fm
                  where fm.family_id = p_family_id
                    and private.either_blocked(v_uid, fm.profile_id)) then
        raise exception 'blocked';
      end if;
    end if;
    return private.ensure_conversation(p_kind, p_family_id, p_teacher_id, v_uid);
  else
    if p_teacher_id is null or not (v_admin or p_teacher_id = private.my_teacher_id()) then raise exception 'forbidden' using errcode = '42501'; end if;
    return private.ensure_conversation(p_kind, null, p_teacher_id, v_uid);
  end if;
end $$;

grant execute on function public.start_conversation(public.conversation_kind, uuid, uuid) to authenticated;
