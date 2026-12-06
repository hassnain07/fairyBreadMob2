import type { AppSupabase } from '../../supabase';
import { toAppError } from '../errors';
import type { Term, GatingSnapshot, SchoolTerm } from '../../../types/term';
import { rpc } from './rpc';

function toTerm(r: any): Term {
  return {
    id: r.id,
    family_id: r.family_id,
    school_term_id: r.school_term_id,
    status: r.status,
    term_label: r.term_label,
    start_date: r.start_date,
    end_date: r.end_date,
  };
}

function toSchoolTerm(r: any): SchoolTerm {
  return {
    id: r.id,
    label: r.label,
    start_date: r.start_date,
    end_date: r.end_date,
    is_active: r.is_active ?? true,
    created_at: r.created_at,
  };
}

export async function getTerms(sb: AppSupabase, familyId: string): Promise<Term[]> {
  const { data, error } = await sb
    .from('terms')
    .select('*')
    .eq('family_id', familyId)
    .order('start_date');

  if (error) throw toAppError(error);
  return (data ?? []).map(toTerm);
}

export async function getAllTerms(sb: AppSupabase): Promise<Term[]> {
  const { data, error } = await sb
    .from('terms')
    .select('*')
    .order('start_date');

  if (error) throw toAppError(error);
  return (data ?? []).map(toTerm);
}

export async function getGating(sb: AppSupabase, familyId: string): Promise<GatingSnapshot> {
  const r = await rpc<any>(sb, 'get_family_gating', { p_family_id: familyId });
  return {
    state: r.state,
    active_term_id: r.active_term_id ?? null,
    school_term_id: r.school_term_id ?? null,
    end_date: r.end_date ?? null,
    can_buy_individual_class: !!r.can_buy_individual_class,
    can_buy_term: !!r.can_buy_term,
    purchased_session_ids: r.purchased_session_ids ?? [],
  };
}

export async function getSchoolTerms(sb: AppSupabase): Promise<SchoolTerm[]> {
  const { data, error } = await sb
    .from('school_terms')
    .select('*')
    .order('start_date', { ascending: false });
  if (error) throw toAppError(error);
  return (data ?? []).map(toSchoolTerm);
}

export async function createSchoolTerm(
  sb: AppSupabase,
  label: string,
  startDate: string
): Promise<SchoolTerm> {
  const raw = await rpc<any>(sb, 'admin_create_school_term', {
    p_label: label,
    p_start_date: startDate,
  });
  return toSchoolTerm(raw);
}
