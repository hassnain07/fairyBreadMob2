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
    .from('closures')
    .select('closure_date, reason')
    .order('closure_date');
  if (error) throw toAppError(error);
  return (data ?? []).map((r: any) => ({
    id: r.closure_date,
    date: r.closure_date,
    label: r.reason ?? '',
  }));
}

export async function upsertClosure(
  sb: AppSupabase,
  c: { id?: string; date: string; label: string }
): Promise<Closure> {
  const { error } = await sb
    .from('closures')
    .upsert({ closure_date: c.date, reason: c.label });
  if (error) throw toAppError(error);
  return { id: c.date, date: c.date, label: c.label };
}

export async function deleteClosure(sb: AppSupabase, id: string): Promise<void> {
  const { error } = await sb.from('closures').delete().eq('closure_date', id);
  if (error) throw toAppError(error);
}

export async function deleteMyAccount(sb: AppSupabase): Promise<void> {
  const { data, error } = await sb.functions.invoke('delete-account');
  if (error) {
    let code = 'delete_failed';
    try {
      const body = await (error as any).context?.json?.();
      if (body?.error) code = body.error;
    } catch { /* body not JSON */ }
    throw toAppError({ message: code });
  }
  const code = (data as any)?.error;
  if (code) throw toAppError({ message: code });
}

export async function reportContent(
  sb: AppSupabase,
  input: { reportedUserId?: string; messageId?: string; conversationId?: string; reason: string; note?: string }
): Promise<void> {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw toAppError({ message: 'not_authenticated' });
  const { error } = await sb.from('content_reports').insert({
    reporter_id:      user.id,
    reported_user_id: input.reportedUserId ?? null,
    message_id:       input.messageId ?? null,
    conversation_id:  input.conversationId ?? null,
    reason:           input.reason,
    note:             input.note ?? null,
  });
  if (error) throw toAppError(error);
}

export async function blockUser(sb: AppSupabase, blockedId: string): Promise<void> {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw toAppError({ message: 'not_authenticated' });
  const { error } = await sb.from('user_blocks').insert({ blocker_id: user.id, blocked_id: blockedId });
  if (error) throw toAppError(error);
}

export async function unblockUser(sb: AppSupabase, blockedId: string): Promise<void> {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw toAppError({ message: 'not_authenticated' });
  const { error } = await sb.from('user_blocks').delete().eq('blocker_id', user.id).eq('blocked_id', blockedId);
  if (error) throw toAppError(error);
}

export async function getBlockedUsers(sb: AppSupabase): Promise<Array<{ blocked_id: string; created_at: string }>> {
  const { data, error } = await sb.from('user_blocks').select('blocked_id, created_at').order('created_at', { ascending: false });
  if (error) throw toAppError(error);
  return data ?? [];
}
