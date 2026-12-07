-- ============================================================================
-- PATCH 4: run ONCE on your existing database (SQL Editor). Safe to re-run.
--   1. A teacher can't have two overlapping classes in the same term / weekday.
--   2. Assessment bookings accept any time inside a window (earliest_time .. latest_time).
-- ============================================================================

-- 1) overlapping classes
-- A teacher can't teach two classes at the same time: same term, same weekday, overlapping hours.
create or replace function private.check_class_overlap() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_start int; v_end int;
begin
  if not new.is_active then return new; end if;
  -- serialise concurrent inserts for the same teacher so two admins can't both slip through
  perform pg_advisory_xact_lock(hashtext('class_overlap:' || new.teacher_id::text));
  v_start := extract(hour from new.start_time)::int * 60 + extract(minute from new.start_time)::int;
  v_end   := v_start + new.duration_minutes;
  if exists (
    select 1 from public.classes c
     where c.id <> new.id and c.is_active
       and c.teacher_id = new.teacher_id
       and c.school_term_id = new.school_term_id
       and c.day_of_week = new.day_of_week
       and (extract(hour from c.start_time)::int * 60 + extract(minute from c.start_time)::int) < v_end
       and (extract(hour from c.start_time)::int * 60 + extract(minute from c.start_time)::int + c.duration_minutes) > v_start
  ) then
    raise exception 'class_time_conflict';
  end if;
  return new;
end $$;


drop trigger if exists classes_no_overlap on public.classes;
create trigger classes_no_overlap before insert or update of teacher_id, school_term_id, day_of_week, start_time, duration_minutes, is_active
  on public.classes for each row execute function private.check_class_overlap();

-- 2) assessment time window: derived from your current slots (change it later in Settings)
update public.app_settings
   set value = value || jsonb_build_object(
         'earliest_time', coalesce(value->>'earliest_time', (select min(x) from jsonb_array_elements_text(value->'slots') x), '15:30'),
         'latest_time',   coalesce(value->>'latest_time',   (select max(x) from jsonb_array_elements_text(value->'slots') x), '17:00'))
 where key = 'assessment_booking';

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
    -- any time inside the configured window, on an allowed weekday
    if v_cfg ? 'earliest_time' and v_cfg ? 'latest_time' then
      if p_assessment_time < (v_cfg->>'earliest_time')::time or p_assessment_time > (v_cfg->>'latest_time')::time then
        raise exception 'assessment_time_unavailable';
      end if;
    elsif not (v_cfg->'slots' ? to_char(p_assessment_time, 'HH24:MI')) then   -- legacy fixed slots
      raise exception 'assessment_time_unavailable';
    end if;
    if v_cfg ? 'weekdays' and not (v_cfg->'weekdays' @> to_jsonb(extract(isodow from p_assessment_date)::int)) then
      raise exception 'assessment_time_unavailable';
    end if;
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