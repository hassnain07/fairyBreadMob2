import type { AppSupabase } from '../../supabase';
import type { Program, Teacher, ClassSlot, ClassSession, ClassSlotInput } from '../../../types/teacher';
import { toAppError } from '../errors';
import { rpc } from './rpc';

function toClassSlot(r: any): ClassSlot {
  return {
    id: r.id,
    subject: r.subject ?? r.program_name ?? '',
    program_id: r.program_id,
    teacher_id: r.teacher_id,
    teacher_name: r.teacher_name ?? '',
    teacher_color: r.teacher_color ?? 'pink',
    day_of_week: r.day_of_week,
    start_time: r.start_time,
    duration_minutes: r.duration_minutes ?? 60,
    capacity: r.capacity,
    is_active: r.is_active ?? true,
    next_session_id: r.next_session_id ?? undefined,
    next_session_at: r.next_session_at ?? undefined,
    next_booked_count: r.next_booked_count ?? 0,
    price_cents: r.price_cents ?? undefined,
  };
}

export async function getPrograms(sb: AppSupabase): Promise<Program[]> {
  const { data, error } = await sb.from('programs').select('*').order('name');
  if (error) throw toAppError(error);
  return (data ?? []).map((r: any) => ({
    id: r.id, name: r.name, description: r.description ?? undefined,
    color: r.color ?? undefined, is_active: r.is_active ?? true,
  }));
}

export async function upsertProgram(sb: AppSupabase, p: Partial<Program>): Promise<Program> {
  const { data, error } = await sb
    .from('programs')
    .upsert({ id: p.id, name: p.name, description: p.description, color: p.color, is_active: p.is_active })
    .select()
    .single();
  if (error) throw toAppError(error);
  if (!data) throw toAppError({ message: 'invalid_input' });
  return data;
}

export async function getTeachers(sb: AppSupabase): Promise<Teacher[]> {
  const { data, error } = await sb
    .from('teachers')
    .select('id,name,initials,subjects,color')
    .eq('is_active', true);
  if (error) throw toAppError(error);
  return (data ?? []).map((r: any) => ({
    id: r.id, name: r.name,
    initials: r.initials ?? r.name.split(' ').map((p: string) => p[0]).join('').toUpperCase(),
    subjects: r.subjects ?? [], color: r.color ?? 'pink',
  }));
}

export async function getClassSlots(sb: AppSupabase): Promise<ClassSlot[]> {
  const { data, error } = await sb
    .from('v_class_catalog')
    .select('*')
    .eq('is_active', true);
  if (error) throw toAppError(error);
  return (data ?? []).map(toClassSlot);
}

export async function createClassSlot(sb: AppSupabase, input: ClassSlotInput): Promise<ClassSlot> {
  // 1. Create the class row
  const { data: cls, error: clsErr } = await sb
    .from('classes')
    .insert({
      program_id: input.program_id,
      teacher_id: input.teacher_id,
      day_of_week: input.day_of_week,
      start_time: input.start_time,
      duration_minutes: input.duration_minutes ?? 60,
      capacity: input.capacity,
      ...(input.school_term_id ? { school_term_id: input.school_term_id } : {}),
    })
    .select('id')
    .single();
  if (clsErr) throw toAppError(clsErr);

  // 2. Set the price if provided
  if (input.price_cents !== undefined) {
    const { error: rateErr } = await sb
      .from('class_rates')
      .upsert({ class_id: cls.id, price_cents: input.price_cents });
    if (rateErr) throw toAppError(rateErr);
  }

  // 3. Generate sessions for this class within its term window
  await sb.rpc('generate_sessions_for_class', { p_class_id: cls.id });

  // 4. Return the full slot from the catalog view
  const { data, error } = await sb.from('v_class_catalog').select('*').eq('id', cls.id).single();
  if (error) throw toAppError(error);
  return toClassSlot(data);
}

