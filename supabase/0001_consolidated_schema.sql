-- ============================================================================
-- 0001_consolidated_schema.sql
--
-- Single migration that reproduces the FINAL state of the former migrations
-- 0001 … 0026 (incl. 0012a/0012b) on a FRESH database. Do NOT apply it on top of
-- a database that already ran the old migrations — it is meant to replace them.
--
-- What was folded in (final version wins):
--   * 0012a  shop enum values            -> added directly to notification_type (no
--                                           more "run unwrapped" requirement)
--   * 0004 + 0012b notif_category        -> single final version (incl. shop types)
--   * 0006 + 0016 + 0023 + 0026          -> deactivate_class, admin_record_payment,
--                                           apply_paid_payment: final versions only
--                                           (0006 also contained every function twice)
--   * 0007 + 0017  get_conversations     -> admin sees only staff conversations
--   * 0011 + 0015 + 0019 generate_class_sessions -> term-scoped version
--   * 0018 school_terms / classes.school_term_id, 0022, 0014, 0013
--   * 0018/0019/0025/0026 generate_sessions_for_class -> final (plain generation)
--   * 0020 / 0021 / 0024 grant + storage-policy fixes -> merged into the grants
--                                           section and the storage policies
--
-- Intentional differences from running the 26 files (all hardening, see notes):
--   1. public.school_terms now has RLS (read: everyone, write: admin only).
--      Previously RLS was never enabled on it while INSERT/UPDATE were granted
--      to every signed-in user.
--   2. All table/view/function privileges are (re)applied ONCE at the end, so no
--      object created after the old 0009 can keep an accidental default grant
--      (e.g. v_counter_drift, school_terms, later private.* functions).
--   3. `create extension pgcrypto` is stated explicitly (admin_invite_staff needs it).
--
-- REVISION 1 (business rules) — changes made AFTER the consolidation, see the notes
-- in the chat. Summary: terms are tied to admin-created 10-week school terms, a
-- purchased term unlocks every class of that school term for all children (no more
-- credits), and one paid individual class unlocks that session for all children.
--
-- REVISION 2: classes are created/changed by admins only; no waitlist; seats reserved for an
-- unverified single-class payment are never auto-released (only an admin rejection frees them);
-- buying a term opens a parent<->teacher chat with every teacher of that term's classes.
--
-- Not created here (must be done once per project, same as before):
--   * Vault secrets 'push_function_url' and 'push_function_secret'
--     (see the commented block at the bottom).
--   * Edge Function secrets: FIREBASE_SERVICE_ACCOUNT, PUSH_WEBHOOK_SECRET,
--     APP_URL, IP_HASH_SALT (+ optional TURNSTILE_SECRET, RESEND_API_KEY, MAIL_FROM).
-- ============================================================================

-- ============================================================================
-- 1. Extensions, schema, enums
-- ============================================================================

-- Extensions. pg_cron / pg_net / supabase_vault can also be enabled in Dashboard → Database → Extensions.
create extension if not exists btree_gist  with schema extensions;  -- term-overlap exclusion constraint
create extension if not exists pg_net      with schema extensions;  -- async HTTP to the push Edge Function
create extension if not exists pg_cron;                              -- scheduled jobs
create extension if not exists pgcrypto   with schema extensions;  -- gen_random_bytes / crypt (admin_invite_staff)
-- Supabase Vault is enabled by default on hosted projects (vault.create_secret(...)).

-- Internal schema: helper functions that must NOT be callable through the REST API.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;

-- Deny-by-default for anything created later in this schema.
alter default privileges in schema public revoke execute on functions from public, anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema private revoke execute on functions from public;

-- ── Enums ─────────────────────────────────────────────────────────────────────
create type public.user_role           as enum ('parent', 'teacher', 'admin');
create type public.payment_type        as enum ('term', 'individual_class', 'assessment');
create type public.payment_status      as enum ('pending', 'paid', 'rejected', 'failed');
create type public.term_status         as enum ('pending_payment', 'scheduled', 'active', 'expired'); -- informational only
create type public.booking_source      as enum ('term_credit', 'individual_purchase');
create type public.booking_status      as enum ('confirmed', 'pending_payment', 'cancelled');
create type public.session_status      as enum ('scheduled', 'cancelled', 'completed');
create type public.attendance_status   as enum ('present', 'absent', 'no_show', 'late');
create type public.assessment_status   as enum ('awaiting_payment', 'scheduled', 'completed', 'cancelled');
create type public.report_status       as enum ('draft', 'published');
create type public.message_sender_role as enum ('parent', 'admin', 'teacher', 'system');
create type public.conversation_kind   as enum ('parent_staff', 'parent_teacher', 'teacher_staff');
create type public.participant_kind    as enum ('family', 'teacher', 'staff');
create type public.push_status         as enum ('pending', 'sent', 'failed', 'skipped');
create type public.device_platform     as enum ('web', 'ios', 'android');
create type public.notification_type   as enum (
  'booking_confirmed', 'booking_cancelled', 'session_cancelled',
  'payment_received',  'payment_approved',  'payment_rejected',
  'assessment_confirmed', 'term_expiring', 'session_reminder',
  'report_ready', 'message_received', 'announcement', 'enrolment_completed',
  'shop_order_received', 'shop_payment_approved', 'shop_payment_rejected', 'shop_order_update'
);

create type public.shop_order_status   as enum ('Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled');
create type public.shop_payment_method as enum ('cod', 'advance');
create type public.shop_payment_status as enum ('unpaid', 'pending_verification', 'paid', 'refunded');
create type public.shop_order_source   as enum ('portal', 'guest');

-- Generic updated_at trigger
create or replace function private.set_updated_at() returns trigger
language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- ============================================================================
-- 2. Tables
-- ============================================================================

-- ── Identity ──────────────────────────────────────────────────────────────────
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  role        public.user_role not null default 'parent',
  full_name   text not null default '',
  email       text,
  phone       text,
  avatar_url  text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create sequence public.family_ref_seq start 1001;

