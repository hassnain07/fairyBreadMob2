import type { AppSupabase } from '../../supabase';
import type { Assessment, StudentReport, NewReport, AttendanceRecord } from '../../../types/booking';
import { toAppError } from '../errors';
import { rpc } from './rpc';

const ASSESSMENT_SELECT = '*, child:children(name,given_name), teacher:teachers(name)';

function toReport(r: any): StudentReport {
  return {
    id: r.id,
    child_id: r.child_id,
    teacher_id: r.teacher_id,
    term: r.term_label ?? r.term ?? '',
    overall: r.overall ?? r.overall_rating ?? 0,
    subjects: r.subjects ?? [],
    strengths: r.strengths ?? '',
    areas: r.areas ?? '',
    note: r.note ?? '',
    created_at: r.created_at,
  };
}

export async function getAssessments(sb: AppSupabase, familyId: string): Promise<Assessment[]> {
  const { data, error } = await sb
    .from('assessments')
    .select(ASSESSMENT_SELECT)
    .eq('family_id', familyId);

  if (error) throw toAppError(error);
  return data ?? [];
}

export async function getTeacherAssessments(sb: AppSupabase): Promise<Assessment[]> {
  const { data, error } = await sb
    .from('assessments')
    .select(ASSESSMENT_SELECT)
    .not('teacher_id', 'is', null)
    .order('scheduled_date', { ascending: true });

  if (error) throw toAppError(error);
  return data ?? [];
}

export async function createSubjectAssessments(
  sb: AppSupabase,
  programId: string,
  date: string,
  time24: string
): Promise<{ count: number; teacher: string; program: string; ids: string[] }> {
  return rpc<{ count: number; teacher: string; program: string; ids: string[] }>(
    sb,
    'admin_create_subject_assessments',
    { p_program_id: programId, p_date: date, p_time: time24 }
  );
}

export async function createTermAssessment(
  sb: AppSupabase,
  a: { childId: string; teacherId: string; date: string; time24: string; schoolTermId?: string }
): Promise<Assessment> {
  return rpc<any>(sb, 'admin_create_term_assessment', {
    p_child_id: a.childId,
    p_teacher_id: a.teacherId,
    p_date: a.date,
    p_time: a.time24,
    p_school_term_id: a.schoolTermId ?? null,
  });
}

export async function updateAssessment(
  sb: AppSupabase,
  id: string,
  patch: Partial<Pick<Assessment, 'status' | 'scheduled_date' | 'scheduled_time' | 'notes'>>
): Promise<Assessment> {
  const row: any = {};
  if (patch.status           !== undefined) row.status           = patch.status;
  if (patch.scheduled_date   !== undefined) row.scheduled_date   = patch.scheduled_date;
  if (patch.scheduled_time   !== undefined) row.scheduled_time   = patch.scheduled_time;
  if (patch.notes            !== undefined) row.notes            = patch.notes;

  const { data, error } = await sb
    .from('assessments')
    .update(row)
    .eq('id', id)
    .select(ASSESSMENT_SELECT)
    .single();
  if (error) throw toAppError(error);
  return data;
}

export async function getReportsForChild(sb: AppSupabase, childId: string): Promise<StudentReport[]> {
  const { data, error } = await sb
    .from('student_reports')
    .select('*')
    .eq('child_id', childId)
    .order('created_at', { ascending: false });

  if (error) throw toAppError(error);
  return (data ?? []).map(toReport);
}

export async function getTeacherReports(sb: AppSupabase): Promise<StudentReport[]> {
  const { data, error } = await sb
    .from('student_reports')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) throw toAppError(error);
  return (data ?? []).map(toReport);
}

export async function createReport(sb: AppSupabase, report: NewReport): Promise<StudentReport> {
  const { data, error } = await sb
    .from('student_reports')
    .insert({
      child_id: report.child_id,
      teacher_id: report.teacher_id,
      term_label: report.term,
      overall: report.overall,
      subjects: report.subjects,
      strengths: report.strengths,
      areas: report.areas,
      note: report.note,
      status: 'published',
    })
    .select()
    .single();
  if (error) throw toAppError(error); // 23505 => duplicate: one report per child+teacher+term
  return toReport(data);
}

export async function getAttendance(sb: AppSupabase, sessionId: string): Promise<AttendanceRecord[]> {
  const { data, error } = await sb
    .from('attendance')
    .select('class_session_id, child_id, status')
    .eq('class_session_id', sessionId);

  if (error) throw toAppError(error);
  return (data ?? []).map((r: any) => ({
    class_session_id: r.class_session_id,
    child_id: r.child_id,
    status: r.status,
  }));
}

export async function getChildAttendance(sb: AppSupabase, childId: string): Promise<AttendanceRecord[]> {
  const { data, error } = await sb
    .from('attendance')
    .select('class_session_id, child_id, status')
    .eq('child_id', childId)
    .order('class_session_id', { ascending: false });

  if (error) throw toAppError(error);
  return (data ?? []).map((r: any) => ({
    class_session_id: r.class_session_id,
    child_id: r.child_id,
    status: r.status,
  }));
}

export async function saveAttendance(
  sb: AppSupabase,
  sessionId: string,
  records: Array<{ childId: string; status: AttendanceRecord['status'] }>
): Promise<number> {
  const result = await rpc<number>(sb, 'save_attendance', {
    p_session_id: sessionId,
    p_records: records.map((r) => ({ child_id: r.childId, status: r.status })),
  });
  return result ?? records.length;
}
