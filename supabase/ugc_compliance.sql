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

create policy "users can insert own reports"
  on public.content_reports for insert
  to authenticated
  with check (reporter_id = auth.uid());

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
-- Adds a private helper that checks whether either party has blocked the other,
-- then patches send_message and start_conversation to call it.
-- Both functions are replaced in full so they remain self-contained.

create or replace function private.either_blocked(p_a uuid, p_b uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.user_blocks
    where (blocker_id = p_a and blocked_id = p_b)
       or (blocker_id = p_b and blocked_id = p_a)
  );
$$;

-- Patch send_message: raise 'blocked' before inserting if either party blocked the other.
-- We identify the "other party" as the non-sender participant of the conversation.
create or replace function public.send_message(
  p_conversation_id uuid,
  p_body text,
  p_is_reminder boolean default false
)
returns public.messages language plpgsql security definer set search_path = '' as $$
declare
  v_uid  uuid := (select auth.uid());
  v_c    public.conversations;
  v_msg  public.messages;
  v_party  public.participant_kind;
  v_role   public.message_sender_role;
  v_name   text;
  v_body   text := btrim(coalesce(p_body, ''));
  v_biz    text := coalesce(private.setting('business')->>'name', 'Fairybread & Fractions');
  v_other  uuid;
begin
  select * into v_c from public.conversations where id = p_conversation_id;
  if not found then raise exception 'conversation_not_found'; end if;
  if char_length(v_body) not between 1 and 4000 then raise exception 'invalid_message'; end if;

  if private.is_admin() and v_c.kind in ('parent_staff', 'teacher_staff') then
    v_party := 'staff'; v_role := 'admin';
    v_name  := case when v_c.kind = 'parent_staff' then v_biz else 'Admin' end;
  elsif v_c.teacher_id is not null and v_c.teacher_id = private.my_teacher_id() then
    v_party := 'teacher'; v_role := 'teacher';
    select name into v_name from public.teachers where id = v_c.teacher_id;
  elsif v_c.family_id is not null and private.is_family_member(v_c.family_id) then
    v_party := 'family'; v_role := 'parent';
    select full_name into v_name from public.profiles where id = v_uid;
  else
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Block check: find the profile id of the other participant and test both directions.
  -- For parent_staff / teacher_staff the "other" is the admin (no single profile to check),
  -- so we skip the block check for those conversation kinds.
  if v_c.kind = 'parent_teacher' then
    if v_party = 'family' then
      -- sender is parent; other is the teacher's profile
      select profile_id into v_other from public.teachers where id = v_c.teacher_id;
    else
      -- sender is teacher; other is a family member profile
      select profile_id into v_other
        from public.family_members
        where family_id = v_c.family_id
        limit 1;
    end if;
    if v_other is not null and private.either_blocked(v_uid, v_other) then
      raise exception 'blocked';
    end if;
  end if;

  insert into public.messages (conversation_id, sender_id, sender_role, sender_name, body, is_reminder)
  values (p_conversation_id, v_uid, v_role, v_name, v_body, p_is_reminder)
  returning * into v_msg;

  -- Update conversation last_message_at
  update public.conversations
     set last_message_at = v_msg.created_at, updated_at = v_msg.created_at
   where id = p_conversation_id;

  -- Notify the other party
  perform private.notify_conversation_participants(
    p_conversation_id, v_uid, v_biz, v_body
  );

  return v_msg;
end $$;

-- Grant execute to authenticated (mirrors the original grant in the schema).
grant execute on function public.send_message(uuid, text, boolean) to authenticated;
grant execute on function private.either_blocked(uuid, uuid) to authenticated;

-- Patch start_conversation: prevent opening a new parent_teacher conversation
-- if either party has blocked the other. parent_staff and teacher_staff
-- conversations involve the business (no single profile to block), so they
-- are left unrestricted.
create or replace function public.start_conversation(
  p_kind      public.conversation_kind,
  p_family_id uuid default null,
  p_teacher_id uuid default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := (select auth.uid());
  v_admin   boolean := private.is_admin();
  v_other   uuid;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;

  if p_kind = 'parent_staff' then
    if p_family_id is null or not (v_admin or private.is_family_member(p_family_id)) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    return private.ensure_conversation(p_kind, p_family_id, null, v_uid);

  elsif p_kind = 'parent_teacher' then
    if p_family_id is null or p_teacher_id is null then raise exception 'invalid_input'; end if;
    if not ((private.is_family_member(p_family_id) or p_teacher_id = private.my_teacher_id())
            and private.teacher_teaches_family(p_teacher_id, p_family_id)) then
      raise exception 'forbidden' using errcode = '42501';
    end if;

    -- Block check: resolve the other party's profile id and test both directions.
    if private.is_family_member(p_family_id) then
      -- caller is a parent; other is the teacher's profile
      select profile_id into v_other from public.teachers where id = p_teacher_id;
    else
      -- caller is the teacher; other is a family member profile
      select profile_id into v_other
        from public.family_members
        where family_id = p_family_id
        limit 1;
    end if;
    if v_other is not null and private.either_blocked(v_uid, v_other) then
      raise exception 'blocked';
    end if;

    return private.ensure_conversation(p_kind, p_family_id, p_teacher_id, v_uid);

  else
    if p_teacher_id is null or not (v_admin or p_teacher_id = private.my_teacher_id()) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    return private.ensure_conversation(p_kind, null, p_teacher_id, v_uid);
  end if;
end $$;

grant execute on function public.start_conversation(public.conversation_kind, uuid, uuid) to authenticated;
