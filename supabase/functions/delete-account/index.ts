// supabase/functions/delete-account/index.ts
// Deletes the calling user's account and associated personal data.
// Financial records are anonymised (not hard-deleted) for legal retention.
// Returns { ok: true } or { error: '<code>' }.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SUPABASE_URL     = Deno.env.get('SUPABASE_URL')!;

Deno.serve(async (req: Request) => {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  };

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  // ── Authenticate caller from JWT ──────────────────────────────────────────
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'not_authenticated' }), { status: 401, headers: corsHeaders });
  }

  // User-scoped client to verify the JWT
  const userClient = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) {
    return new Response(JSON.stringify({ error: 'not_authenticated' }), { status: 401, headers: corsHeaders });
  }

  const userId = user.id;

  // Service-role client for privileged operations
  const sb = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // ── Fetch the caller's profile ────────────────────────────────────────────
  const { data: profile } = await sb
    .from('profiles')
    .select('id, role, family_id: family_members(family_id)')
    .eq('id', userId)
    .single();

  const role: string = profile?.role ?? 'parent';

  // ── Role-specific pre-checks ──────────────────────────────────────────────
  if (role === 'admin') {
    // Block deletion of the last remaining admin
    const { count } = await sb
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin');
    if ((count ?? 0) <= 1) {
      return new Response(JSON.stringify({ error: 'last_admin' }), { status: 422, headers: corsHeaders });
    }
  }

  if (role === 'teacher') {
    // Block if teacher has future sessions
    const today = new Date().toISOString().split('T')[0];
    const { data: teacherRow } = await sb
      .from('teachers')
      .select('id')
      .eq('profile_id', userId)
      .single();

    if (teacherRow) {
      const { count } = await sb
        .from('class_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('teacher_id', teacherRow.id)
        .gte('session_date', today)
        .neq('status', 'cancelled');
      if ((count ?? 0) > 0) {
        return new Response(JSON.stringify({ error: 'has_future_sessions' }), { status: 422, headers: corsHeaders });
      }
    }
  }

  // ── Check for pending payments or active bookings (parent) ────────────────
  if (role === 'parent') {
    const { data: memberRow } = await sb
      .from('family_members')
      .select('family_id')
      .eq('profile_id', userId)
      .single();

    const familyId = memberRow?.family_id;

    if (familyId) {
      const { count: pendingPayments } = await sb
        .from('payments')
        .select('id', { count: 'exact', head: true })
        .eq('family_id', familyId)
        .eq('status', 'pending');
      if ((pendingPayments ?? 0) > 0) {
        return new Response(JSON.stringify({ error: 'has_pending_payments' }), { status: 422, headers: corsHeaders });
      }

      const today = new Date().toISOString().split('T')[0];
      const { count: activeBookings } = await sb
        .from('bookings')
        .select('id', { count: 'exact', head: true })
        .eq('family_id', familyId)
        .eq('status', 'confirmed')
        .gte('session_date', today);
      if ((activeBookings ?? 0) > 0) {
        return new Response(JSON.stringify({ error: 'has_active_bookings' }), { status: 422, headers: corsHeaders });
      }

      // ── Anonymise financial records (legal retention) ─────────────────────
      // Payments: null out personal identifiers, keep amounts and dates
      await sb
        .from('payments')
        .update({ profile_id: null, notes: '[account deleted]' })
        .eq('family_id', familyId);

      // ── Delete personal data ──────────────────────────────────────────────
      // Push tokens
      await sb.from('push_tokens').delete().eq('profile_id', userId);
      // Notifications
      await sb.from('notifications').delete().eq('profile_id', userId);
      // Messages authored by user
      await sb.from('messages').delete().eq('sender_id', userId);
      // Content reports by this user
      await sb.from('content_reports').delete().eq('reporter_id', userId);
      // User blocks
      await sb.from('user_blocks').delete().or(`blocker_id.eq.${userId},blocked_id.eq.${userId}`);

      // Check if family has other members
      const { count: otherMembers } = await sb
        .from('family_members')
        .select('id', { count: 'exact', head: true })
        .eq('family_id', familyId)
        .neq('profile_id', userId);

      if ((otherMembers ?? 0) === 0) {
        // Sole family member: delete family-level data
        // Bookings, assessments, reports cascade from children/family
        await sb.from('bookings').delete().eq('family_id', familyId);
        await sb.from('assessments').delete().eq('family_id', familyId);
        await sb.from('student_reports').delete().eq('family_id', familyId);
        await sb.from('children').delete().eq('family_id', familyId);
        await sb.from('family_members').delete().eq('family_id', familyId);
        await sb.from('families').delete().eq('id', familyId);

        // Delete proof files from storage
        const { data: proofFiles } = await sb.storage
          .from('payment-proofs')
          .list(familyId);
        if (proofFiles?.length) {
          const paths = proofFiles.map((f: { name: string }) => `${familyId}/${f.name}`);
          await sb.storage.from('payment-proofs').remove(paths);
        }
      } else {
        // Other members exist: just remove this member
        await sb.from('family_members').delete().eq('profile_id', userId);
      }
    }
  }

  if (role === 'teacher' || role === 'admin') {
    await sb.from('push_tokens').delete().eq('profile_id', userId);
    await sb.from('notifications').delete().eq('profile_id', userId);
    await sb.from('messages').delete().eq('sender_id', userId);
    await sb.from('content_reports').delete().eq('reporter_id', userId);
    await sb.from('user_blocks').delete().or(`blocker_id.eq.${userId},blocked_id.eq.${userId}`);
  }

  // ── Delete profile and auth user ──────────────────────────────────────────
  await sb.from('profiles').delete().eq('id', userId);
  const { error: deleteAuthError } = await sb.auth.admin.deleteUser(userId);
  if (deleteAuthError) {
    console.error('[delete-account] auth.admin.deleteUser failed:', deleteAuthError.message);
    return new Response(JSON.stringify({ error: 'delete_failed' }), { status: 500, headers: corsHeaders });
  }

  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: corsHeaders });
});
