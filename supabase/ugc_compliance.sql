-- Migration: UGC compliance tables (Google Play policy 1.7)
-- content_reports: users can report messages/conversations
-- user_blocks: users can block other users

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

-- Authenticated users may insert their own reports
create policy "users can insert own reports"
  on public.content_reports for insert
  to authenticated
  with check (reporter_id = auth.uid());

-- Admins can select and update all reports
create policy "admins can manage reports"
  on public.content_reports for all
  to authenticated
  using (
    exists (
      select 1 from public.profiles
      where id = auth.uid() and role = 'admin'
    )
  );

-- ── User blocks ───────────────────────────────────────────────────────────────

create table if not exists public.user_blocks (
  blocker_id uuid not null references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id)
);

alter table public.user_blocks enable row level security;

-- Users can manage their own blocks
create policy "users can manage own blocks"
  on public.user_blocks for all
  to authenticated
  using (blocker_id = auth.uid())
  with check (blocker_id = auth.uid());