create table public.families (
  id                      uuid primary key default gen_random_uuid(),
  reference_code          text not null unique default ('FB' || nextval('public.family_ref_seq')),
  parent_name             text not null,
  email                   text,
  phone                   text,
  secondary_phone         text,
  address                 text,
  relationship            text,
  emergency_name          text,
  emergency_relationship  text,
  emergency_phone         text,
  referral_source         text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index families_email_idx on public.families (lower(email));

create table public.family_members (
  family_id    uuid not null references public.families(id) on delete cascade,
  profile_id   uuid not null references public.profiles(id) on delete cascade,
  relationship text,
  is_primary   boolean not null default false,
  created_at   timestamptz not null default now(),
  primary key (family_id, profile_id),
  unique (profile_id)
);

create table public.teachers (
  id          uuid primary key default gen_random_uuid(),
  profile_id  uuid unique references public.profiles(id) on delete set null,
  name        text not null,
  initials    text generated always as (
                upper(left(split_part(name, ' ', 1), 1) || left(split_part(name, ' ', 2), 1))
              ) stored,
  subjects    text[] not null default '{}',
  color       text not null default 'pink',
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table public.programs (
  id           uuid primary key default gen_random_uuid(),
  name         text not null unique,
  description  text,
  color        text not null default 'pink',
  sort_order   int  not null default 0,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);

create table public.children (
  id                    uuid primary key default gen_random_uuid(),
  family_id             uuid not null references public.families(id) on delete cascade,
  given_name            text not null check (length(btrim(given_name)) > 0),
  family_name           text not null default '',
  preferred_name        text,
  name                  text generated always as (btrim(given_name || ' ' || family_name)) stored,
  initials              text generated always as (upper(left(given_name, 1) || left(family_name, 1))) stored,
  year_level            text,
  school                text,
  date_of_birth         date,
  concern               text,
  subjects              text[] not null default '{}',
  preferred_days        text[] not null default '{}',
  goals                 text,
  notes                 text,
  preferred_teacher_id  uuid references public.teachers(id) on delete set null,
  sessions_per_week     text,
  enrolled_at           timestamptz,
  archived_at           timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (id, family_id)
);
create index children_family_idx on public.children (family_id);

create table public.enrolments (
  id                   uuid primary key default gen_random_uuid(),
  child_id             uuid not null references public.children(id) on delete cascade,
  family_id            uuid not null references public.families(id) on delete cascade,
  parent_snapshot      jsonb not null,
  referral_source      text,
  agreed_terms         boolean not null,
  agreed_privacy       boolean not null,
  agreed_trampoline    boolean not null,
  terms_doc_version    int,
  privacy_doc_version  int,
  trampoline_doc_version int,
  signature_name       text not null check (length(btrim(signature_name)) > 2),
  signed_at            timestamptz not null default now(),
  signed_ip            text,
  check (agreed_terms and agreed_privacy and agreed_trampoline)
);
create index enrolments_child_idx on public.enrolments (child_id);

-- ── Settings / content ────────────────────────────────────────────────────────
create table public.app_settings (
  key         text primary key,
  value       jsonb not null,
  description text,
  is_public   boolean not null default false,
  updated_by  uuid references public.profiles(id),
  updated_at  timestamptz not null default now()
);

create table public.documents (
  key               text primary key,
  storage_path      text not null,
  version           int  not null default 1,
  original_filename text,
  updated_by        uuid references public.profiles(id),
  updated_at        timestamptz not null default now()
);

create table public.closures (
  closure_date date primary key,
  reason       text
);

-- ── School terms (academic calendar, separate from family terms) ─────────────
create table public.school_terms (
  id          uuid primary key default gen_random_uuid(),
  label       text not null unique,          -- e.g. "Term 1 2025"
  start_date  date not null,
  end_date    date not null,                 -- exclusive (10 weeks = +70 days)
  is_active   boolean not null default true, -- current/upcoming term
  created_by  uuid references public.profiles(id),
  created_at  timestamptz not null default now(),
  check (end_date > start_date),
  check (end_date - start_date = 70),        -- a term is exactly 10 weeks
  exclude using gist (daterange(start_date, end_date, '[)') with &&)   -- terms never overlap
);

-- ── Classes ───────────────────────────────────────────────────────────────────
create table public.classes (
  id               uuid primary key default gen_random_uuid(),
  program_id       uuid not null references public.programs(id),
  teacher_id       uuid not null references public.teachers(id),
  day_of_week      smallint not null check (day_of_week between 1 and 7),
  start_time       time not null,
  duration_minutes int  not null default 60 check (duration_minutes > 0),
  capacity         int  not null check (capacity > 0),
  is_active        boolean not null default true,
  created_by       uuid references public.profiles(id),
  school_term_id   uuid not null references public.school_terms(id) on delete restrict,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index classes_teacher_idx     on public.classes (teacher_id);
create index classes_school_term_idx on public.classes (school_term_id);

create table public.class_rates (
  class_id    uuid primary key references public.classes(id) on delete cascade,
  price_cents int not null check (price_cents >= 0),
  updated_at  timestamptz not null default now()
);

create table public.class_sessions (
  id            uuid primary key default gen_random_uuid(),
  class_id      uuid not null references public.classes(id) on delete cascade,
  session_date  date not null,
  starts_at     timestamptz not null,
  ends_at       timestamptz not null,
  capacity      int not null check (capacity > 0),
  booked_count  int not null default 0 check (booked_count >= 0),
  status        public.session_status not null default 'scheduled',
  cancel_reason text,
  created_at    timestamptz not null default now(),
  unique (class_id, session_date),
  check (ends_at > starts_at)
);
create index class_sessions_date_idx   on public.class_sessions (session_date) where status = 'scheduled';
create index class_sessions_starts_idx on public.class_sessions (starts_at);

-- ── Payments ──────────────────────────────────────────────────────────────────
create table public.payments (
  id                  uuid primary key,
  family_id           uuid not null references public.families(id) on delete restrict,
  type                public.payment_type not null,
  status              public.payment_status not null default 'pending',
  amount_cents        int not null check (amount_cents >= 0),
  gst_cents           int not null check (gst_cents >= 0),
  total_cents         int generated always as (amount_cents + gst_cents) stored,
  currency            char(3) not null default 'AUD',
  reference           text not null,
  term_label          text,
  school_term_id      uuid references public.school_terms(id) on delete restrict,
  child_id            uuid references public.children(id) on delete set null,
  class_session_id    uuid references public.class_sessions(id) on delete set null,
  details             jsonb not null default '{}'::jsonb,
  proof_path          text,
  proof_filename      text,
  proof_uploaded_at   timestamptz,
  submitted_by        uuid references public.profiles(id),
  recorded_by_admin   boolean not null default false,
  reviewed_by         uuid references public.profiles(id),
  reviewed_at         timestamptz,
  review_note         text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (status <> 'pending' or proof_path is not null),
  check (type <> 'term' or school_term_id is not null)
);
create index payments_family_idx on public.payments (family_id, created_at desc);
create index payments_pending_idx on public.payments (created_at) where status = 'pending';
-- one open payment per term / per class at a time
create unique index payments_pending_term_uq  on public.payments (family_id, school_term_id)   where type = 'term' and status = 'pending';
create unique index payments_pending_class_uq on public.payments (family_id, class_session_id) where type = 'individual_class' and status = 'pending';

-- ── Family terms (a family's purchase of one school term) ────────────────────
create table public.terms (
  id              uuid primary key default gen_random_uuid(),
  family_id       uuid not null references public.families(id) on delete restrict,
  school_term_id  uuid not null references public.school_terms(id) on delete restrict,
  status          public.term_status not null default 'active',
  term_label      text,
  start_date      date not null,
  end_date        date not null,
  payment_id      uuid unique references public.payments(id),
  created_at      timestamptz not null default now(),
  check (end_date > start_date),
  unique (family_id, school_term_id),
  exclude using gist (family_id with =, daterange(start_date, end_date, '[)') with &&)
);
create index terms_family_idx on public.terms (family_id, end_date desc);

create table public.term_reminders_sent (
  term_id uuid primary key references public.terms(id) on delete cascade,
  sent_at timestamptz not null default now()
);

-- ── Bookings ──────────────────────────────────────────────────────────────────
create table public.class_bookings (
  id                uuid primary key default gen_random_uuid(),
  family_id         uuid not null,
  child_id          uuid not null,
  class_session_id  uuid not null references public.class_sessions(id) on delete restrict,
  source            public.booking_source not null,
  status            public.booking_status not null,
  term_id           uuid references public.terms(id),
  payment_id        uuid references public.payments(id),
  cancelled_at      timestamptz,
  cancelled_by      uuid references public.profiles(id),
  created_by        uuid references public.profiles(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  foreign key (child_id, family_id) references public.children (id, family_id) on delete cascade
);
create unique index class_bookings_live_uq on public.class_bookings (child_id, class_session_id)
  where status in ('confirmed', 'pending_payment');
create index class_bookings_family_idx  on public.class_bookings (family_id);
create index class_bookings_session_idx on public.class_bookings (class_session_id);

-- One paid single class = the whole family may book ANY of its children into that session.
create table public.individual_class_purchases (
  id                uuid primary key default gen_random_uuid(),
  family_id         uuid not null references public.families(id),
  class_session_id  uuid not null references public.class_sessions(id) on delete restrict,
  payment_id        uuid not null unique references public.payments(id),
  created_at        timestamptz not null default now(),
  unique (family_id, class_session_id)
);

-- ── Assessments, reports, attendance ─────────────────────────────────────────
create table public.assessments (
  id              uuid primary key default gen_random_uuid(),
  family_id       uuid not null,
  child_id        uuid not null,
  teacher_id      uuid references public.teachers(id),
  class_id        uuid references public.classes(id),
  scheduled_date  date,
  scheduled_time  time,
  status          public.assessment_status not null default 'scheduled',
  payment_id      uuid unique references public.payments(id),
  notes           text,
  created_by      uuid references public.profiles(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  foreign key (child_id, family_id) references public.children (id, family_id) on delete cascade
);
create index assessments_family_idx  on public.assessments (family_id);
create index assessments_teacher_idx on public.assessments (teacher_id, scheduled_date);

create table public.student_reports (
  id            uuid primary key default gen_random_uuid(),
  child_id      uuid not null references public.children(id) on delete cascade,
  teacher_id    uuid not null references public.teachers(id),
  term_label    text not null,
  overall       smallint not null check (overall between 1 and 5),
  subjects      jsonb not null default '[]'::jsonb check (jsonb_typeof(subjects) = 'array'),
  strengths     text not null,
  areas         text not null default '',
  note          text not null,
  status        public.report_status not null default 'published',
  published_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (child_id, teacher_id, term_label)
);
create index student_reports_child_idx on public.student_reports (child_id);

create table public.attendance (
  id                uuid primary key default gen_random_uuid(),
  class_session_id  uuid not null references public.class_sessions(id) on delete cascade,
  child_id          uuid not null references public.children(id) on delete cascade,
  booking_id        uuid references public.class_bookings(id) on delete set null,
  status            public.attendance_status not null,
  marked_by         uuid references public.profiles(id),
  marked_at         timestamptz not null default now(),
  unique (class_session_id, child_id)
);
create index attendance_child_idx on public.attendance (child_id);

-- ── Messaging ─────────────────────────────────────────────────────────────────
create table public.conversations (
  id                    uuid primary key default gen_random_uuid(),
  kind                  public.conversation_kind not null,
  family_id             uuid references public.families(id) on delete cascade,
  teacher_id            uuid references public.teachers(id) on delete cascade,
  last_message_at       timestamptz,
  last_message_preview  text,
  created_by            uuid references public.profiles(id),
  created_at            timestamptz not null default now(),
  check (
    (kind = 'parent_staff'   and family_id is not null and teacher_id is null) or
    (kind = 'parent_teacher' and family_id is not null and teacher_id is not null) or
    (kind = 'teacher_staff'  and family_id is null     and teacher_id is not null)
  )
);
create unique index conv_parent_staff_uq   on public.conversations (family_id)             where kind = 'parent_staff';
create unique index conv_parent_teacher_uq on public.conversations (family_id, teacher_id) where kind = 'parent_teacher';
create unique index conv_teacher_staff_uq  on public.conversations (teacher_id)            where kind = 'teacher_staff';

create table public.conversation_reads (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  party           public.participant_kind not null,
  last_read_at    timestamptz not null default now(),
  primary key (conversation_id, party)
);

create table public.messages (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null references public.conversations(id) on delete cascade,
  sender_id        uuid references public.profiles(id) on delete set null,
  sender_role      public.message_sender_role not null,
  sender_name      text not null,
  body             text not null check (char_length(body) between 1 and 4000),
  is_reminder      boolean not null default false,
  created_at       timestamptz not null default now()
);
create index messages_conv_idx on public.messages (conversation_id, created_at desc);

-- ── Notifications & push ──────────────────────────────────────────────────────
create table public.notifications (
  id               uuid primary key default gen_random_uuid(),
  recipient_id     uuid not null references public.profiles(id) on delete cascade,
  family_id        uuid references public.families(id) on delete set null,
  type             public.notification_type not null,
  title            text not null,
  body             text not null,
  action_url       text,
  data             jsonb not null default '{}'::jsonb,
  dedupe_key       text,
  read_at          timestamptz,
  push_status      public.push_status not null default 'pending',
  push_attempts    smallint not null default 0,
  push_claimed_at  timestamptz,
  push_sent_at     timestamptz,
  push_error       text,
  created_at       timestamptz not null default now()
);
create index notifications_recipient_idx on public.notifications (recipient_id, created_at desc);
create index notifications_unread_idx    on public.notifications (recipient_id) where read_at is null;
create index notifications_push_idx      on public.notifications (created_at) where push_status = 'pending';
create unique index notifications_dedupe_uq on public.notifications (recipient_id, dedupe_key) where dedupe_key is not null;

create table public.user_devices (
  id            uuid primary key default gen_random_uuid(),
  profile_id    uuid not null references public.profiles(id) on delete cascade,
  fcm_token     text not null unique check (char_length(fcm_token) between 20 and 4096),
  platform      public.device_platform not null,
  app_version   text,
  locale        text,
  last_seen_at  timestamptz not null default now(),
  disabled_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index user_devices_profile_idx on public.user_devices (profile_id) where disabled_at is null;

create table public.notification_preferences (
  profile_id      uuid not null references public.profiles(id) on delete cascade,
  category        text not null check (category in
                    ('new_bookings','cancellations','payments','reports','reminders','messages','announcements','orders')),
  push_enabled    boolean not null default true,
  in_app_enabled  boolean not null default true,
  updated_at      timestamptz not null default now(),
  primary key (profile_id, category)
);

-- ── Audit ─────────────────────────────────────────────────────────────────────
create table public.audit_log (
  id         bigint generated always as identity primary key,
  actor_id   uuid,
  action     text not null,
  entity     text not null,
  entity_id  text,
  details    jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_entity_idx on public.audit_log (entity, entity_id);

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array['profiles','families','teachers','children','classes','payments','class_bookings','assessments','student_reports']
  loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function private.set_updated_at()', t);
  end loop;
end $$;

-- ── Shop ──────────────────────────────────────────────────────────────────────
create table public.shop_categories (
  name        text primary key,
  sort_order  int not null default 0
);
insert into public.shop_categories (name, sort_order) values
  ('Workbooks', 1), ('Flash Cards', 2), ('Activity Kits', 3);

create table public.shop_products (
  id                   uuid primary key default gen_random_uuid(),
  category             text not null references public.shop_categories(name) on update cascade,
  title                text not null check (length(btrim(title)) between 1 and 200),
  description          text not null default '',
  details              text not null default '',
  price_cents          int  not null check (price_cents >= 0),
  image_path           text,
  stock_quantity       int  not null default 0 check (stock_quantity >= 0),
  low_stock_threshold  int  not null default 5 check (low_stock_threshold >= 0),
  status               text generated always as (
                         case when stock_quantity <= 0 then 'Out of Stock'
                              when stock_quantity <= low_stock_threshold then 'Low Stock'
                              else 'In Stock' end) stored,
  is_active            boolean not null default true,
  sort_order           int not null default 0,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index shop_products_active_idx on public.shop_products (sort_order, title) where is_active;

create sequence public.shop_order_seq start 1001;

create table public.shop_orders (
  id                   uuid primary key,
  order_number         text not null unique default ('FBO-' || nextval('public.shop_order_seq')),
  source               public.shop_order_source not null,
  family_id            uuid references public.families(id) on delete restrict,
  placed_by            uuid references public.profiles(id) on delete set null,
  customer_name        text not null,
  status               public.shop_order_status not null default 'Pending',
  payment_method       public.shop_payment_method not null,
  payment_status       public.shop_payment_status not null,
  subtotal_cents       int not null check (subtotal_cents >= 0),
  shipping_cents       int not null default 0 check (shipping_cents >= 0),
  total_cents          int generated always as (subtotal_cents + shipping_cents) stored,
  receipt_path         text,
  receipt_filename     text,
  receipt_uploaded_at  timestamptz,
  delivery_name        text not null check (char_length(delivery_name)    between 1 and 120),
  delivery_address     text not null check (char_length(delivery_address) between 1 and 500),
  delivery_phone       text not null check (char_length(delivery_phone)   between 5 and 40),
  delivery_email       text,
  guest_ip_hash        text,
  reviewed_by          uuid references public.profiles(id),
  reviewed_at          timestamptz,
  review_note          text,
  stock_released       boolean not null default false,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  check ((source = 'portal' and family_id is not null) or (source = 'guest' and family_id is null)),
  check (source <> 'guest' or (delivery_email is not null and delivery_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  check (payment_method <> 'advance' or receipt_path is not null)
);
create index shop_orders_family_idx  on public.shop_orders (family_id, created_at desc);
create index shop_orders_created_idx on public.shop_orders (created_at desc);
create index shop_orders_pending_idx on public.shop_orders (created_at) where payment_status = 'pending_verification';
create index shop_orders_guest_ip_idx on public.shop_orders (guest_ip_hash, created_at) where guest_ip_hash is not null;

create table public.shop_order_items (
  id                bigint generated always as identity primary key,
  order_id          uuid not null references public.shop_orders(id) on delete cascade,
  product_id        uuid references public.shop_products(id) on delete set null,
  title             text not null,
  unit_price_cents  int  not null check (unit_price_cents >= 0),
  quantity          int  not null check (quantity between 1 and 999)
);
create index shop_order_items_order_idx on public.shop_order_items (order_id);

create table public.rate_limit_hits (
  id          bigint generated always as identity primary key,
  bucket      text not null,
  key         text not null,
  created_at  timestamptz not null default now()
);
create index rate_limit_hits_idx on public.rate_limit_hits (bucket, key, created_at);

create trigger set_updated_at before update on public.shop_products for each row execute function private.set_updated_at();
create trigger set_updated_at before update on public.shop_orders   for each row execute function private.set_updated_at();

-- ============================================================================
-- 3. Seed data
-- ============================================================================

insert into public.app_settings (key, value, description, is_public) values
('pricing', jsonb_build_object(
   'term_base_cents',               50000,
   'registration_fee_cents',         3000,
   'gst_rate',                       0.10,
   'individual_class_cents',         5000,
   'assessment_cents',               5000,
   'registration_fee_every_term',    true),
 'TODO: confirm with client — individual class & assessment price assumed $50; registration fee assumed every term; GST charged on top.', false),

('term_rules', jsonb_build_object(
   'weeks',                     10,
   'expiry_warning_weeks',       2),
 'weeks is informational (school_terms enforces exactly 10 weeks).', false),

('business', jsonb_build_object(
   'name',               'Fairybread & Fractions',
   'contact_name',       'Therese Howard',
   'timezone',           'Australia/Sydney',
   'current_term_label', 'Term 4, 2026'),
 'current_term_label is the business-calendar label used on payments/reports. Bank + contact details live in `public_info`.', false),

('assessment_booking', jsonb_build_object(
   'slots',        jsonb_build_array('15:30','16:30','17:00'),
   'weekdays',     jsonb_build_array(1,2,3,4,5),
   'lead_days',    2,
   'horizon_days', 42),
 'TODO: confirm with client — which days/slots parents can book assessments.', false);

insert into public.app_settings (key, value, description, is_public) values
('public_info', jsonb_build_object(
   'contact_email', 'hello@fairybreadandfractions.com',
   'phone',         '(02) 4000 1234',
   'bank', jsonb_build_object('account_name','Fairybread & Fractions Tutoring','bsb','000 000','account_number','00000000')),
 'Shown to everyone who reaches checkout (including guests). Replace the bank details before go-live.', true),
('shop', jsonb_build_object(
   'cod_enabled',              true,
   'advance_enabled',          true,
   'guest_checkout_enabled',   true,
   'shipping_cents',           0,
   'max_qty_per_line',         20,
   'max_lines',                30,
   'guest_orders_per_ip_hour', 5,
   'advance_hold_days',        3),
 'TODO: confirm with client — shipping fee, COD availability, GST treatment of shop prices (currently: price is final).', true)
on conflict (key) do nothing;

-- ============================================================================
-- 4. Helper functions (private.*)
-- ============================================================================

-- All helpers are SECURITY DEFINER with an empty search_path so they cannot be hijacked.

create or replace function private.setting(p_key text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select value from public.app_settings where key = p_key
$$;

create or replace function private.local_today() returns date
language sql stable security definer set search_path = '' as $$
  select (now() at time zone coalesce(private.setting('business')->>'timezone', 'Australia/Sydney'))::date
$$;

create or replace function private.fmt_ts(p_ts timestamptz) returns text
language sql stable security definer set search_path = '' as $$
  select to_char(p_ts at time zone coalesce(private.setting('business')->>'timezone', 'Australia/Sydney'),
                 'FMDy FMDD FMMon, FMHH12:MI AM')
$$;

-- ── Who am I? ─────────────────────────────────────────────────────────────────
create or replace function private.user_role() returns public.user_role
language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p where p.id = (select auth.uid()) and p.is_active
$$;

create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(private.user_role() = 'admin', false)
$$;

create or replace function private.my_family_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select fm.family_id from public.family_members fm
  where fm.profile_id = (select auth.uid()) limit 1
$$;

create or replace function private.my_teacher_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select t.id from public.teachers t
  where t.profile_id = (select auth.uid()) and t.is_active limit 1
$$;

create or replace function private.is_family_member(p_family uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.family_members fm
                 where fm.family_id = p_family and fm.profile_id = (select auth.uid()))
$$;

-- ── Teacher visibility ────────────────────────────────────────────────────────
create or replace function private.teacher_owns_session(p_session uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.class_sessions s join public.classes c on c.id = s.class_id
                 where s.id = p_session and c.teacher_id = private.my_teacher_id())
$$;

create or replace function private.teacher_has_child(p_child uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.my_teacher_id() is not null and (
    exists (select 1 from public.class_bookings b
            join public.class_sessions s on s.id = b.class_session_id
            join public.classes c on c.id = s.class_id
            where b.child_id = p_child and b.status = 'confirmed' and c.teacher_id = private.my_teacher_id())
    or exists (select 1 from public.assessments a
               where a.child_id = p_child and a.teacher_id = private.my_teacher_id())
  )
$$;

create or replace function private.teacher_teaches_family(p_teacher uuid, p_family uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.class_bookings b
                 join public.class_sessions s on s.id = b.class_session_id
                 join public.classes c on c.id = s.class_id
                 where b.family_id = p_family and b.status = 'confirmed' and c.teacher_id = p_teacher)
      or exists (select 1 from public.terms tm
                 join public.classes c on c.school_term_id = tm.school_term_id and c.is_active
                 where tm.family_id = p_family and c.teacher_id = p_teacher)
      or exists (select 1 from public.assessments a where a.family_id = p_family and a.teacher_id = p_teacher)
$$;

-- ── Pricing (single source of truth) ─────────────────────────────────────────
create or replace function private.calc_price(
  p_type public.payment_type, p_family uuid, out amount_cents int, out gst_cents int
) language plpgsql stable security definer set search_path = '' as $$
declare
  v_pr jsonb := private.setting('pricing');
  v_amt int;
begin
  if p_type = 'term' then
    v_amt := (v_pr->>'term_base_cents')::int
           + case when (v_pr->>'registration_fee_every_term')::boolean
                    or not exists (select 1 from public.terms where family_id = p_family)
                  then (v_pr->>'registration_fee_cents')::int else 0 end;
  elsif p_type = 'individual_class' then
    v_amt := (v_pr->>'individual_class_cents')::int;
  else
    v_amt := (v_pr->>'assessment_cents')::int;
  end if;
  amount_cents := v_amt;
  gst_cents    := round(v_amt * (v_pr->>'gst_rate')::numeric)::int;
end $$;

-- ── Notification fan-out ──────────────────────────────────────────────────────
create or replace function private.notif_category(p_type public.notification_type) returns text
language sql immutable set search_path = '' as $$
  select case p_type::text
    when 'booking_confirmed'      then 'new_bookings'
    when 'enrolment_completed'    then 'new_bookings'
    when 'booking_cancelled'      then 'cancellations'
    when 'session_cancelled'      then 'cancellations'
    when 'payment_received'       then 'payments'
    when 'payment_approved'       then 'payments'
    when 'payment_rejected'       then 'payments'
    when 'report_ready'           then 'reports'
    when 'term_expiring'          then 'reminders'
    when 'session_reminder'       then 'reminders'
    when 'assessment_confirmed'   then 'reminders'
    when 'message_received'       then 'messages'
    when 'shop_order_received'    then 'orders'
    when 'shop_payment_approved'  then 'orders'
    when 'shop_payment_rejected'  then 'orders'
    when 'shop_order_update'      then 'orders'
    else 'announcements' end
$$;

create or replace function private.notify(
  p_recipient uuid, p_family uuid, p_type public.notification_type,
  p_title text, p_body text, p_action_url text,
  p_data jsonb default '{}'::jsonb, p_dedupe text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_in_app boolean := true;
  v_push   boolean := true;
begin
  select np.in_app_enabled, np.push_enabled into v_in_app, v_push
  from public.notification_preferences np
  where np.profile_id = p_recipient and np.category = private.notif_category(p_type);
  v_in_app := coalesce(v_in_app, true);
  v_push   := coalesce(v_push,   true);
  if not v_in_app then return; end if;

  insert into public.notifications
    (recipient_id, family_id, type, title, body, action_url, data, dedupe_key, push_status)
  values
    (p_recipient, p_family, p_type, p_title, p_body, p_action_url, p_data, p_dedupe,
     case when v_push then 'pending'::public.push_status else 'skipped'::public.push_status end)
  on conflict do nothing;
end $$;

create or replace function private.notify_family(
  p_family uuid, p_type public.notification_type, p_title text, p_body text,
  p_action_url text, p_data jsonb default '{}'::jsonb, p_dedupe text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in select profile_id from public.family_members where family_id = p_family loop
    perform private.notify(r.profile_id, p_family, p_type, p_title, p_body, p_action_url, p_data, p_dedupe);
  end loop;
end $$;

create or replace function private.notify_admins(
  p_type public.notification_type, p_title text, p_body text,
  p_action_url text, p_data jsonb default '{}'::jsonb, p_dedupe text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in select id from public.profiles where role = 'admin' and is_active loop
    perform private.notify(r.id, null, p_type, p_title, p_body, p_action_url, p_data, p_dedupe);
  end loop;
end $$;

create or replace function private.notify_teacher(
  p_teacher uuid, p_type public.notification_type, p_title text, p_body text,
  p_action_url text, p_data jsonb default '{}'::jsonb, p_dedupe text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare v_profile uuid;
begin
  select profile_id into v_profile from public.teachers where id = p_teacher;
  if v_profile is not null then
    perform private.notify(v_profile, null, p_type, p_title, p_body, p_action_url, p_data, p_dedupe);
  end if;
end $$;

-- Fire the push Edge Function right after commit (pg_net is async).
create or replace function private.dispatch_push() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_url text; v_secret text;
begin
  if new.push_status <> 'pending' then return new; end if;
  select decrypted_secret into v_url    from vault.decrypted_secrets where name = 'push_function_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_function_secret';
  if v_url is null then return new; end if;
  begin
    perform net.http_post(
      url     := v_url,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', v_secret),
      body    := jsonb_build_object('notification_id', new.id),
      timeout_milliseconds := 5000);
  exception when others then
    null;
  end;
  return new;
end $$;

create trigger notifications_dispatch_push
  after insert on public.notifications
  for each row execute function private.dispatch_push();

create or replace function private.sweep_pending_push() returns void
language plpgsql security definer set search_path = '' as $$
declare v_url text; v_secret text;
begin
  select decrypted_secret into v_url    from vault.decrypted_secrets where name = 'push_function_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_function_secret';
  if v_url is null then return; end if;
  if exists (select 1 from public.notifications
             where push_status = 'pending' and push_attempts < 5 and created_at < now() - interval '1 minute') then
    perform net.http_post(
      url := v_url,
      headers := jsonb_build_object('Content-Type','application/json','x-webhook-secret', v_secret),
      body := jsonb_build_object('sweep', true), timeout_milliseconds := 5000);
  end if;
end $$;

create or replace function public.claim_notification_push(p_id uuid) returns public.notifications
language plpgsql security definer set search_path = '' as $$
declare v public.notifications;
begin
  update public.notifications
     set push_claimed_at = now(), push_attempts = push_attempts + 1
   where id = p_id and push_status = 'pending' and push_attempts < 5
     and (push_claimed_at is null or push_claimed_at < now() - interval '2 minutes')
  returning * into v;
  return v;
end $$;

-- ============================================================================
-- 5. Auth triggers
-- ============================================================================

-- Every new auth user becomes a PARENT with its own family.
-- Role is NEVER read from user metadata (user_metadata is user-editable).
-- Staff accounts are promoted by the admin-invite Edge Function (service role).
create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_name   text;
  v_phone  text := nullif(btrim(coalesce(new.raw_user_meta_data->>'phone', '')), '');
  v_family uuid;
begin
  v_name := coalesce(
    nullif(btrim(coalesce(new.raw_user_meta_data->>'first_name','') || ' ' || coalesce(new.raw_user_meta_data->>'last_name','')), ''),
    split_part(new.email, '@', 1));

  insert into public.profiles (id, role, full_name, email, phone)
  values (new.id, 'parent', v_name, new.email, v_phone);

  insert into public.families (parent_name, email, phone)
  values (v_name, new.email, v_phone) returning id into v_family;

  insert into public.family_members (family_id, profile_id, relationship, is_primary)
  values (v_family, new.id, 'parent', true);
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users for each row execute function private.handle_new_user();

-- On email confirmation: keep profile email in sync; if an admin pre-created a family with this
-- (now VERIFIED) email and it has no login yet, attach the user to it and drop the empty auto-created one.
create or replace function private.handle_user_updated() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_own uuid; v_target uuid;
begin
  if new.email is distinct from old.email then
    update public.profiles set email = new.email where id = new.id;
  end if;

  if old.email_confirmed_at is null and new.email_confirmed_at is not null
     and (select role from public.profiles where id = new.id) = 'parent' then
    select family_id into v_own from public.family_members where profile_id = new.id;
    select f.id into v_target from public.families f
     where lower(f.email) = lower(new.email)
       and f.id is distinct from v_own
       and not exists (select 1 from public.family_members m where m.family_id = f.id)
     order by f.created_at limit 1;

    if v_target is not null and v_own is not null
       and not exists (select 1 from public.children where family_id = v_own)
       and not exists (select 1 from public.terms    where family_id = v_own)
       and not exists (select 1 from public.payments where family_id = v_own) then
      update public.family_members set family_id = v_target, is_primary = true where profile_id = new.id;
      delete from public.families where id = v_own;
    end if;
  end if;
  return new;
end $$;

create trigger on_auth_user_updated
  after update on auth.users for each row execute function private.handle_user_updated();

-- One round-trip "who am I" used by the frontend AuthProvider.
create or replace function public.get_my_context() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id',         p.id,
    'email',      p.email,
    'full_name',  p.full_name,
    'role',       p.role,
    'family_id',  (select fm.family_id from public.family_members fm where fm.profile_id = p.id limit 1),
    'teacher_id', (select t.id from public.teachers t where t.profile_id = p.id and t.is_active limit 1))
  from public.profiles p
  where p.id = (select auth.uid()) and p.is_active
$$;

-- ============================================================================
-- 6. Business RPCs (enrolment, booking, payments, admin)
-- ============================================================================

-- Locking order (prevents deadlocks): class_sessions → class_bookings → payments
-- Error codes: not_authenticated forbidden child_not_found child_not_enrolled session_unavailable
-- session_started session_outside_term no_term_ever term_expired class_full already_booked
-- term_active already_unlocked already_purchased payment_pending term_not_available term_already_purchased
-- term_overlap term_label_exists invalid_term_length
-- booking_not_found already_cancelled payment_not_found payment_not_pending invalid_action
-- proof_missing invalid_input consent_required signature_required seat_unavailable
-- class_has_bookings conversation_not_found invalid_message

-- ── Read helpers ──────────────────────────────────────────────────────────────
create or replace function public.quote_price(p_type public.payment_type, p_family_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v record; v_base int;
begin
  if not (private.is_admin() or private.is_family_member(p_family_id)) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v from private.calc_price(p_type, p_family_id);
  v_base := case p_type
              when 'term' then (private.setting('pricing')->>'term_base_cents')::int
              else v.amount_cents end;
  return jsonb_build_object(
    'base_cents',         v_base,
    'registration_cents', v.amount_cents - v_base,
    'amount_cents',       v.amount_cents,
    'gst_cents',          v.gst_cents,
    'total_cents',        v.amount_cents + v.gst_cents,
    'currency',           'AUD');
end $$;

create or replace function public.get_family_gating(p_family_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_today date := private.local_today(); v_term public.terms; v_state text; v_has_any boolean;
begin
  if not (private.is_admin() or private.is_family_member(p_family_id)) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_term from public.terms
   where family_id = p_family_id and start_date <= v_today and end_date > v_today
   order by start_date desc limit 1;
  v_has_any := exists (select 1 from public.terms where family_id = p_family_id);
  v_state := case
    when exists (select 1 from public.terms where family_id = p_family_id and end_date > v_today) then 'ACTIVE_TERM'
    when v_has_any                                                                                then 'TERM_EXPIRED'
    else 'NO_TERM_EVER' end;
  return jsonb_build_object(
    'state',                    v_state,
    'active_term_id',           v_term.id,
    'school_term_id',           v_term.school_term_id,
    'end_date',                 v_term.end_date,
    -- a single class can be bought only after >=1 term was bought AND while no term is running
    'can_buy_individual_class', v_has_any and v_term.id is null,
    'can_buy_term',             exists (select 1 from public.school_terms st
                                         where st.is_active and st.end_date > v_today
                                           and not exists (select 1 from public.terms t
                                                            where t.family_id = p_family_id and t.school_term_id = st.id)),
    'purchased_session_ids',    (select coalesce(jsonb_agg(ip.class_session_id), '[]'::jsonb)
                                   from public.individual_class_purchases ip
                                   join public.class_sessions s on s.id = ip.class_session_id
                                  where ip.family_id = p_family_id and s.starts_at > now()));
end $$;

-- ── Enrolment ─────────────────────────────────────────────────────────────────
create or replace function public.complete_enrolment(
  p_child_id uuid, p_child jsonb, p_parent jsonb, p_referral text, p_signature text,
  p_agreed_terms boolean, p_agreed_privacy boolean, p_agreed_trampoline boolean
) returns public.children language plpgsql security definer set search_path = '' as $$
declare
  v_child public.children;
  v_hdr   text := nullif(current_setting('request.headers', true), '');
  v_ip    text;
begin
  select * into v_child from public.children where id = p_child_id for update;
  if not found then raise exception 'child_not_found' using errcode = 'P0002'; end if;
  if not (private.is_admin() or private.is_family_member(v_child.family_id)) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not (coalesce(p_agreed_terms,false) and coalesce(p_agreed_privacy,false) and coalesce(p_agreed_trampoline,false)) then
    raise exception 'consent_required';
  end if;
  if char_length(btrim(coalesce(p_signature, ''))) <= 2 then raise exception 'signature_required'; end if;
  if char_length(btrim(coalesce(p_child->>'given_name', ''))) = 0 then raise exception 'invalid_input'; end if;

  update public.children set
    given_name       = btrim(p_child->>'given_name'),
    family_name      = coalesce(btrim(p_child->>'family_name'), family_name),
    preferred_name   = nullif(btrim(coalesce(p_child->>'preferred_name', '')), ''),
    year_level       = coalesce(p_child->>'year_level', year_level),
    school           = coalesce(p_child->>'school', school),
    concern          = coalesce(p_child->>'concern', concern),
    goals            = coalesce(p_child->>'goals', goals),
    notes            = coalesce(p_child->>'notes', notes),
    subjects         = case when p_child ? 'subjects'
                            then array(select jsonb_array_elements_text(p_child->'subjects')) else subjects end,
    preferred_days   = case when p_child ? 'preferred_days'
                            then array(select jsonb_array_elements_text(p_child->'preferred_days')) else preferred_days end,
    enrolled_at      = coalesce(enrolled_at, now())
  where id = p_child_id returning * into v_child;

  update public.families set
    parent_name            = coalesce(nullif(btrim(coalesce(p_parent->>'given_name','') || ' ' || coalesce(p_parent->>'family_name','')), ''), parent_name),
    relationship           = coalesce(p_parent->>'relationship', relationship),
    address                = coalesce(p_parent->>'address', address),
    phone                  = coalesce(p_parent->>'phone1', phone),
    secondary_phone        = coalesce(p_parent->>'phone2', secondary_phone),
    emergency_name         = coalesce(p_parent->>'emergency_name', emergency_name),
    emergency_relationship = coalesce(p_parent->>'emergency_relationship', emergency_relationship),
    emergency_phone        = coalesce(p_parent->>'emergency_phone', emergency_phone),
    referral_source        = coalesce(p_referral, referral_source)
  where id = v_child.family_id;

  if v_hdr is not null then v_ip := split_part(coalesce((v_hdr::json)->>'x-forwarded-for', ''), ',', 1); end if;

  insert into public.enrolments
    (child_id, family_id, parent_snapshot, referral_source, agreed_terms, agreed_privacy, agreed_trampoline,
     terms_doc_version, privacy_doc_version, trampoline_doc_version, signature_name, signed_ip)
  values
    (p_child_id, v_child.family_id, coalesce(p_parent, '{}'::jsonb), p_referral, true, true, true,
     (select version from public.documents where key = 'terms'),
     (select version from public.documents where key = 'privacy'),
     (select version from public.documents where key = 'mini_trampoline'),
     btrim(p_signature), nullif(v_ip, ''));

  perform private.notify_admins('enrolment_completed', 'Enrolment completed',
    format('%s has been enrolled.', v_child.name), '/admin/parents',
    jsonb_build_object('child_id', v_child.id, 'family_id', v_child.family_id));
  return v_child;
end $$;

-- ── Booking (term unlocks every class of its school term; single classes unlock one session) ──
create or replace function public.book_class_session(p_child_id uuid, p_session_id uuid)
returns public.class_bookings language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := (select auth.uid());
  v_today   date := private.local_today();
  v_child   public.children;
  v_session public.class_sessions;
  v_term    public.terms;
  v_booking public.class_bookings;
  v_source  public.booking_source;
  v_term_id uuid;
  v_subject text; v_teacher uuid;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;

  select * into v_child from public.children where id = p_child_id;
  if not found then raise exception 'child_not_found' using errcode = 'P0002'; end if;
  if not (private.is_admin() or private.is_family_member(v_child.family_id)) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_child.enrolled_at is null then raise exception 'child_not_enrolled'; end if;

  select * into v_session from public.class_sessions where id = p_session_id for update;
  if not found or v_session.status <> 'scheduled' then raise exception 'session_unavailable'; end if;
  if v_session.starts_at <= now() then raise exception 'session_started'; end if;

  -- Access: (a) the family owns the school term this session belongs to  -> every class unlocked, all children
  --         (b) the family bought this one session                        -> unlocked for all children
  select * into v_term from public.terms
   where family_id = v_child.family_id
     and start_date <= v_session.session_date and end_date > v_session.session_date
   limit 1;
  if found then
    v_source := 'term_credit'; v_term_id := v_term.id;
  elsif exists (select 1 from public.individual_class_purchases ip
                 where ip.family_id = v_child.family_id and ip.class_session_id = p_session_id) then
    v_source := 'individual_purchase'; v_term_id := null;
  elsif not exists (select 1 from public.terms where family_id = v_child.family_id) then
    raise exception 'no_term_ever';
  elsif exists (select 1 from public.terms where family_id = v_child.family_id and end_date > v_today) then
    raise exception 'session_outside_term';
  else
    raise exception 'term_expired';
  end if;

  if exists (select 1 from public.class_bookings
              where child_id = p_child_id and class_session_id = p_session_id
                and status in ('confirmed', 'pending_payment')) then
    raise exception 'already_booked';
  end if;
  if v_session.booked_count >= v_session.capacity then raise exception 'class_full'; end if;

  insert into public.class_bookings (family_id, child_id, class_session_id, source, status, term_id, created_by)
  values (v_child.family_id, p_child_id, p_session_id, v_source, 'confirmed', v_term_id, v_uid)
  returning * into v_booking;

  update public.class_sessions set booked_count = booked_count + 1 where id = p_session_id;

  select pr.name, c.teacher_id into v_subject, v_teacher
    from public.classes c join public.programs pr on pr.id = c.program_id where c.id = v_session.class_id;

  perform private.notify_family(v_child.family_id, 'booking_confirmed', 'Class booked',
    format('%s''s %s class on %s is confirmed.', v_child.given_name, v_subject, private.fmt_ts(v_session.starts_at)),
    '/parent/bookings', jsonb_build_object('booking_id', v_booking.id, 'session_id', p_session_id));
  perform private.notify_teacher(v_teacher, 'booking_confirmed', 'New student booked',
    format('%s booked your %s class on %s.', v_child.name, v_subject, private.fmt_ts(v_session.starts_at)),
    '/teacher/students', jsonb_build_object('booking_id', v_booking.id, 'session_id', p_session_id));
  return v_booking;
end $$;

-- ── Cancellation ─────────────────────────────────────────────────────────────
create or replace function public.cancel_booking(p_booking_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := (select auth.uid());
  v_admin   boolean := private.is_admin();
  v_b       public.class_bookings;
  v_s       public.class_sessions;
  v_released boolean := false;
  v_subject text; v_teacher uuid; v_child text;
begin
  select * into v_b from public.class_bookings where id = p_booking_id;
  if not found then raise exception 'booking_not_found'; end if;
  if not (v_admin or private.is_family_member(v_b.family_id)) then raise exception 'forbidden' using errcode = '42501'; end if;

  select * into v_s from public.class_sessions where id = v_b.class_session_id for update;
  select * into v_b from public.class_bookings where id = p_booking_id for update;
  if v_b.status = 'cancelled' then raise exception 'already_cancelled'; end if;
  if v_s.starts_at <= now() and not v_admin then raise exception 'session_started'; end if;

  if v_b.status in ('confirmed', 'pending_payment') then
    update public.class_sessions set booked_count = greatest(booked_count - 1, 0) where id = v_s.id;
    v_released := true;
  end if;

  update public.class_bookings
     set status = 'cancelled', cancelled_at = now(), cancelled_by = v_uid
   where id = v_b.id;

  select pr.name, c.teacher_id into v_subject, v_teacher
    from public.classes c join public.programs pr on pr.id = c.program_id where c.id = v_s.class_id;
  select given_name into v_child from public.children where id = v_b.child_id;

  perform private.notify_family(v_b.family_id, 'booking_cancelled', 'Booking cancelled',
    format('%s''s %s class on %s was cancelled.', v_child, v_subject, private.fmt_ts(v_s.starts_at)),
    '/parent/bookings', jsonb_build_object('booking_id', v_b.id));
  perform private.notify_teacher(v_teacher, 'booking_cancelled', 'Booking cancelled',
    format('%s cancelled from %s on %s.', v_child, v_subject, private.fmt_ts(v_s.starts_at)),
    '/teacher/students', jsonb_build_object('booking_id', v_b.id));
  perform private.notify_admins('booking_cancelled', 'Booking cancelled',
    format('%s cancelled %s on %s.', v_child, v_subject, private.fmt_ts(v_s.starts_at)),
    '/admin/bookings', jsonb_build_object('booking_id', v_b.id));

  return jsonb_build_object('cancelled', true);
end $$;

-- ── Payments ──────────────────────────────────────────────────────────────────
create or replace function private.hold_seat(p_family uuid, p_child uuid, p_session uuid, p_payment uuid, p_actor uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
-- Reserves a seat while the payment awaits admin review. There is NO automatic release:
-- the seat is kept until the admin approves (booking confirmed) or rejects (seat freed).
declare
  v_child public.children; v_s public.class_sessions; v_id uuid;
begin
  select * into v_child from public.children where id = p_child and family_id = p_family;
  if not found then raise exception 'child_not_found' using errcode = 'P0002'; end if;
  if v_child.enrolled_at is null then raise exception 'child_not_enrolled'; end if;

  select * into v_s from public.class_sessions where id = p_session for update;
  if not found or v_s.status <> 'scheduled' then raise exception 'session_unavailable'; end if;
  if v_s.starts_at <= now() then raise exception 'session_started'; end if;

  if exists (select 1 from public.class_bookings
              where child_id = p_child and class_session_id = p_session
                and status in ('confirmed','pending_payment')) then
    raise exception 'already_booked';
  end if;
  if v_s.booked_count >= v_s.capacity then raise exception 'class_full'; end if;

  insert into public.class_bookings
    (family_id, child_id, class_session_id, source, status, payment_id, created_by)
  values (p_family, p_child, p_session, 'individual_purchase', 'pending_payment', p_payment, p_actor)
  returning id into v_id;
  update public.class_sessions set booked_count = booked_count + 1 where id = p_session;
  return v_id;
end $$;

-- Rules for buying ONE class (single-class purchase):
--   * the family must have bought at least one term before,
--   * not while a term is running (everything is already unlocked),
--   * not for a session that belongs to a term the family already owns,
--   * not twice for the same session.
create or replace function private.assert_individual_purchase_allowed(p_family uuid, p_session uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_s public.class_sessions; v_today date := private.local_today();
begin
  select * into v_s from public.class_sessions where id = p_session;
  if not found or v_s.status <> 'scheduled' then raise exception 'session_unavailable'; end if;
  if v_s.starts_at <= now() then raise exception 'session_started'; end if;
  if not exists (select 1 from public.terms where family_id = p_family) then raise exception 'no_term_ever'; end if;
  if exists (select 1 from public.terms where family_id = p_family and start_date <= v_today and end_date > v_today) then
    raise exception 'term_active';
  end if;
  if exists (select 1 from public.terms where family_id = p_family
              and start_date <= v_s.session_date and end_date > v_s.session_date) then
    raise exception 'already_unlocked';
  end if;
  if exists (select 1 from public.individual_class_purchases where family_id = p_family and class_session_id = p_session) then
    raise exception 'already_purchased';
  end if;
  if exists (select 1 from public.payments where family_id = p_family and type = 'individual_class'
              and status = 'pending' and class_session_id = p_session) then
    raise exception 'payment_pending';
  end if;
end $$;

-- Which school term is a term-payment for? (explicit id, or the earliest open one the family does not own yet)
create or replace function private.resolve_school_term(p_family uuid, p_school_term uuid) returns public.school_terms
language plpgsql security definer set search_path = '' as $$
declare v_st public.school_terms; v_today date := private.local_today();
begin
  if p_school_term is null then
    select st.* into v_st from public.school_terms st
     where st.is_active and st.end_date > v_today
       and not exists (select 1 from public.terms t where t.family_id = p_family and t.school_term_id = st.id)
       and not exists (select 1 from public.payments p where p.family_id = p_family and p.type = 'term'
                        and p.status = 'pending' and p.school_term_id = st.id)
     order by st.start_date limit 1;
    if not found then raise exception 'term_not_available'; end if;
    return v_st;
  end if;

  select * into v_st from public.school_terms where id = p_school_term;
  if not found or not v_st.is_active or v_st.end_date <= v_today then raise exception 'term_not_available'; end if;
  if exists (select 1 from public.terms t where t.family_id = p_family and t.school_term_id = v_st.id) then
    raise exception 'term_already_purchased';
  end if;
  if exists (select 1 from public.payments p where p.family_id = p_family and p.type = 'term'
              and p.status = 'pending' and p.school_term_id = v_st.id) then
    raise exception 'payment_pending';
  end if;
  return v_st;
end $$;

create or replace function public.submit_payment(
  p_id uuid, p_family_id uuid, p_type public.payment_type,
  p_proof_path text, p_proof_filename text,
  p_child_id uuid default null, p_class_session_id uuid default null,
  p_assessment_date date default null, p_assessment_time time default null,
  p_school_term_id uuid default null
) returns public.payments language plpgsql security definer set search_path = '' as $$
declare
  v_uid   uuid := (select auth.uid());
  v_fam   public.families;
  v_child public.children;
  v_st    public.school_terms;
  v_price record;
  v_pay   public.payments;
  v_cfg   jsonb := private.setting('assessment_booking');
  v_details jsonb := '{}'::jsonb;
  v_label text; v_suffix text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not (private.is_admin() or private.is_family_member(p_family_id)) then raise exception 'forbidden' using errcode = '42501'; end if;

  select * into v_pay from public.payments where id = p_id;
  if found then
    if v_pay.family_id <> p_family_id then raise exception 'forbidden' using errcode = '42501'; end if;
    return v_pay;
  end if;

  if p_proof_path is null or p_proof_path not like (p_family_id::text || '/' || p_id::text || '/%')
     or not exists (select 1 from storage.objects o where o.bucket_id = 'payment-proofs' and o.name = p_proof_path) then
    raise exception 'proof_missing';
  end if;

  select * into v_fam from public.families where id = p_family_id;
  select * into v_price from private.calc_price(p_type, p_family_id);

  if p_type = 'term' then
    v_suffix := 'TERM';
    v_st := private.resolve_school_term(p_family_id, p_school_term_id);
    v_label := v_st.label;
    v_details := jsonb_build_object('school_term_id', v_st.id, 'label', v_st.label,
                                    'start_date', v_st.start_date, 'end_date', v_st.end_date);
  elsif p_type = 'individual_class' then
    v_suffix := 'CLASS';
    if p_class_session_id is null then raise exception 'invalid_input'; end if;
    perform private.assert_individual_purchase_allowed(p_family_id, p_class_session_id);
    v_details := (
      select jsonb_build_object('subject', pr.name,
               'day', to_char(s.session_date, 'FMDay'), 'time', to_char(c.start_time, 'FMHH12:MI AM'),
               'tutor', t.name, 'starts_at', s.starts_at)
        from public.class_sessions s join public.classes c on c.id = s.class_id
        join public.programs pr on pr.id = c.program_id join public.teachers t on t.id = c.teacher_id
       where s.id = p_class_session_id);
    -- the child is optional: it only reserves a seat for that child while the payment is verified.
    -- Once approved, the whole family can book any of its children into this session.
    if p_child_id is not null then
      select * into v_child from public.children where id = p_child_id and family_id = p_family_id;
      if not found then raise exception 'child_not_found' using errcode = 'P0002'; end if;
      v_details := v_details || jsonb_build_object('child_name', v_child.name);
    end if;
  elsif p_type = 'assessment' then
    v_suffix := 'ASSESS';
    select * into v_child from public.children where id = p_child_id and family_id = p_family_id;
    if not found then raise exception 'child_not_found' using errcode = 'P0002'; end if;
    if p_assessment_date is null or p_assessment_time is null or p_assessment_date < private.local_today() then
      raise exception 'invalid_input';
    end if;
    if not (v_cfg->'slots' ? to_char(p_assessment_time, 'HH24:MI')) then raise exception 'invalid_input'; end if;
    v_details := jsonb_build_object('child_name', v_child.name, 'date', p_assessment_date, 'time', p_assessment_time);
  end if;

  insert into public.payments
    (id, family_id, type, status, amount_cents, gst_cents, reference, term_label, school_term_id, child_id, class_session_id,
     details, proof_path, proof_filename, proof_uploaded_at, submitted_by)
  values
    (p_id, p_family_id, p_type, 'pending', v_price.amount_cents, v_price.gst_cents,
     v_fam.reference_code || '-' || v_suffix, v_label, v_st.id, p_child_id, p_class_session_id,
     v_details, p_proof_path, p_proof_filename, now(), v_uid)
  returning * into v_pay;

  if p_type = 'individual_class' then
    if p_child_id is not null then
      perform private.hold_seat(p_family_id, p_child_id, p_class_session_id, p_id, v_uid);
    end if;
  elsif p_type = 'assessment' then
    insert into public.assessments (family_id, child_id, scheduled_date, scheduled_time, status, payment_id, created_by)
    values (p_family_id, p_child_id, p_assessment_date, p_assessment_time, 'awaiting_payment', p_id, v_uid);
  end if;

  perform private.notify_admins('payment_received', 'New payment to verify',
    format('%s submitted a %s payment of $%s.', v_fam.parent_name, replace(p_type::text, '_', ' '),
           to_char((v_price.amount_cents + v_price.gst_cents) / 100.0, 'FM999990.00')),
    '/admin/payments', jsonb_build_object('payment_id', p_id, 'family_id', p_family_id));
  return v_pay;
end $$;

create or replace function private.apply_paid_payment(p_payment_id uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  p         public.payments;
  v_today   date  := private.local_today();
  v_st      public.school_terms;
  v_term_id uuid;
  v_sid     uuid;
  v_b       public.class_bookings;
  v_s       public.class_sessions;
  v_child   text;
  v_a       public.assessments;
begin
  select * into p from public.payments where id = p_payment_id;

  if p.type = 'term' then
    -- The family now owns the whole school term: every class in it is unlocked for all its children.
    select * into v_st from public.school_terms where id = p.school_term_id;
    if not found or v_st.end_date <= v_today then raise exception 'term_not_available'; end if;

    insert into public.terms (family_id, school_term_id, status, term_label, start_date, end_date, payment_id)
    values (p.family_id, v_st.id,
            (case when v_st.start_date > v_today then 'scheduled' else 'active' end)::public.term_status,
            v_st.label, v_st.start_date, v_st.end_date, p.id)
    returning id into v_term_id;

    -- the term's subject teachers join the family's chat list automatically
    perform private.ensure_term_teacher_chats(v_st.id, p.family_id, p_actor);

    perform private.notify_family(p.family_id, 'payment_approved', 'Term activated',
      format('Your term has been verified. You can now book classes for your children.'),
      '/parent/book-class', jsonb_build_object('payment_id', p.id, 'term_id', v_term_id));

  elsif p.type = 'individual_class' then
    v_sid := p.class_session_id;
    if v_sid is null then raise exception 'session_unavailable'; end if;
    select * into v_s from public.class_sessions where id = v_sid for update;
    select * into v_b from public.class_bookings where payment_id = p.id for update;   -- seat held for one child (optional)

    if found then
      if v_b.status = 'cancelled' then
        if v_s.status <> 'scheduled' or v_s.booked_count >= v_s.capacity then raise exception 'seat_unavailable'; end if;
        update public.class_sessions set booked_count = booked_count + 1 where id = v_s.id;
      end if;
      update public.class_bookings set status = 'confirmed' where id = v_b.id;
      select given_name into v_child from public.children where id = v_b.child_id;
      perform private.notify_family(p.family_id, 'payment_approved', 'Payment approved',
        format('%s''s class on %s is confirmed. You can book your other children into it too.', v_child, private.fmt_ts(v_s.starts_at)),
        '/parent/bookings', jsonb_build_object('payment_id', p.id, 'booking_id', v_b.id));
    else
      perform private.notify_family(p.family_id, 'payment_approved', 'Payment approved',
        format('Your class on %s is unlocked. You can now book it for your children.', private.fmt_ts(v_s.starts_at)),
        '/parent/book-class', jsonb_build_object('payment_id', p.id, 'session_id', v_sid));
    end if;

    -- the family-level entitlement: any child of this family may be booked into this session
    insert into public.individual_class_purchases (family_id, class_session_id, payment_id)
    values (p.family_id, v_sid, p.id) on conflict (family_id, class_session_id) do nothing;

  elsif p.type = 'assessment' then
    update public.assessments set status = 'scheduled' where payment_id = p.id returning * into v_a;
    if found then
      select given_name into v_child from public.children where id = v_a.child_id;
      perform private.notify_family(p.family_id, 'assessment_confirmed', 'Assessment confirmed',
        format('%s''s assessment is booked for %s at %s.', v_child,
               to_char(v_a.scheduled_date, 'FMDay FMDD FMMonth'), to_char(v_a.scheduled_time, 'FMHH12:MI AM')),
        '/parent/messages', jsonb_build_object('assessment_id', v_a.id, 'payment_id', p.id));
    end if;
  end if;
end $$;

create or replace function private.release_payment_holds(p_payment_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
-- Called only when an admin rejects a payment: frees the seat that was reserved for it.
declare v_sid uuid; v_b public.class_bookings;
begin
  select class_session_id into v_sid from public.class_bookings where payment_id = p_payment_id and status = 'pending_payment';
  if v_sid is not null then
    perform 1 from public.class_sessions where id = v_sid for update;
    select * into v_b from public.class_bookings where payment_id = p_payment_id and status = 'pending_payment' for update;
    if found then
      update public.class_sessions set booked_count = greatest(booked_count - 1, 0) where id = v_sid;
      update public.class_bookings set status = 'cancelled', cancelled_at = now() where id = v_b.id;
    end if;
  end if;
  update public.assessments set status = 'cancelled' where payment_id = p_payment_id and status = 'awaiting_payment';
end $$;

create or replace function public.verify_payment(p_payment_id uuid, p_action text, p_note text default null)
returns public.payments language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); p public.payments;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_action not in ('approve', 'reject') then raise exception 'invalid_action'; end if;
  select * into p from public.payments where id = p_payment_id for update;
  if not found then raise exception 'payment_not_found'; end if;
  if p.status <> 'pending' then raise exception 'payment_not_pending'; end if;

  if p_action = 'approve' then
    update public.payments set status = 'paid', reviewed_by = v_uid, reviewed_at = now(), review_note = p_note
     where id = p.id returning * into p;
    perform private.apply_paid_payment(p.id, v_uid);
  else
    update public.payments set status = 'rejected', reviewed_by = v_uid, reviewed_at = now(), review_note = p_note
     where id = p.id returning * into p;
    perform private.release_payment_holds(p.id);
    perform private.notify_family(p.family_id, 'payment_rejected', 'Payment could not be verified',
      coalesce(nullif(btrim(p_note), ''), 'We couldn''t verify your payment. Please check the details and submit again.'),
      '/parent/payments', jsonb_build_object('payment_id', p.id));
  end if;

  insert into public.audit_log (actor_id, action, entity, entity_id, details)
  values (v_uid, 'payment.' || p_action, 'payment', p.id::text, jsonb_build_object('note', p_note, 'type', p.type, 'total_cents', p.total_cents));
  return p;
end $$;

create or replace function public.admin_record_payment(
  p_family_id uuid, p_type public.payment_type, p_child_id uuid default null,
  p_class_session_id uuid default null, p_note text default null, p_school_term_id uuid default null
) returns public.payments language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid()); v_id uuid := gen_random_uuid(); v_fam public.families;
  v_price record; v_pay public.payments; v_st public.school_terms; v_details jsonb := '{}'::jsonb;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_type = 'assessment' then raise exception 'invalid_input'; end if;
  select * into v_fam from public.families where id = p_family_id;
  if not found then raise exception 'invalid_input'; end if;

  if p_type = 'term' then
    v_st := private.resolve_school_term(p_family_id, p_school_term_id);
    v_details := jsonb_build_object('school_term_id', v_st.id, 'label', v_st.label,
                                    'start_date', v_st.start_date, 'end_date', v_st.end_date);
  else
    if p_class_session_id is null then raise exception 'invalid_input'; end if;
    perform private.assert_individual_purchase_allowed(p_family_id, p_class_session_id);
  end if;
  v_details := v_details || coalesce(
    (select jsonb_build_object('child_name', ch.name) from public.children ch where ch.id = p_child_id and ch.family_id = p_family_id),
    '{}'::jsonb);

  select * into v_price from private.calc_price(p_type, p_family_id);

  insert into public.payments
    (id, family_id, type, status, amount_cents, gst_cents, reference, term_label, school_term_id, child_id, class_session_id,
     recorded_by_admin, submitted_by, reviewed_by, reviewed_at, review_note, details)
  values
    (v_id, p_family_id, p_type, 'paid', v_price.amount_cents, v_price.gst_cents,
     v_fam.reference_code || '-' || case p_type when 'term' then 'TERM' else 'CLASS' end,
     v_st.label, v_st.id, p_child_id, p_class_session_id, true, v_uid, v_uid, now(), p_note, v_details)
  returning * into v_pay;

  if p_type = 'individual_class' and p_child_id is not null then
    perform private.hold_seat(p_family_id, p_child_id, p_class_session_id, v_id, v_uid);
  end if;
  perform private.apply_paid_payment(v_id, v_uid);

  insert into public.audit_log (actor_id, action, entity, entity_id, details)
  values (v_uid, 'payment.admin_record', 'payment', v_id::text,
          jsonb_build_object('type', p_type, 'family_id', p_family_id, 'note', p_note));
  return v_pay;
end $$;

create or replace function private.cancel_session_internal(p_session_id uuid, p_reason text, p_actor uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_s public.class_sessions; b record; r record; v_n int := 0; v_subject text; v_notified uuid[] := '{}';
begin
  select * into v_s from public.class_sessions where id = p_session_id for update;
  if not found or v_s.status = 'cancelled' then return 0; end if;
  select pr.name into v_subject from public.classes c join public.programs pr on pr.id = c.program_id where c.id = v_s.class_id;
  update public.class_sessions set status = 'cancelled', cancel_reason = p_reason, booked_count = 0 where id = p_session_id;

  for b in select * from public.class_bookings
            where class_session_id = p_session_id and status in ('confirmed','pending_payment') order by id for update loop
    update public.class_bookings set status = 'cancelled', cancelled_at = now(), cancelled_by = p_actor where id = b.id;
    perform private.notify_family(b.family_id, 'session_cancelled', 'Class cancelled',
      format('The %s class on %s was cancelled%s. %s', v_subject, private.fmt_ts(v_s.starts_at),
             case when p_reason is not null then ' (' || p_reason || ')' else '' end,
             case when b.status = 'pending_payment' then 'We''ll be in touch about your payment.' else '' end),
      '/parent/bookings', jsonb_build_object('session_id', p_session_id, 'booking_id', b.id));
    v_notified := v_notified || b.family_id;
    v_n := v_n + 1;
  end loop;

  -- families that paid for this single class but have not booked a child into it
  for r in select ip.family_id from public.individual_class_purchases ip
            where ip.class_session_id = p_session_id and not (ip.family_id = any (v_notified)) loop
    perform private.notify_family(r.family_id, 'session_cancelled', 'Class cancelled',
      format('The %s class on %s was cancelled%s. We''ll be in touch about your payment.', v_subject, private.fmt_ts(v_s.starts_at),
             case when p_reason is not null then ' (' || p_reason || ')' else '' end),
      '/parent/bookings', jsonb_build_object('session_id', p_session_id));
  end loop;

  insert into public.audit_log (actor_id, action, entity, entity_id, details)
  values (p_actor, 'session.cancel', 'class_session', p_session_id::text, jsonb_build_object('reason', p_reason, 'bookings_cancelled', v_n));
  return v_n;
end $$;

create or replace function public.cancel_session(p_session_id uuid, p_reason text default null) returns int
language plpgsql security definer set search_path = '' as $$
begin
  if not (private.is_admin() or private.teacher_owns_session(p_session_id)) then raise exception 'forbidden' using errcode = '42501'; end if;
  return private.cancel_session_internal(p_session_id, p_reason, (select auth.uid()));
end $$;

create or replace function public.deactivate_class(p_class_id uuid, p_cancel_future boolean default false) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_c     public.classes;
  v_sess  record;
  v_n     int := 0;
  v_today date := private.local_today();
begin
  select * into v_c from public.classes where id = p_class_id for update;
  if not found then raise exception 'invalid_input'; end if;

  if not private.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if not p_cancel_future and exists (
    select 1
      from public.class_sessions cs
      join public.class_bookings b on b.class_session_id = cs.id
     where cs.class_id = p_class_id
       and cs.session_date >= v_today
       and cs.status = 'scheduled'
       and b.status in ('confirmed', 'pending_payment')
  ) then
    raise exception 'class_has_bookings';
  end if;

  update public.classes set is_active = false where id = p_class_id;

  for v_sess in
    select id from public.class_sessions
     where class_id = p_class_id
       and session_date >= v_today
       and status = 'scheduled'
     order by starts_at
  loop
    v_n := v_n + private.cancel_session_internal(v_sess.id, 'Class discontinued', (select auth.uid()));
  end loop;

  return v_n;
end $$;

create or replace function public.save_attendance(p_session_id uuid, p_records jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0; v_uid uuid := (select auth.uid());
begin
  if not (private.is_admin() or private.teacher_owns_session(p_session_id)) then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_typeof(p_records) <> 'array' then raise exception 'invalid_input'; end if;
  for r in select x.child_id, x.status from jsonb_to_recordset(p_records) as x(child_id uuid, status public.attendance_status) loop
    if not exists (select 1 from public.class_bookings where class_session_id = p_session_id and child_id = r.child_id and status = 'confirmed') then
      raise exception 'child_not_found' using errcode = 'P0002';
    end if;
    insert into public.attendance (class_session_id, child_id, booking_id, status, marked_by)
    values (p_session_id, r.child_id,
            (select id from public.class_bookings where class_session_id = p_session_id and child_id = r.child_id and status = 'confirmed'),
            r.status, v_uid)
    on conflict (class_session_id, child_id) do update set status = excluded.status, marked_by = excluded.marked_by, marked_at = now();
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create or replace function public.admin_mark_enrolled(p_child_id uuid, p_note text default null)
returns public.children language plpgsql security definer set search_path = '' as $$
declare c public.children;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.children set enrolled_at = coalesce(enrolled_at, now()) where id = p_child_id returning * into c;
  if not found then raise exception 'child_not_found' using errcode = 'P0002'; end if;
  insert into public.audit_log (actor_id, action, entity, entity_id, details)
  values ((select auth.uid()), 'child.mark_enrolled', 'child', p_child_id::text, jsonb_build_object('note', p_note));
  return c;
end $$;

create or replace function public.admin_create_family(p_parent_name text, p_email text default null, p_phone text default null)
returns public.families language plpgsql security definer set search_path = '' as $$
declare f public.families;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(btrim(p_parent_name), '') = '' then raise exception 'invalid_input'; end if;
  insert into public.families (parent_name, email, phone) values (btrim(p_parent_name), nullif(btrim(p_email), ''), nullif(btrim(p_phone), ''))
  returning * into f;
  return f;
end $$;

-- ============================================================================
-- 7. Messaging / notifications / device RPCs and triggers
-- ============================================================================

-- Gives every family that owns a school term a parent<->teacher conversation with each teacher
-- who teaches an active class of that term (a family-only call when p_family is given).
create or replace function private.ensure_term_teacher_chats(p_school_term uuid, p_family uuid default null, p_actor uuid default null)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  insert into public.conversations (kind, family_id, teacher_id, created_by)
  select distinct 'parent_teacher'::public.conversation_kind, tm.family_id, c.teacher_id, p_actor
    from public.terms tm
    join public.classes c on c.school_term_id = tm.school_term_id and c.is_active
   where tm.school_term_id = p_school_term
     and (p_family is null or tm.family_id = p_family)
  on conflict (family_id, teacher_id) where kind = 'parent_teacher' do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function private.ensure_conversation(
  p_kind public.conversation_kind, p_family uuid, p_teacher uuid, p_actor uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  select c.id into v_id from public.conversations c
   where c.kind = p_kind and c.family_id is not distinct from p_family and c.teacher_id is not distinct from p_teacher;
  if v_id is not null then return v_id; end if;
  begin
    insert into public.conversations (kind, family_id, teacher_id, created_by) values (p_kind, p_family, p_teacher, p_actor) returning id into v_id;
  exception when unique_violation then
    select c.id into v_id from public.conversations c
     where c.kind = p_kind and c.family_id is not distinct from p_family and c.teacher_id is not distinct from p_teacher;
  end;
  return v_id;
end $$;

create or replace function public.start_conversation(p_kind public.conversation_kind, p_family_id uuid default null, p_teacher_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_admin boolean := private.is_admin();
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
    return private.ensure_conversation(p_kind, p_family_id, p_teacher_id, v_uid);
  else
    if p_teacher_id is null or not (v_admin or p_teacher_id = private.my_teacher_id()) then raise exception 'forbidden' using errcode = '42501'; end if;
    return private.ensure_conversation(p_kind, null, p_teacher_id, v_uid);
  end if;
end $$;

create or replace function public.send_message(p_conversation_id uuid, p_body text, p_is_reminder boolean default false)
returns public.messages language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid()); v_c public.conversations; v_msg public.messages;
  v_party public.participant_kind; v_role public.message_sender_role; v_name text;
  v_body text := btrim(coalesce(p_body, ''));
  v_biz text := coalesce(private.setting('business')->>'name', 'Fairybread & Fractions');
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

create or replace function public.get_conversations()
returns table (id uuid, kind public.conversation_kind, family_id uuid, teacher_id uuid, family_name text, teacher_name text,
               last_message_preview text, last_message_at timestamptz, unread_count bigint)
language sql stable security definer set search_path = '' as $$
  select c.id, c.kind, c.family_id, c.teacher_id, f.parent_name, t.name, c.last_message_preview, c.last_message_at,
         case when me.party is null then 0::bigint else (
           select count(*) from public.messages m
            where m.conversation_id = c.id
              and m.created_at > coalesce((select cr.last_read_at from public.conversation_reads cr
                                            where cr.conversation_id = c.id and cr.party = me.party), '-infinity'::timestamptz)
              and m.sender_role <> me.sender) end
  from public.conversations c
  left join public.families f on f.id = c.family_id
  left join public.teachers t on t.id = c.teacher_id
  cross join lateral (select
      case when private.is_admin() and c.kind in ('parent_staff','teacher_staff') then 'staff'::public.participant_kind
           when private.my_family_id() is not null and c.family_id = private.my_family_id() then 'family'::public.participant_kind
           when private.my_teacher_id() is not null and c.teacher_id = private.my_teacher_id() then 'teacher'::public.participant_kind end as party,
      case when private.is_admin() and c.kind in ('parent_staff','teacher_staff') then 'admin'::public.message_sender_role
           when private.my_family_id() is not null and c.family_id = private.my_family_id() then 'parent'::public.message_sender_role
           when private.my_teacher_id() is not null and c.teacher_id = private.my_teacher_id() then 'teacher'::public.message_sender_role end as sender) me
  where
    -- Admin: only parent_staff and teacher_staff (not private parent_teacher conversations)
    (private.is_admin() and c.kind in ('parent_staff', 'teacher_staff'))
    -- Parent: their own family conversations (all kinds)
    or (private.my_family_id() is not null and c.family_id = private.my_family_id())
    -- Teacher: their own teacher conversations (all kinds)
    or (private.my_teacher_id() is not null and c.teacher_id = private.my_teacher_id())
  order by c.last_message_at desc nulls last
$$;

create or replace function public.mark_conversation_read(p_conversation_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_c public.conversations; v_party public.participant_kind;
begin
  select * into v_c from public.conversations where id = p_conversation_id;
  if not found then raise exception 'conversation_not_found'; end if;
  if private.is_admin() and v_c.kind in ('parent_staff','teacher_staff') then v_party := 'staff';
  elsif v_c.teacher_id is not null and v_c.teacher_id = private.my_teacher_id() then v_party := 'teacher';
  elsif v_c.family_id is not null and private.is_family_member(v_c.family_id) then v_party := 'family';
  else return; end if;
  insert into public.conversation_reads (conversation_id, party, last_read_at) values (p_conversation_id, v_party, now())
  on conflict (conversation_id, party) do update set last_read_at = now();
end $$;

create or replace function public.mark_all_notifications_read() returns int
language sql security definer set search_path = '' as $$
  with u as (update public.notifications set read_at = now()
              where recipient_id = (select auth.uid()) and read_at is null returning 1)
  select count(*)::int from u
$$;

create or replace function public.register_device(p_token text, p_platform public.device_platform,
                                                  p_app_version text default null, p_locale text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  insert into public.user_devices (profile_id, fcm_token, platform, app_version, locale)
  values ((select auth.uid()), p_token, p_platform, p_app_version, p_locale)
  on conflict (fcm_token) do update
     set profile_id = excluded.profile_id, platform = excluded.platform, app_version = excluded.app_version,
         locale = excluded.locale, last_seen_at = now(), disabled_at = null;
end $$;

create or replace function public.unregister_device(p_token text) returns void
language sql security definer set search_path = '' as $$
  delete from public.user_devices where fcm_token = p_token and profile_id = (select auth.uid())
$$;

create or replace function public.admin_dashboard_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_today date := private.local_today(); v_label text := private.setting('business')->>'current_term_label';
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'active_students', (select count(distinct c.id) from public.children c
                         join public.terms t on t.family_id = c.family_id and t.start_date <= v_today and t.end_date > v_today
                        where c.enrolled_at is not null and c.archived_at is null),
    'upcoming_assessments', (select count(*) from public.assessments where status = 'scheduled' and scheduled_date >= v_today),
    'classes_today',        (select count(*) from public.class_sessions where session_date = v_today and status = 'scheduled'),
    'pending_payments',     (select count(*) from public.payments where status = 'pending'),
    'reports_due',          (select count(distinct b.child_id) from public.class_bookings b
                              join public.class_sessions s on s.id = b.class_session_id
                             where b.status = 'confirmed' and s.session_date >= v_today - 70
                               and not exists (select 1 from public.student_reports r
                                                where r.child_id = b.child_id and r.term_label = v_label and r.status = 'published')),
    'revenue_this_month_cents', (select coalesce(sum(total_cents), 0) from public.payments
                                  where status = 'paid' and date_trunc('month', created_at) = date_trunc('month', now())),
    'weekly_attendance', (select coalesce(jsonb_agg(jsonb_build_object('week', w.wk, 'rate', w.rate) order by w.wk), '[]'::jsonb)
                            from (select date_trunc('week', s.session_date)::date as wk,
                                         round(100.0 * count(*) filter (where a.status in ('present','late')) / nullif(count(*), 0)) as rate
                                    from public.attendance a join public.class_sessions s on s.id = a.class_session_id
                                   where s.session_date >= v_today - 84 group by 1) w)
  );
end $$;

-- ── Triggers ─────────────────────────────────────────────────────────────────
create or replace function private.on_report_published() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_family uuid; v_child text; v_teacher text;
begin
  if new.status = 'published' and (tg_op = 'INSERT' or old.status is distinct from 'published') then
    new.published_at := coalesce(new.published_at, now());
    select family_id, given_name into v_family, v_child from public.children where id = new.child_id;
    select name into v_teacher from public.teachers where id = new.teacher_id;
    perform private.notify_family(v_family, 'report_ready', 'New report available',
      format('%s''s progress report from %s is ready to view.', v_child, v_teacher),
      '/parent/reports', jsonb_build_object('report_id', new.id, 'child_id', new.child_id), 'report:' || new.id);
  end if;
  return new;
end $$;
create trigger student_reports_published before insert or update on public.student_reports
  for each row execute function private.on_report_published();

create or replace function private.on_class_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.day_of_week, new.start_time, new.duration_minutes, new.capacity, new.is_active, new.school_term_id)
     is distinct from (old.day_of_week, old.start_time, old.duration_minutes, old.capacity, old.is_active, old.school_term_id) then
    -- only drop sessions nobody has any claim on (no bookings ever, no paid/pending single-class purchase)
    delete from public.class_sessions cs
     where cs.class_id = new.id and cs.session_date >= private.local_today() and cs.booked_count = 0 and cs.status = 'scheduled'
       and not exists (select 1 from public.class_bookings b where b.class_session_id = cs.id)
       and not exists (select 1 from public.individual_class_purchases ip where ip.class_session_id = cs.id)
       and not exists (select 1 from public.payments p where p.class_session_id = cs.id and p.status = 'pending');
    update public.class_sessions set capacity = new.capacity
     where class_id = new.id and session_date >= private.local_today() and status = 'scheduled';
    if new.is_active then perform private.generate_class_sessions(); end if;
  end if;
  if new.is_active and (new.teacher_id, new.school_term_id, new.is_active)
       is distinct from (old.teacher_id, old.school_term_id, old.is_active) then
    perform private.ensure_term_teacher_chats(new.school_term_id);
  end if;
  return new;
end $$;
create trigger classes_after_update after update on public.classes
  for each row execute function private.on_class_changed();

create or replace function private.on_class_created() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_active then
    perform private.generate_class_sessions();
    perform private.ensure_term_teacher_chats(new.school_term_id);
  end if;
  return new;
end $$;
create trigger classes_after_insert after insert on public.classes
  for each row execute function private.on_class_created();

-- ============================================================================
-- 8. Scheduled-job functions
-- ============================================================================

create or replace function private.generate_class_sessions(p_weeks_ahead int default null) returns int
language plpgsql security definer set search_path = '' as $$
-- Every class belongs to a school term, so sessions are generated for that term's window only
-- (from today, or the term start if it is still in the future). p_weeks_ahead is kept for API
-- compatibility and is no longer used.
declare
  v_tz    text := coalesce(private.setting('business')->>'timezone', 'Australia/Sydney');
  v_today date := private.local_today();
  v_n     int;
begin
  insert into public.class_sessions (class_id, session_date, starts_at, ends_at, capacity)
  select c.id, d.day,
         (d.day + c.start_time) at time zone v_tz,
         ((d.day + c.start_time) at time zone v_tz) + make_interval(mins => c.duration_minutes),
         c.capacity
    from public.classes c
    join public.school_terms st on st.id = c.school_term_id
    cross join lateral (
      select greatest(st.start_date, v_today) + g.n as day
        from generate_series(0, st.end_date - greatest(st.start_date, v_today) - 1) as g(n)
    ) d
   where c.is_active
     and extract(isodow from d.day) = c.day_of_week
     and not exists (select 1 from public.closures z where z.closure_date = d.day)
  on conflict (class_id, session_date) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function private.get_or_create_staff_thread(p_family uuid) returns uuid
language sql security definer set search_path = '' as $$
  select private.ensure_conversation('parent_staff', p_family, null, null)
$$;

create or replace function private.send_term_expiry_reminders() returns int
language plpgsql security definer set search_path = '' as $$
declare
  r record; v_today date := private.local_today(); v_n int := 0; v_conv uuid; v_body text;
  v_weeks int := (private.setting('term_rules')->>'expiry_warning_weeks')::int;
  v_biz text := coalesce(private.setting('business')->>'name', 'Fairybread & Fractions');
begin
  for r in select t.id, t.family_id, t.end_date from public.terms t
            where t.start_date <= v_today and t.end_date > v_today and t.end_date <= v_today + v_weeks * 7
              and not exists (select 1 from public.term_reminders_sent s where s.term_id = t.id)
              and not exists (select 1 from public.terms n where n.family_id = t.family_id and n.start_date >= t.end_date)
  loop
    insert into public.term_reminders_sent (term_id) values (r.id) on conflict do nothing;
    v_body := format('Your term ends on %s. Purchase the next term to keep all classes unlocked for your children.',
                     to_char(r.end_date - 1, 'FMDD FMMonth YYYY'));
    perform private.notify_family(r.family_id, 'term_expiring', 'Your term is ending soon', v_body, '/parent/payments',
                                  jsonb_build_object('term_id', r.id), 'term_expiring:' || r.id);
    v_conv := private.get_or_create_staff_thread(r.family_id);
    insert into public.messages (conversation_id, sender_role, sender_name, body, is_reminder) values (v_conv, 'system', v_biz, v_body, true);
    update public.conversations set last_message_at = now(), last_message_preview = left(v_body, 140) where id = v_conv;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create or replace function private.send_session_reminders() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0;
begin
  for r in select b.id as booking_id, b.family_id, s.id as session_id, s.starts_at, pr.name as subject, ch.given_name
             from public.class_bookings b
             join public.class_sessions s on s.id = b.class_session_id
             join public.classes c on c.id = s.class_id
             join public.programs pr on pr.id = c.program_id
             join public.children ch on ch.id = b.child_id
            where b.status = 'confirmed' and s.status = 'scheduled'
              and s.starts_at > now() and s.starts_at <= now() + interval '24 hours'
              and b.created_at < s.starts_at - interval '24 hours'
  loop
    perform private.notify_family(r.family_id, 'session_reminder', 'Class reminder',
      format('%s has %s on %s.', r.given_name, r.subject, private.fmt_ts(r.starts_at)),
      '/parent/bookings', jsonb_build_object('booking_id', r.booking_id, 'session_id', r.session_id),
      'session_reminder:' || r.booking_id);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create or replace function private.refresh_term_statuses() returns void
language sql security definer set search_path = '' as $$
  update public.terms set status = (case when end_date <= private.local_today() then 'expired'
                                         when start_date > private.local_today() then 'scheduled'
                                         else 'active' end)::public.term_status
   where status <> (case when end_date <= private.local_today() then 'expired'
                         when start_date > private.local_today() then 'scheduled'
                         else 'active' end)::public.term_status
$$;

create or replace function private.prune_devices() returns void
language sql security definer set search_path = '' as $$
  delete from public.user_devices where last_seen_at < now() - interval '90 days' or disabled_at < now() - interval '30 days'
$$;

-- Admin: (re)generate sessions now. Term bounds are applied inside generate_class_sessions().
create or replace function public.generate_sessions_for_class(p_class_id uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.generate_class_sessions(70);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Purge never-verified sign-ups (and their empty family) after 7 days.
create or replace function private.purge_unverified_users(p_older_than interval default interval '7 days') returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0;
begin
  for r in
    select u.id from auth.users u
     where u.email_confirmed_at is null
       and u.created_at < now() - p_older_than
       and not exists (select 1 from public.profiles p where p.id = u.id and p.role <> 'parent')
  loop
    begin
      delete from public.families f
       where f.id in (select fm.family_id from public.family_members fm where fm.profile_id = r.id)
         and not exists (select 1 from public.children c where c.family_id = f.id)
         and not exists (select 1 from public.terms t where t.family_id = f.id)
         and not exists (select 1 from public.payments p where p.family_id = f.id)
         and not exists (select 1 from public.shop_orders o where o.family_id = f.id);
      delete from auth.users where id = r.id;
      v_n := v_n + 1;
    exception when others then
      continue;
    end;
  end loop;
  return v_n;
end $$;
revoke execute on function private.purge_unverified_users(interval) from public, anon, authenticated;

-- ============================================================================
-- 9. Shop functions
-- ============================================================================

-- ── Functions ─────────────────────────────────────────────────────────────────
create or replace function public.check_rate_limit(p_bucket text, p_key text, p_max int, p_window_seconds int)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  select count(*) into v_n from public.rate_limit_hits
   where bucket = p_bucket and key = p_key and created_at > now() - make_interval(secs => p_window_seconds);
  if v_n >= p_max then return false; end if;
  insert into public.rate_limit_hits (bucket, key) values (p_bucket, p_key);
  return true;
end $$;

create or replace function public.get_shop_products()
returns table (id uuid, category text, title text, description text, details text,
               price_cents int, image_path text, status text, sort_order int)
language sql stable security definer set search_path = '' as $$
  select p.id, p.category, p.title, p.description, p.details, p.price_cents, p.image_path, p.status, p.sort_order
    from public.shop_products p
   where p.is_active
   order by p.sort_order, p.title
$$;

create or replace function private.release_shop_stock(p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare i record;
begin
  if (select stock_released from public.shop_orders where id = p_order) then return; end if;
  for i in select product_id, quantity from public.shop_order_items
            where order_id = p_order and product_id is not null order by product_id loop
    update public.shop_products set stock_quantity = stock_quantity + i.quantity where id = i.product_id;
  end loop;
  update public.shop_orders set stock_released = true where id = p_order;
end $$;

create or replace function private.create_shop_order(
  p_id uuid, p_source public.shop_order_source, p_family uuid, p_actor uuid, p_customer_name text,
  p_items jsonb, p_method public.shop_payment_method, p_delivery jsonb,
  p_receipt_path text, p_receipt_filename text, p_ip_hash text
) returns public.shop_orders
language plpgsql security definer set search_path = '' as $$
declare
  v_cfg       jsonb := coalesce(private.setting('shop'), '{}'::jsonb);
  v_max_qty   int   := coalesce((v_cfg->>'max_qty_per_line')::int, 20);
  v_max_lines int   := coalesce((v_cfg->>'max_lines')::int, 30);
  v_ship      int   := coalesce((v_cfg->>'shipping_cents')::int, 0);
  v_name      text  := btrim(coalesce(p_delivery->>'name', ''));
  v_addr      text  := btrim(coalesce(p_delivery->>'address', ''));
  v_phone     text  := btrim(coalesce(p_delivery->>'phone', ''));
  v_email     text  := nullif(btrim(coalesce(p_delivery->>'email', '')), '');
  v_ex        public.shop_orders;
  v_order     public.shop_orders;
  v_norm      jsonb;
  r           record;
  v_subtotal  bigint := 0;
  v_lines     int := 0;
begin
  select * into v_ex from public.shop_orders where id = p_id;
  if found then
    if v_ex.source <> p_source or v_ex.family_id is distinct from p_family then raise exception 'forbidden' using errcode = '42501'; end if;
    return v_ex;
  end if;

  if coalesce(jsonb_typeof(p_items), '') <> 'array' then raise exception 'invalid_input'; end if;
  if jsonb_array_length(p_items) not between 1 and v_max_lines then raise exception 'invalid_input'; end if;
  if v_name = '' or char_length(v_name) > 120 or v_addr = '' or char_length(v_addr) > 500
     or char_length(v_phone) not between 5 and 40 then raise exception 'invalid_input'; end if;
  if v_email is not null and v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid_input'; end if;
  if p_source = 'guest' and v_email is null then raise exception 'invalid_input'; end if;

  if p_method = 'cod'     and not coalesce((v_cfg->>'cod_enabled')::boolean,     true) then raise exception 'payment_method_disabled'; end if;
  if p_method = 'advance' and not coalesce((v_cfg->>'advance_enabled')::boolean, true) then raise exception 'payment_method_disabled'; end if;
  if p_method = 'advance' and p_receipt_path is null then raise exception 'proof_missing'; end if;

  select jsonb_agg(jsonb_build_object('product_id', x.pid, 'qty', x.q)) into v_norm
    from (select (e->>'product_id')::uuid as pid, sum((e->>'quantity')::int) as q
            from jsonb_array_elements(p_items) e group by 1) x;

  for r in
    select p.id, p.price_cents, p.stock_quantity, p.is_active, x.qty
      from jsonb_to_recordset(v_norm) as x(product_id uuid, qty int)
      join public.shop_products p on p.id = x.product_id
     order by p.id for update of p
  loop
    if not r.is_active or r.stock_quantity < r.qty then raise exception 'out_of_stock'; end if;
    if r.qty > v_max_qty then raise exception 'invalid_input'; end if;
    v_subtotal := v_subtotal + r.price_cents::bigint * r.qty;
    v_lines := v_lines + 1;
  end loop;
  if v_lines = 0 or v_lines <> jsonb_array_length(v_norm) then raise exception 'product_unavailable'; end if;
  if v_subtotal > 10000000 then raise exception 'invalid_input'; end if;

  insert into public.shop_orders
    (id, source, family_id, placed_by, customer_name, status, payment_method, payment_status,
     subtotal_cents, shipping_cents, receipt_path, receipt_filename, receipt_uploaded_at,
     delivery_name, delivery_address, delivery_phone, delivery_email, guest_ip_hash)
  values
    (p_id, p_source, p_family, p_actor, coalesce(nullif(btrim(p_customer_name), ''), v_name), 'Pending', p_method,
     (case when p_method = 'advance' then 'pending_verification' else 'unpaid' end)::public.shop_payment_status,
     v_subtotal::int, v_ship,
     case when p_method = 'advance' then p_receipt_path end,
     case when p_method = 'advance' then p_receipt_filename end,
     case when p_method = 'advance' then now() end,
     v_name, v_addr, v_phone, v_email, p_ip_hash)
  returning * into v_order;

  insert into public.shop_order_items (order_id, product_id, title, unit_price_cents, quantity)
  select v_order.id, p.id, p.title, p.price_cents, x.qty
    from jsonb_to_recordset(v_norm) as x(product_id uuid, qty int)
    join public.shop_products p on p.id = x.product_id;

  update public.shop_products p set stock_quantity = p.stock_quantity - x.qty
    from jsonb_to_recordset(v_norm) as x(product_id uuid, qty int)
   where p.id = x.product_id;

  perform private.notify_admins('shop_order_received', 'New shop order',
    format('%s placed order %s ($%s, %s).', v_order.customer_name, v_order.order_number,
           to_char(v_order.total_cents / 100.0, 'FM999990.00'),
           case when p_method = 'advance' then 'bank transfer — verify payment' else 'cash on delivery' end),
    '/admin/orders', jsonb_build_object('order_id', v_order.id, 'source', p_source));
  return v_order;
end $$;

create or replace function public.place_portal_order(
  p_id uuid, p_items jsonb, p_method public.shop_payment_method, p_delivery jsonb,
  p_receipt_path text default null, p_receipt_filename text default null
) returns public.shop_orders language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_fam uuid := private.my_family_id(); v_name text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if v_fam is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_method = 'advance' and (
       p_receipt_path is null or p_receipt_path not like (v_fam::text || '/' || p_id::text || '/%')
       or not exists (select 1 from storage.objects o where o.bucket_id = 'shop-receipts' and o.name = p_receipt_path)) then
    raise exception 'proof_missing';
  end if;
  select parent_name into v_name from public.families where id = v_fam;
  return private.create_shop_order(p_id, 'portal', v_fam, v_uid, v_name, p_items, p_method, p_delivery,
                                   p_receipt_path, p_receipt_filename, null);
end $$;

create or replace function public.place_guest_order(
  p_id uuid, p_items jsonb, p_method public.shop_payment_method, p_delivery jsonb,
  p_receipt_path text, p_receipt_filename text, p_ip_hash text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_cfg jsonb := coalesce(private.setting('shop'), '{}'::jsonb); v_o public.shop_orders;
begin
  if not coalesce((v_cfg->>'guest_checkout_enabled')::boolean, true) then raise exception 'guest_checkout_disabled'; end if;
  if coalesce(p_ip_hash, '') = '' then raise exception 'invalid_input'; end if;
  if (select count(*) from public.shop_orders where guest_ip_hash = p_ip_hash and created_at > now() - interval '1 hour')
       >= coalesce((v_cfg->>'guest_orders_per_ip_hour')::int, 5) then
    raise exception 'rate_limited';
  end if;
  if p_method = 'advance' and (
       p_receipt_path is null or p_receipt_path not like ('guest/' || p_id::text || '/%')
       or not exists (select 1 from storage.objects o where o.bucket_id = 'shop-receipts' and o.name = p_receipt_path)) then
    raise exception 'proof_missing';
  end if;
  v_o := private.create_shop_order(p_id, 'guest', null, null, null, p_items, p_method, p_delivery,
                                   p_receipt_path, p_receipt_filename, p_ip_hash);
  return jsonb_build_object('id', v_o.id, 'order_number', v_o.order_number, 'total_cents', v_o.total_cents,
                            'status', v_o.status, 'payment_status', v_o.payment_status, 'created_at', v_o.created_at);
end $$;

create or replace function public.verify_shop_order(p_order_id uuid, p_action text, p_note text default null)
returns public.shop_orders language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); o public.shop_orders;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_action not in ('approve', 'reject') then raise exception 'invalid_action'; end if;
  select * into o from public.shop_orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if o.payment_method <> 'advance' or o.payment_status <> 'pending_verification' or o.status = 'Cancelled' then
    raise exception 'payment_not_pending';
  end if;
  if p_action = 'approve' then
    update public.shop_orders
       set payment_status = 'paid',
           status = case when status = 'Pending' then 'Processing'::public.shop_order_status else status end,
           reviewed_by = v_uid, reviewed_at = now(), review_note = p_note
     where id = o.id returning * into o;
    if o.family_id is not null then
      perform private.notify_family(o.family_id, 'shop_payment_approved', 'Order payment verified',
        format('Payment for order %s was verified. We''re preparing your items.', o.order_number),
        '/parent/orders', jsonb_build_object('order_id', o.id));
    end if;
  else
    update public.shop_orders
       set payment_status = 'unpaid', status = 'Pending',
           reviewed_by = v_uid, reviewed_at = now(), review_note = p_note
     where id = o.id returning * into o;
    if o.family_id is not null then
      perform private.notify_family(o.family_id, 'shop_payment_rejected', 'Order payment could not be verified',
        coalesce(nullif(btrim(p_note), ''), format('We couldn''t verify the payment for order %s. Please contact us.', o.order_number)),
        '/parent/orders', jsonb_build_object('order_id', o.id));
    end if;
  end if;
  insert into public.audit_log (actor_id, action, entity, entity_id, details)
  values (v_uid, 'shop_order.' || p_action, 'shop_order', o.id::text, jsonb_build_object('note', p_note, 'total_cents', o.total_cents, 'source', o.source));
  return o;
end $$;

create or replace function public.admin_update_shop_order_status(p_order_id uuid, p_status public.shop_order_status, p_note text default null)
returns public.shop_orders language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); o public.shop_orders; v_ok boolean;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into o from public.shop_orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  v_ok := (o.status = 'Pending'    and p_status in ('Processing', 'Cancelled'))
       or (o.status = 'Processing' and p_status in ('Shipped', 'Cancelled'))
       or (o.status = 'Shipped'    and p_status = 'Delivered');
  if not v_ok then raise exception 'invalid_transition'; end if;
  if p_status = 'Processing' and o.payment_method = 'advance' and o.payment_status <> 'paid' then raise exception 'payment_required'; end if;
  if p_status = 'Cancelled' then
    perform private.release_shop_stock(o.id);
    update public.shop_orders
       set status = 'Cancelled',
           payment_status = (case when payment_status = 'paid' then 'refunded' else 'unpaid' end)::public.shop_payment_status,
           review_note = coalesce(p_note, review_note)
     where id = o.id returning * into o;
  else
    update public.shop_orders
       set status = p_status,
           payment_status = case when p_status = 'Delivered' and payment_method = 'cod'
                                 then 'paid'::public.shop_payment_status else payment_status end
     where id = o.id returning * into o;
  end if;
  if o.family_id is not null and p_status in ('Shipped', 'Delivered', 'Cancelled') then
    perform private.notify_family(o.family_id, 'shop_order_update',
      case p_status when 'Shipped' then 'Your order is on its way' when 'Delivered' then 'Order delivered' else 'Order cancelled' end,
      format('Order %s is now %s.', o.order_number, lower(p_status::text)),
      '/parent/orders', jsonb_build_object('order_id', o.id, 'status', p_status));
  end if;
  insert into public.audit_log (actor_id, action, entity, entity_id, details)
  values (v_uid, 'shop_order.status', 'shop_order', o.id::text, jsonb_build_object('status', p_status, 'note', p_note));
  return o;
end $$;

create or replace function public.admin_shop_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'total_orders',         (select count(*) from public.shop_orders),
    'pending_verification', (select count(*) from public.shop_orders where payment_status = 'pending_verification'),
    'revenue_cents',        (select coalesce(sum(total_cents), 0) from public.shop_orders where payment_status = 'paid'),
    'low_stock_products',   (select count(*) from public.shop_products where is_active and stock_quantity <= low_stock_threshold));
end $$;

create or replace function private.cancel_stale_advance_orders() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0; v_days int := coalesce((private.setting('shop')->>'advance_hold_days')::int, 3);
begin
  for r in select id, family_id, order_number from public.shop_orders
            where payment_method = 'advance' and payment_status = 'unpaid' and status = 'Pending'
              and coalesce(reviewed_at, created_at) < now() - make_interval(days => v_days)
            order by id for update loop
    perform private.release_shop_stock(r.id);
    update public.shop_orders set status = 'Cancelled' where id = r.id;
    if r.family_id is not null then
      perform private.notify_family(r.family_id, 'shop_order_update', 'Order cancelled',
        format('Order %s was cancelled because payment was not completed.', r.order_number),
        '/parent/orders', jsonb_build_object('order_id', r.id));
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- ============================================================================
-- 10. Staff invite, school terms, assessments
-- ============================================================================

-- Replaces the missing admin-invite-user Edge Function.
-- Creates an auth user + profile + teacher row entirely inside the DB.
-- Only callable by admins (security definer, checks private.is_admin()).

create or replace function public.admin_invite_staff(
  p_email     text,
  p_full_name text,
  p_role      public.user_role,   -- 'teacher' | 'admin'
  p_subjects  text[]  default '{}',
  p_color     text    default 'pink',
  p_password  text    default null  -- optional; if null a random one is set (user must reset)
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid    uuid := gen_random_uuid();
  v_pwd    text := coalesce(p_password, extensions.encode(extensions.gen_random_bytes(18), 'base64'));
  v_fam    uuid;
  v_tid    uuid;
begin
  if not private.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  p_email := lower(btrim(p_email));
  if p_email = '' or p_email not like '%@%' then
    raise exception 'invalid_input';
  end if;
  if btrim(p_full_name) = '' then
    raise exception 'invalid_input';
  end if;
  if p_role not in ('teacher', 'admin') then
    raise exception 'invalid_input';
  end if;

  -- Create the auth user (email pre-confirmed so they can log in immediately)
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change
  ) values (
    '00000000-0000-0000-0000-000000000000',
    v_uid, 'authenticated', 'authenticated',
    p_email,
    extensions.crypt(v_pwd, extensions.gen_salt('bf')),
    now(),
    jsonb_build_object('provider', 'email', 'providers', '["email"]'::jsonb, 'role', p_role::text),
    jsonb_build_object(
      'first_name', split_part(btrim(p_full_name), ' ', 1),
      'last_name',  nullif(btrim(substring(btrim(p_full_name) from position(' ' in btrim(p_full_name)) + 1)), '')
    ),
    now(), now(), '', '', '', ''
  );

  insert into auth.identities (
    id, user_id, provider_id, provider, identity_data,
    last_sign_in_at, created_at, updated_at
  ) values (
    gen_random_uuid(), v_uid, v_uid::text, 'email',
    jsonb_build_object('sub', v_uid::text, 'email', p_email, 'email_verified', true),
    now(), now(), now()
  );

  -- The on_auth_user_created trigger fires and creates a profile (role=parent) + family.
  -- Promote the profile and remove the auto-created family.
  select family_id into v_fam
    from public.family_members where profile_id = v_uid;

  delete from public.families where id = v_fam;

  update public.profiles
     set role = p_role, full_name = btrim(p_full_name)
   where id = v_uid;

  -- Create the teacher row
  insert into public.teachers (profile_id, name, subjects, color)
  values (v_uid, btrim(p_full_name), p_subjects, p_color)
  returning id into v_tid;

  return jsonb_build_object(
    'user_id',    v_uid,
    'teacher_id', v_tid,
    'email',      p_email,
    'temp_password', v_pwd
  );
end $$;

-- ── Admin: create school term ─────────────────────────────────────────────────
create or replace function public.admin_create_school_term(
  p_label      text,
  p_start_date date,
  p_end_date   date default null          -- optional; a term is always exactly 10 weeks (start + 70 days)
) returns public.school_terms language plpgsql security definer set search_path = '' as $$
declare v_t public.school_terms; v_end date;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(btrim(p_label), '') = '' or p_start_date is null then raise exception 'invalid_input'; end if;
  v_end := p_start_date + 70;
  if p_end_date is not null and p_end_date <> v_end then raise exception 'invalid_term_length'; end if;
  begin
    insert into public.school_terms (label, start_date, end_date, created_by)
    values (btrim(p_label), p_start_date, v_end, (select auth.uid()))
    returning * into v_t;
  exception
    when exclusion_violation then raise exception 'term_overlap';
    when unique_violation    then raise exception 'term_label_exists';
  end;
  -- Sync current_term_label in business settings
  update public.app_settings
     set value = jsonb_set(value, '{current_term_label}', to_jsonb(btrim(p_label)))
   where key = 'business';
  return v_t;
end $$;

-- ── Admin: create term assessment (for enrolled students) ─────────────────────
create or replace function public.admin_create_term_assessment(
  p_child_id      uuid,
  p_teacher_id    uuid,
  p_date          date,
  p_time          time,
  p_school_term_id uuid default null
) returns public.assessments language plpgsql security definer set search_path = '' as $$
declare
  v_child  public.children;
  v_a      public.assessments;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into v_child from public.children where id = p_child_id;
  if not found then raise exception 'child_not_found' using errcode = 'P0002'; end if;
  if v_child.enrolled_at is null then raise exception 'child_not_enrolled'; end if;
  insert into public.assessments
    (family_id, child_id, teacher_id, class_id, scheduled_date, scheduled_time, status, created_by)
  values
    (v_child.family_id, p_child_id, p_teacher_id, null, p_date, p_time, 'scheduled',
     (select auth.uid()))
  returning * into v_a;
  return v_a;
end $$;

-- Replace the explicit child+teacher selection for term assessments with a
-- subject-based flow: admin picks a subject (program), date and time.
-- The RPC resolves the teacher from the active class for that program,
-- creates one assessment per enrolled child in that subject, and notifies
-- the teacher and each family.

create or replace function public.admin_create_subject_assessments(
  p_program_id  uuid,
  p_date        date,
  p_time        time
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid       uuid := (select auth.uid());
  v_program   public.programs;
  v_class     public.classes;
  v_teacher   public.teachers;
  v_child     record;
  v_a         public.assessments;
  v_count     int := 0;
  v_ids       uuid[] := '{}';
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_date is null or p_time is null then raise exception 'invalid_input'; end if;
  if p_date < private.local_today() then raise exception 'invalid_input'; end if;

  -- Resolve program
  select * into v_program from public.programs where id = p_program_id;
  if not found then raise exception 'invalid_input'; end if;

  -- Resolve the active class for this program (most recently created active one)
  select * into v_class
    from public.classes
   where program_id = p_program_id and is_active = true
   order by created_at desc
   limit 1;
  if not found then raise exception 'no_class_for_subject'; end if;

  -- Resolve the teacher
  select * into v_teacher from public.teachers where id = v_class.teacher_id;
  if not found then raise exception 'invalid_input'; end if;

  -- Create one assessment per enrolled child booked into this subject's class
  for v_child in
    select distinct ch.id as child_id, ch.family_id, ch.given_name, ch.name as child_name
      from public.class_bookings b
      join public.class_sessions s  on s.id  = b.class_session_id
      join public.children ch       on ch.id = b.child_id
     where s.class_id = v_class.id
       and b.status   = 'confirmed'
       and ch.enrolled_at is not null
       and ch.archived_at is null
       -- skip if an assessment already exists for this child on this date
       and not exists (
         select 1 from public.assessments a2
          where a2.child_id        = ch.id
            and a2.scheduled_date  = p_date
            and a2.status not in ('cancelled')
       )
  loop
    insert into public.assessments
      (family_id, child_id, teacher_id, class_id, scheduled_date, scheduled_time, status, created_by)
    values
      (v_child.family_id, v_child.child_id, v_teacher.id, v_class.id,
       p_date, p_time, 'scheduled', v_uid)
    returning * into v_a;

    v_ids   := v_ids || v_a.id;
    v_count := v_count + 1;

    -- Notify the family
    perform private.notify_family(
      v_child.family_id,
      'assessment_confirmed',
      'Assessment scheduled',
      format('%s has a %s assessment on %s at %s.',
             v_child.given_name,
             v_program.name,
             to_char(p_date, 'FMDay FMDD FMMonth YYYY'),
             to_char(p_time, 'FMHH12:MI AM')),
      '/parent/messages',
      jsonb_build_object('assessment_id', v_a.id)
    );
  end loop;

  -- Notify the teacher once (summary)
  if v_count > 0 then
    perform private.notify_teacher(
      v_teacher.id,
      'assessment_confirmed',
      'Term assessments scheduled',
      format('%s %s assessment%s scheduled for %s at %s.',
             v_count,
             v_program.name,
             case when v_count = 1 then '' else 's' end,
             to_char(p_date, 'FMDay FMDD FMMonth YYYY'),
             to_char(p_time, 'FMHH12:MI AM')),
      '/teacher/assessments',
      jsonb_build_object('program_id', p_program_id, 'date', p_date, 'count', v_count)
    );
  end if;

  insert into public.audit_log (actor_id, action, entity, entity_id, details)
  values (v_uid, 'assessment.bulk_create', 'program', p_program_id::text,
          jsonb_build_object('date', p_date, 'time', p_time, 'teacher_id', v_teacher.id, 'count', v_count));

  return jsonb_build_object(
    'count',      v_count,
    'teacher_id', v_teacher.id,
    'teacher',    v_teacher.name,
    'program',    v_program.name,
    'ids',        v_ids
  );
end $$;

-- ============================================================================
-- 11. Row level security
-- ============================================================================

do $$
declare t text;
begin
  foreach t in array array[
    'profiles','families','family_members','teachers','programs','children','enrolments','app_settings','documents','closures',
    'classes','class_rates','class_sessions','payments','terms','term_reminders_sent','class_bookings',
    'individual_class_purchases','assessments','student_reports','attendance','conversations','conversation_reads','messages',
    'notifications','user_devices','notification_preferences','audit_log','school_terms']
  loop execute format('alter table public.%I enable row level security', t); end loop;
end $$;

-- ── Identity ──────────────────────────────────────────────────────────────────
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select private.is_admin()));
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy families_select on public.families for select to authenticated
  using (id = (select private.my_family_id()) or (select private.is_admin()));
create policy families_update on public.families for update to authenticated
  using (id = (select private.my_family_id()) or (select private.is_admin()))
  with check (id = (select private.my_family_id()) or (select private.is_admin()));
create policy families_insert_admin on public.families for insert to authenticated
  with check ((select private.is_admin()));

create policy family_members_select on public.family_members for select to authenticated
  using (profile_id = (select auth.uid()) or (select private.is_admin()));

create policy teachers_select on public.teachers for select to authenticated using (true);
create policy teachers_admin_write on public.teachers for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

create policy programs_select on public.programs for select to authenticated using (true);
create policy programs_admin_write on public.programs for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

-- ── Children / enrolment ─────────────────────────────────────────────────────
create policy children_select on public.children for select to authenticated using (
  family_id = (select private.my_family_id()) or (select private.is_admin()) or private.teacher_has_child(id));
create policy children_insert on public.children for insert to authenticated
  with check (family_id = (select private.my_family_id()) or (select private.is_admin()));
create policy children_update on public.children for update to authenticated
  using (family_id = (select private.my_family_id()) or (select private.is_admin()))
  with check (family_id = (select private.my_family_id()) or (select private.is_admin()));

create policy enrolments_select on public.enrolments for select to authenticated
  using (family_id = (select private.my_family_id()) or (select private.is_admin()));

-- ── Settings / content ───────────────────────────────────────────────────────
create policy settings_select_anon on public.app_settings for select to anon using (is_public);
create policy settings_select_auth on public.app_settings for select to authenticated using (true);
create policy settings_admin_write on public.app_settings for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

create policy documents_select on public.documents for select to anon, authenticated using (true);
create policy documents_admin_write on public.documents for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

create policy closures_select on public.closures for select to authenticated using (true);
create policy closures_admin_write on public.closures for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

-- ── Classes ───────────────────────────────────────────────────────────────────
create policy classes_select on public.classes for select to authenticated
  using (is_active or (select private.is_admin()) or teacher_id = (select private.my_teacher_id()));
create policy classes_insert on public.classes for insert to authenticated
  with check ((select private.is_admin()));
create policy classes_update on public.classes for update to authenticated
  using ((select private.is_admin()))
  with check ((select private.is_admin()));

create policy class_rates_all on public.class_rates for all to authenticated
  using ((select private.is_admin()) or exists (select 1 from public.classes c where c.id = class_id and c.teacher_id = (select private.my_teacher_id())))
  with check ((select private.is_admin()) or exists (select 1 from public.classes c where c.id = class_id and c.teacher_id = (select private.my_teacher_id())));

create policy class_sessions_select on public.class_sessions for select to authenticated using (true);

-- ── Money & terms ────────────────────────────────────────────────────────────
create policy payments_select on public.payments for select to authenticated
  using (family_id = (select private.my_family_id()) or (select private.is_admin()));
create policy terms_select on public.terms for select to authenticated
  using (family_id = (select private.my_family_id()) or (select private.is_admin()));
create policy purchases_select on public.individual_class_purchases for select to authenticated
  using (family_id = (select private.my_family_id()) or (select private.is_admin()));

create policy bookings_select on public.class_bookings for select to authenticated using (
  family_id = (select private.my_family_id()) or (select private.is_admin()) or private.teacher_owns_session(class_session_id));

-- ── Assessments / reports / attendance ───────────────────────────────────────
create policy assessments_select on public.assessments for select to authenticated using (
  family_id = (select private.my_family_id()) or (select private.is_admin()) or teacher_id = (select private.my_teacher_id()));
create policy assessments_insert on public.assessments for insert to authenticated with check (
  (select private.is_admin()) or (teacher_id = (select private.my_teacher_id()) and private.teacher_has_child(child_id)));
create policy assessments_update on public.assessments for update to authenticated
  using ((select private.is_admin()) or teacher_id = (select private.my_teacher_id()))
  with check ((select private.is_admin()) or teacher_id = (select private.my_teacher_id()));

create policy reports_select on public.student_reports for select to authenticated using (
  (select private.is_admin()) or teacher_id = (select private.my_teacher_id())
  or (status = 'published' and child_id in (select c.id from public.children c where c.family_id = (select private.my_family_id()))));
create policy reports_insert on public.student_reports for insert to authenticated with check (
  (select private.is_admin()) or (teacher_id = (select private.my_teacher_id()) and private.teacher_has_child(child_id)));
create policy reports_update on public.student_reports for update to authenticated
  using ((select private.is_admin()) or teacher_id = (select private.my_teacher_id()))
  with check ((select private.is_admin()) or (teacher_id = (select private.my_teacher_id()) and private.teacher_has_child(child_id)));

create policy attendance_select on public.attendance for select to authenticated using (
  (select private.is_admin()) or private.teacher_owns_session(class_session_id)
  or child_id in (select c.id from public.children c where c.family_id = (select private.my_family_id())));

-- ── Messaging ─────────────────────────────────────────────────────────────────
create policy conversations_select on public.conversations for select to authenticated using (
  (select private.is_admin())
  or (family_id  is not null and family_id  = (select private.my_family_id()))
  or (teacher_id is not null and teacher_id = (select private.my_teacher_id())));
create policy messages_select on public.messages for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = conversation_id));

-- ── Notifications / devices / prefs ──────────────────────────────────────────
create policy notifications_select on public.notifications for select to authenticated using (recipient_id = (select auth.uid()));
create policy notifications_update on public.notifications for update to authenticated
  using (recipient_id = (select auth.uid())) with check (recipient_id = (select auth.uid()));
create policy devices_select on public.user_devices for select to authenticated using (profile_id = (select auth.uid()));
create policy devices_delete on public.user_devices for delete to authenticated using (profile_id = (select auth.uid()));
create policy prefs_all on public.notification_preferences for all to authenticated
  using (profile_id = (select auth.uid())) with check (profile_id = (select auth.uid()));

create policy audit_select on public.audit_log for select to authenticated using ((select private.is_admin()));

-- school_terms: readable by everyone (term dates are not sensitive), writable by admins only.
create policy school_terms_select on public.school_terms for select to anon, authenticated using (true);
create policy school_terms_admin_write on public.school_terms for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

-- ── RLS ───────────────────────────────────────────────────────────────────────
alter table public.shop_categories  enable row level security;
alter table public.shop_products    enable row level security;
alter table public.shop_orders      enable row level security;
alter table public.shop_order_items enable row level security;
alter table public.rate_limit_hits  enable row level security;

create policy shop_categories_select on public.shop_categories for select to anon, authenticated using (true);
create policy shop_categories_admin  on public.shop_categories for all    to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

create policy shop_products_admin on public.shop_products for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

create policy shop_orders_select on public.shop_orders for select to authenticated
  using (family_id = (select private.my_family_id()) or (select private.is_admin()));
create policy shop_order_items_select on public.shop_order_items for select to authenticated
  using (exists (select 1 from public.shop_orders o where o.id = order_id));

-- ============================================================================
-- 12. Views
-- ============================================================================

-- ── Views ─────────────────────────────────────────────────────────────────────
create view public.v_class_catalog with (security_invoker = true) as
select c.id, c.program_id, c.school_term_id, pr.name as subject, pr.color as program_color,
       c.teacher_id, t.name as teacher_name, t.initials as teacher_initials, t.color as teacher_color,
       c.day_of_week, c.start_time, c.duration_minutes, c.capacity, c.is_active,
       ns.id as next_session_id, ns.starts_at as next_session_at, coalesce(ns.booked_count, 0) as next_booked_count
from public.classes c
join public.programs pr on pr.id = c.program_id
join public.teachers t  on t.id  = c.teacher_id
left join lateral (select s.id, s.starts_at, s.booked_count from public.class_sessions s
                    where s.class_id = c.id and s.status = 'scheduled' and s.starts_at > now()
                    order by s.starts_at limit 1) ns on true;

create view public.v_family_summary with (security_invoker = true) as
select f.id as family_id, f.reference_code, f.parent_name, f.email, f.phone,
  exists (select 1 from public.family_members m where m.family_id = f.id) as has_portal_access,
  (select count(*) from public.children c where c.family_id = f.id and c.archived_at is null) as child_count,
  case when not exists (select 1 from public.terms t where t.family_id = f.id) then 'NO_TERM_EVER'
       when exists (select 1 from public.terms t where t.family_id = f.id and t.end_date > private.local_today()) then 'ACTIVE_TERM'
       else 'TERM_EXPIRED' end as gating_state,
  (select t.end_date from public.terms t where t.family_id = f.id and t.start_date <= private.local_today()
     and t.end_date > private.local_today() order by t.start_date desc limit 1) as term_end_date,
  (select p.status from public.payments p where p.family_id = f.id order by p.created_at desc limit 1) as last_payment_status
from public.families f;

create view public.v_program_stats with (security_invoker = true) as
select pr.id, pr.name, pr.description, pr.color, pr.is_active,
  (select count(distinct b.child_id) from public.class_bookings b
     join public.class_sessions s on s.id = b.class_session_id join public.classes c on c.id = s.class_id
    where c.program_id = pr.id and b.status = 'confirmed' and s.session_date >= private.local_today() - 70) as students
from public.programs pr;

-- Monitoring only — must always return 0 rows.
create view public.v_counter_drift as
select 'session_booked_count' as kind, s.id::text as id, s.booked_count as stored, count(b.id)::int as actual
  from public.class_sessions s
  left join public.class_bookings b on b.class_session_id = s.id and b.status in ('confirmed', 'pending_payment')
 group by s.id having s.booked_count <> count(b.id);

-- ============================================================================
-- 13. Storage buckets & policies, realtime
-- ============================================================================

-- ── Storage ──────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('payment-proofs', 'payment-proofs', false, 10485760,
     array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']),
  ('documents',      'documents',      true,  10485760, array['application/pdf'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy proofs_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'payment-proofs' and (storage.foldername(name))[1] = (select private.my_family_id())::text);
create policy proofs_select on storage.objects for select to authenticated
  using (bucket_id = 'payment-proofs'
         and ((storage.foldername(name))[1] = (select private.my_family_id())::text or (select private.is_admin())));

create policy documents_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and (select private.is_admin()));
create policy documents_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'documents' and (select private.is_admin()));
create policy documents_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'documents' and (select private.is_admin()));

-- ── Storage ───────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('shop-receipts', 'shop-receipts', false, 10485760, array['image/jpeg','image/png','image/webp','image/heic','application/pdf']),
  ('shop-products', 'shop-products', true,   5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy shop_receipts_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'shop-receipts' and (storage.foldername(name))[1] = (select private.my_family_id())::text);
create policy shop_receipts_select on storage.objects for select to authenticated
  using (bucket_id = 'shop-receipts'
         and ((storage.foldername(name))[1] = (select private.my_family_id())::text or (select private.is_admin())));

-- shop-products image policies (final version from 0021: inline admin lookup, see its note)
create policy shop_products_img_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'shop-products'
    and exists (
      select 1 from public.profiles
      where id = auth.uid() and role = 'admin' and is_active
    )
  );

create policy shop_products_img_update on storage.objects for update to authenticated
  using (
    bucket_id = 'shop-products'
    and exists (
      select 1 from public.profiles
      where id = auth.uid() and role = 'admin' and is_active
    )
  )
  with check (
    bucket_id = 'shop-products'
    and exists (
      select 1 from public.profiles
      where id = auth.uid() and role = 'admin' and is_active
    )
  );

create policy shop_products_img_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'shop-products'
    and exists (
      select 1 from public.profiles
      where id = auth.uid() and role = 'admin' and is_active
    )
  );

-- ── Realtime ──────────────────────────────────────────────────────────────────
alter publication supabase_realtime add table public.messages, public.notifications;

-- ============================================================================
-- 14. Privileges
-- ============================================================================

-- Applied once, after every table / view / sequence / function exists, so nothing
-- created in this file keeps a default grant by accident.

-- 1) Start from nothing.
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public  from public, anon, authenticated;
revoke execute on all functions in schema private from public, anon;

-- 2) Table reads (RLS filters rows).
grant select on public.profiles, public.families, public.family_members, public.teachers, public.programs,
  public.children, public.enrolments, public.app_settings, public.documents, public.closures,
  public.classes, public.class_rates, public.class_sessions, public.payments, public.terms,
  public.class_bookings, public.individual_class_purchases, public.assessments, public.student_reports, public.attendance,
  public.conversations, public.messages, public.notifications, public.user_devices, public.notification_preferences,
  public.audit_log, public.school_terms, public.term_reminders_sent,
  public.shop_products, public.shop_orders, public.shop_order_items
  to authenticated;
grant select on public.app_settings, public.documents, public.school_terms to anon;
grant select on public.shop_categories to anon, authenticated;

-- 3) Column-restricted writes (RLS still decides which rows).
grant update (full_name, phone, avatar_url) on public.profiles to authenticated;
grant update (parent_name, phone, secondary_phone, address, relationship, emergency_name,
              emergency_relationship, emergency_phone, referral_source) on public.families to authenticated;
grant insert (parent_name, email, phone) on public.families to authenticated;
grant insert (family_id, given_name, family_name, preferred_name, year_level, school, date_of_birth, concern, subjects,
              preferred_days, goals, notes, preferred_teacher_id, sessions_per_week) on public.children to authenticated;
grant update (given_name, family_name, preferred_name, year_level, school, date_of_birth, concern, subjects,
              preferred_days, goals, notes, preferred_teacher_id, sessions_per_week, archived_at) on public.children to authenticated;
grant insert, update on public.teachers, public.programs, public.closures to authenticated;
grant delete on public.closures to authenticated;
grant insert (key, storage_path, version, original_filename, updated_by, updated_at), update on public.documents to authenticated;
grant update (value, updated_by, updated_at) on public.app_settings to authenticated;

grant insert (program_id, teacher_id, day_of_week, start_time, duration_minutes, capacity, is_active, created_by, school_term_id)
  on public.classes to authenticated;
grant update (program_id, teacher_id, day_of_week, start_time, duration_minutes, capacity, is_active, school_term_id)
  on public.classes to authenticated;
grant insert, update on public.class_rates to authenticated;

grant insert (label, start_date, end_date, is_active, created_by), update (label, start_date, end_date, is_active), delete
  on public.school_terms to authenticated;

grant insert (family_id, child_id, teacher_id, class_id, scheduled_date, scheduled_time, status, notes, created_by) on public.assessments to authenticated;
grant update (teacher_id, scheduled_date, scheduled_time, status, notes) on public.assessments to authenticated;

grant insert (child_id, teacher_id, term_label, overall, subjects, strengths, areas, note, status) on public.student_reports to authenticated;
grant update (overall, subjects, strengths, areas, note, status) on public.student_reports to authenticated;

grant update (read_at) on public.notifications to authenticated;
grant delete on public.user_devices to authenticated;
grant insert, update on public.notification_preferences to authenticated;

-- Shop (writes are admin-only through RLS; table-level INSERT/UPDATE on shop_products is required for upsert — old 0020).
grant insert, delete, update on public.shop_categories to authenticated;
grant insert, update on public.shop_products to authenticated;

-- Views (security_invoker). v_counter_drift is monitoring-only: no grant on purpose.
grant select on public.v_class_catalog, public.v_family_summary, public.v_program_stats to authenticated;

-- 4) RPCs callable by signed-in users.
grant execute on function
  public.get_my_context(), public.quote_price(public.payment_type, uuid), public.get_family_gating(uuid),
  public.complete_enrolment(uuid, jsonb, jsonb, text, text, boolean, boolean, boolean),
  public.book_class_session(uuid, uuid), public.cancel_booking(uuid),
  public.submit_payment(uuid, uuid, public.payment_type, text, text, uuid, uuid, date, time, uuid),
  public.verify_payment(uuid, text, text), public.admin_record_payment(uuid, public.payment_type, uuid, uuid, text, uuid),
  public.cancel_session(uuid, text), public.deactivate_class(uuid, boolean),
  public.save_attendance(uuid, jsonb), public.admin_create_family(text, text, text), public.admin_mark_enrolled(uuid, text),
  public.start_conversation(public.conversation_kind, uuid, uuid), public.send_message(uuid, text, boolean),
  public.get_conversations(), public.mark_conversation_read(uuid), public.mark_all_notifications_read(),
  public.register_device(text, public.device_platform, text, text), public.unregister_device(text),
  public.admin_dashboard_stats(),
  public.admin_invite_staff(text, text, public.user_role, text[], text, text),
  public.admin_create_school_term(text, date, date),
  public.admin_create_term_assessment(uuid, uuid, date, time, uuid),
  public.admin_create_subject_assessments(uuid, date, time),
  public.generate_sessions_for_class(uuid),
  public.place_portal_order(uuid, jsonb, public.shop_payment_method, jsonb, text, text),
  public.verify_shop_order(uuid, text, text),
  public.admin_update_shop_order_status(uuid, public.shop_order_status, text),
  public.admin_shop_stats()
  to authenticated;

-- Public storefront catalogue (no login needed).
grant execute on function public.get_shop_products() to anon, authenticated;

-- 5) Private helpers used inside RLS policies / views.
grant execute on function
  private.is_admin(), private.user_role(), private.my_family_id(), private.my_teacher_id(), private.is_family_member(uuid),
  private.teacher_owns_session(uuid), private.teacher_has_child(uuid), private.teacher_teaches_family(uuid, uuid),
  private.local_today()
  to authenticated;

-- 6) Edge Function (service role) only.
grant execute on function public.claim_notification_push(uuid) to service_role;
grant execute on function
  public.place_guest_order(uuid, jsonb, public.shop_payment_method, jsonb, text, text, text),
  public.check_rate_limit(text, text, int, int)
  to service_role;

-- ============================================================================
-- 15. Scheduled jobs (pg_cron)
-- ============================================================================

-- pg_cron runs in UTC. Sydney is UTC+10/+11, so these fire at ~07:00–08:00 / ~02:00–03:00 local.
select cron.schedule('fb-generate-sessions',  '0 16 * * *',   $$select private.generate_class_sessions()$$);
select cron.schedule('fb-term-reminders',     '0 21 * * *',   $$select private.send_term_expiry_reminders()$$);
select cron.schedule('fb-session-reminders',  '5 * * * *',    $$select private.send_session_reminders()$$);
select cron.schedule('fb-term-status',        '10 15 * * *',  $$select private.refresh_term_statuses()$$);
select cron.schedule('fb-push-sweeper',       '* * * * *',    $$select private.sweep_pending_push()$$);
select cron.schedule('fb-prune-devices',      '30 15 * * 0',  $$select private.prune_devices()$$);
select cron.schedule('fb-shop-stale-orders',  '0 17 * * *',   $$select private.cancel_stale_advance_orders()$$);
select cron.schedule('fb-prune-rate-limits',  '*/30 * * * *', $$delete from public.rate_limit_hits where created_at < now() - interval '1 day'$$);
select cron.schedule('fb-purge-unverified', '0 18 * * 0', $$select private.purge_unverified_users()$$);

-- Generate the first window immediately.
select private.generate_class_sessions();

-- ============================================================================
-- One-time manual step (NOT part of the schema): push-notification wiring.
-- private.dispatch_push() / private.sweep_pending_push() read these Vault secrets
-- and silently do nothing while they are missing. Run once in the SQL editor:
--
--   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/send-push', 'push_function_url');
--   select vault.create_secret('<same value as the PUSH_WEBHOOK_SECRET edge secret>',       'push_function_secret');
-- ============================================================================