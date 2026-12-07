-- ============================================================================
-- PATCH: run ONCE on your existing database (SQL Editor). Safe to re-run.
--   1. Attendance is submitted once per session, for the whole roll, by the class's own teacher.
--   2. The service role gets table privileges (fixes "permission denied for table profiles"
--      when inviting staff, and the same problem in the other edge functions).
-- ============================================================================

-- 1) attendance lock columns
alter table public.class_sessions add column if not exists attendance_taken_at timestamptz;
alter table public.class_sessions add column if not exists attendance_taken_by uuid references public.profiles(id);

-- Sessions that already have attendance rows count as "taken" (so nobody can re-submit them).
update public.class_sessions cs
   set attendance_taken_at = coalesce(cs.attendance_taken_at, (select max(a.marked_at) from public.attendance a where a.class_session_id = cs.id)),
       attendance_taken_by = coalesce(cs.attendance_taken_by, (select a.marked_by from public.attendance a where a.class_session_id = cs.id order by a.marked_at desc limit 1))
 where cs.attendance_taken_at is null
   and exists (select 1 from public.attendance a where a.class_session_id = cs.id);

-- 2) the new function
create or replace function public.save_attendance(p_session_id uuid, p_records jsonb) returns int
language plpgsql security definer set search_path = '' as $$
-- Attendance for a session is submitted ONCE, for the WHOLE roll, by the teacher who owns the class
-- (or by an admin, who may correct it later).
declare
  v_uid      uuid    := (select auth.uid());
  v_admin    boolean := private.is_admin();
  v_s        public.class_sessions;
  v_expected int; v_given int; v_distinct int; v_n int := 0;
  r record;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if jsonb_typeof(p_records) <> 'array' then raise exception 'invalid_input'; end if;

  -- lock the session row so two taps / two devices can never both pass the "already taken" check
  select * into v_s from public.class_sessions where id = p_session_id for update;
  if not found then raise exception 'session_unavailable'; end if;

  -- teachers: only THEIR OWN classes. admins: any class.
  if not (v_admin or private.teacher_owns_session(p_session_id)) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_s.status = 'cancelled' then raise exception 'session_unavailable'; end if;
  if not v_admin and v_s.starts_at > now() then raise exception 'session_not_started'; end if;
  if not v_admin and v_s.attendance_taken_at is not null then raise exception 'attendance_already_taken'; end if;

  -- the roll must be complete (every confirmed student, exactly once)
  select count(*) into v_expected from public.class_bookings
   where class_session_id = p_session_id and status = 'confirmed';
  select count(*), count(distinct x.child_id) into v_given, v_distinct
    from jsonb_to_recordset(p_records) as x(child_id uuid, status public.attendance_status);
  if v_given <> v_distinct then raise exception 'invalid_input'; end if;
  if v_given <> v_expected then raise exception 'attendance_incomplete'; end if;

  for r in select x.child_id, x.status
             from jsonb_to_recordset(p_records) as x(child_id uuid, status public.attendance_status) loop
    insert into public.attendance (class_session_id, child_id, booking_id, status, marked_by)
    select p_session_id, r.child_id, b.id, r.status, v_uid
      from public.class_bookings b
     where b.class_session_id = p_session_id and b.child_id = r.child_id and b.status = 'confirmed'
    on conflict (class_session_id, child_id)
      do update set status = excluded.status, marked_by = excluded.marked_by, marked_at = now();
    if not found then raise exception 'child_not_found' using errcode = 'P0002'; end if;
    v_n := v_n + 1;
  end loop;

  update public.class_sessions
     set attendance_taken_at = coalesce(attendance_taken_at, now()),
         attendance_taken_by = coalesce(attendance_taken_by, v_uid)
   where id = p_session_id;

  insert into public.audit_log (actor_id, action, entity, entity_id, details)
  values (v_uid, 'attendance.save', 'class_session', p_session_id::text,
          jsonb_build_object('records', v_n, 'by_admin', v_admin));
  return v_n;
end $$;

-- 3) service role access for the edge functions
grant usage on schema public to service_role;
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables    to service_role;
alter default privileges in schema public grant all on sequences to service_role;