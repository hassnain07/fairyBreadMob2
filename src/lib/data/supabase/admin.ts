import type { AppSupabase } from '../../supabase';
import type { AdminStats, Closure } from '../../../types/admin';
import { toAppError } from '../errors';
import { rpc } from './rpc';

export async function getAdminStats(sb: AppSupabase): Promise<AdminStats> {
  const result = await rpc<any>(sb, 'admin_dashboard_stats');
  return {
    active_students: result.active_students || 0,
    upcoming_assessments: result.upcoming_assessments || 0,
    classes_today: result.classes_today || 0,
    pending_payments: result.pending_payments || 0,
    reports_due: result.reports_due || 0,
    revenue_this_month_cents: result.revenue_this_month_cents || 0,
    weekly_attendance: result.weekly_attendance || [],
  };
}

export async function inviteStaff(
  sb: AppSupabase,
  input: { email: string; fullName: string; role: 'teacher' | 'admin'; subjects?: string[]; color?: string }
): Promise<{ invited: boolean }> {
  const { data, error } = await sb.functions.invoke('admin-invite-user', { body: input });
  if (error) throw toAppError(error);
  return (data as { invited: boolean }) ?? { invited: true };
}

export async function getClosures(sb: AppSupabase): Promise<Closure[]> {
  const { data, error } = await sb
    .from('app_settings')
    .select('value')
    .eq('key', 'closures')
    .maybeSingle();
  if (error) throw toAppError(error);
  return (data?.value as Closure[]) ?? [];
}

export async function upsertClosure(
  sb: AppSupabase,
  c: { id?: string; date: string; label: string }
): Promise<Closure> {
  const closure: Closure = { id: c.id ?? crypto.randomUUID(), date: c.date, label: c.label };
  const { data: existing } = await sb.from('app_settings').select('value').eq('key', 'closures').maybeSingle();
  const list: Closure[] = (existing?.value as Closure[]) ?? [];
  const updated = c.id ? list.map(x => x.id === c.id ? closure : x) : [...list, closure];
  const { error } = await sb.from('app_settings').update({ value: updated }).eq('key', 'closures');
  if (error) throw toAppError(error);
  return closure;
}

export async function deleteClosure(sb: AppSupabase, id: string): Promise<void> {
  const { data: existing } = await sb.from('app_settings').select('value').eq('key', 'closures').maybeSingle();
  const list: Closure[] = (existing?.value as Closure[]) ?? [];
  const { error } = await sb.from('app_settings').update({ value: list.filter(x => x.id !== id) }).eq('key', 'closures');
  if (error) throw toAppError(error);
}

export async function deleteMyAccount(sb: AppSupabase): Promise<void> {
  throw new Error('Not yet implemented: deleteMyAccount (Edge Function)');
}