export async function updateClassSlot(sb: AppSupabase, id: string, patch: Partial<ClassSlotInput>): Promise<ClassSlot> {
  const update: Record<string, unknown> = {};
  if (patch.program_id       !== undefined) update.program_id       = patch.program_id;
  if (patch.teacher_id       !== undefined) update.teacher_id       = patch.teacher_id;
  if (patch.day_of_week      !== undefined) update.day_of_week      = patch.day_of_week;
  if (patch.start_time       !== undefined) update.start_time       = patch.start_time;
  if (patch.duration_minutes !== undefined) update.duration_minutes = patch.duration_minutes;
  if (patch.capacity         !== undefined) update.capacity         = patch.capacity;

  if (Object.keys(update).length > 0) {
    const { error } = await sb.from('classes').update(update).eq('id', id);
    if (error) throw toAppError(error);
  }
  if (patch.price_cents !== undefined) {
    const { error } = await sb.from('class_rates').upsert({ class_id: id, price_cents: patch.price_cents });
    if (error) throw toAppError(error);
  }
  const { data, error } = await sb.from('v_class_catalog').select('*').eq('id', id).single();
  if (error) throw toAppError(error);
  return toClassSlot(data);
}

export async function deactivateClassSlot(
  sb: AppSupabase,
  id: string,
  cancelFuture?: boolean
): Promise<number> {
  const { data, error } = await sb.rpc('deactivate_class', {
    p_class_id: id,
    p_cancel_future: cancelFuture ?? false,
  });
  if (error) throw toAppError(error);
  return (data as number) ?? 0;
}

export async function cancelSession(sb: AppSupabase, sessionId: string, reason?: string): Promise<number> {
  const { data, error } = await sb.rpc('cancel_session', {
    p_session_id: sessionId,
    p_reason: reason ?? null,
  });
  if (error) throw toAppError(error);
  return (data as number) ?? 0;
}

export async function getUpcomingSessions(
  sb: AppSupabase,
  opts?: { from?: string; to?: string; classId?: string; teacherId?: string }
): Promise<ClassSession[]> {
  const fromDate = opts?.from ?? new Date().toISOString();
  const hasExplicitRange = !!(opts?.from || opts?.to);

  // If filtering by teacher, resolve their class IDs first
  let classIds: string[] | null = null;
  if (opts?.teacherId) {
    const { data: classes, error: classErr } = await sb
      .from('classes')
      .select('id')
      .eq('teacher_id', opts.teacherId);
    if (classErr) throw toAppError(classErr);
    classIds = (classes ?? []).map((c: any) => c.id);
    if (classIds.length === 0) return [];
  }

  let q = sb
    .from('class_sessions')
    .select(`
      id, class_id, starts_at, ends_at, capacity, booked_count, status,
      class:classes(
        teacher_id,
        program:programs(name, color),
        teacher:teachers(name, color)
      )
    `)
    .gte('starts_at', fromDate)
    .order('starts_at', { ascending: true });

  // Only show scheduled sessions unless an explicit range was requested
  // (explicit range = admin reviewing past sessions too).
  // Always exclude cancelled sessions — parents should never book a cancelled slot.
  if (!hasExplicitRange) q = q.eq('status', 'scheduled');
  else                  q = q.neq('status', 'cancelled');
  if (opts?.to)      q = q.lt('starts_at', opts.to);       // exclusive upper bound, matches web
  if (opts?.classId) q = q.eq('class_id', opts.classId);
  if (classIds)      q = q.in('class_id', classIds);

  const { data, error } = await q;
  if (error) throw toAppError(error);

  return (data ?? []).map((r: any) => ({
    id:            r.id,
    class_id:      r.class_id,
    starts_at:     r.starts_at,
    ends_at:       r.ends_at,
    capacity:      r.capacity,
    booked_count:  r.booked_count,
    status:        r.status,
    spaces_left:   Math.max(0, r.capacity - r.booked_count),
    subject:       r.class?.program?.name   ?? '',
    teacher_id:    r.class?.teacher_id      ?? '',
    teacher_name:  r.class?.teacher?.name   ?? '',
    teacher_color: r.class?.teacher?.color  ?? '',
    program_color: r.class?.program?.color  ?? '',
  } as ClassSession));
}
