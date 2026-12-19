// supabase/functions/delete-account/index.ts
// Deletes the calling user's account and associated personal data.
// Financial records (payments, terms, shop_orders) are anonymised for legal retention.
// Returns { ok: true } or { error: '<code>' } with Content-Type: application/json.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SUPABASE_URL     = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY         = Deno.env.get('SUPABASE_ANON_KEY')!;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: JSON_HEADERS });

  // ── Authenticate caller from JWT ──────────────────────────────────────────
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'not_authenticated' }, 401);

  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) return json({ error: 'not_authenticated' }, 401);

  const userId = user.id;

  // Service-role client for privileged operations
  const sb = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // ── Fetch profile ─────────────────────────────────────────────────────────
  const { data: profile } = await sb
    .from('profiles')
    .select('id, role, is_active')
    .eq('id', userId)
    .single();

  const role: string = profile?.role ?? 'parent';

  // ── Role-specific pre-checks ──────────────────────────────────────────────

  if (role === 'admin') {
    // Block deletion of the last remaining active admin
    const { count } = await sb
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin')
      .eq('is_active', true);
    if ((count ?? 0) <= 1) return json({ error: 'last_admin' }, 422);
  }

  if (role === 'teacher') {
    // Block if teacher has future sessions (via classes.teacher_id)
    const { data: teacherRow } = await sb
      .from('teachers')
      .select('id')
      .eq('profile_id', userId)
      .single();

    if (teacherRow) {
      const today = new Date().toISOString().split('T')[0];
      const { count } = await sb
        .from('class_sessions')
        .select('id', { count: 'exact', head: true })
        .in('class_id',
          sb.from('classes').select('id').eq('teacher_id', teacherRow.id) as any
        )
        .gte('session_date', today)
        .neq('status', 'cancelled');
      if ((count ?? 0) > 0) return json({ error: 'has_future_sessions' }, 422);
    }
  }

  if (role === 'parent') {
    // Resolve family_id via family_members (composite PK: family_id, profile_id — no id column)
    const { data: memberRow } = await sb
      .from('family_members')
      .select('family_id')
      .eq('profile_id', userId)
      .single();

    const familyId = memberRow?.family_id;

    if (familyId) {
      // Check pending payments (status enum: pending|paid|rejected|failed)
      const { count: pendingPayments } = await sb
        .from('payments')
        .select('id', { count: 'exact', head: true })
        .eq('family_id', familyId)
        .eq('status', 'pending');
      if ((pendingPayments ?? 0) > 0) return json({ error: 'has_pending_payments' }, 422);

      // Check active bookings: class_bookings joined to class_sessions.session_date
      const today = new Date().toISOString().split('T')[0];
      const { data: activeSessions } = await sb
        .from('class_sessions')
        .select('id')
        .gte('session_date', today)
        .in('status', ['scheduled']);

      const activeSessionIds = (activeSessions ?? []).map((s: any) => s.id);
      if (activeSessionIds.length > 0) {
        const { count: activeBookings } = await sb
          .from('class_bookings')
          .select('id', { count: 'exact', head: true })
          .eq('family_id', familyId)
          .in('status', ['confirmed', 'pending_payment'])
          .in('class_session_id', activeSessionIds);
        if ((activeBookings ?? 0) > 0) return json({ error: 'has_active_bookings' }, 422);
      }

      // Check pending shop orders
      const { count: pendingOrders } = await sb
        .from('shop_orders')
        .select('id', { count: 'exact', head: true })
        .eq('family_id', familyId)
        .in('payment_status', ['unpaid', 'pending_verification']);
      if ((pendingOrders ?? 0) > 0) return json({ error: 'has_pending_orders' }, 422);

      // ── Null audit-column references to this profile ──────────────────────
      // These columns have no ON DELETE action so they block profile deletion.
      // We null them first so the profile row can be deleted at the end.
      const auditNulls: Array<{ table: string; col: string }> = [
        { table: 'payments',       col: 'submitted_by' },
        { table: 'payments',       col: 'reviewed_by' },
        { table: 'class_bookings', col: 'created_by' },
        { table: 'class_bookings', col: 'cancelled_by' },
        { table: 'assessments',    col: 'created_by' },
        { table: 'attendance',     col: 'marked_by' },
        { table: 'classes',        col: 'created_by' },
        { table: 'school_terms',   col: 'created_by' },
        { table: 'conversations',  col: 'created_by' },
        { table: 'documents',      col: 'updated_by' },
        { table: 'app_settings',   col: 'updated_by' },
        { table: 'shop_orders',    col: 'reviewed_by' },
        { table: 'class_sessions', col: 'attendance_taken_by' },
      ];
      for (const { table, col } of auditNulls) {
        const patch: Record<string, null> = {};
        patch[col] = null;
        const { error: e } = await sb.from(table).update(patch).eq(col, userId);
        if (e) console.error(`[delete-account] null ${table}.${col}:`, e.message);
      }

      // ── Check if sole family member ───────────────────────────────────────
      // family_members has composite PK (family_id, profile_id) — no id column
      const { count: otherMembers } = await sb
        .from('family_members')
        .select('profile_id', { count: 'exact', head: true })
        .eq('family_id', familyId)
        .neq('profile_id', userId);

      if ((otherMembers ?? 0) === 0) {
        // Sole member: anonymise the families row in place (RESTRICT FKs prevent deletion)
        // families.email has a unique index — use a placeholder that won't collide
        const { error: anonErr } = await sb
          .from('families')
          .update({
            parent_name:            'Deleted family',
            email:                  `deleted+${familyId}@invalid.local`,
            phone:                  null,
            secondary_phone:        null,
            address:                null,
            relationship:           null,
            emergency_name:         null,
            emergency_relationship: null,
            emergency_phone:        null,
            referral_source:        null,
          })
          .eq('id', familyId);
        if (anonErr) {
          console.error('[delete-account] anonymise family:', anonErr.message);
          return json({ error: 'delete_failed' }, 500);
        }

        // Anonymise payments (keep rows for legal retention, clear personal fields)
        // Only clear proof on non-pending payments (pending has a NOT NULL check on proof_path)
        const { data: paidPayments } = await sb
          .from('payments')
          .select('id, proof_path')
          .eq('family_id', familyId)
          .neq('status', 'pending');

        for (const p of paidPayments ?? []) {
          await sb.from('payments').update({
            proof_path:     null,
            proof_filename: null,
          }).eq('id', p.id);

          // Delete proof file from storage
          if (p.proof_path) {
            await sb.storage.from('payment-proofs').remove([p.proof_path]);
          }
        }

        // Anonymise shop_orders (keep for legal retention)
        const { data: familyOrders } = await sb
          .from('shop_orders')
          .select('id, receipt_path')
          .eq('family_id', familyId);

        for (const o of familyOrders ?? []) {
          await sb.from('shop_orders').update({
            customer_name:    'Deleted customer',
            delivery_name:    'Deleted',
            delivery_address: 'Deleted',
            delivery_phone:   '000',
            delivery_email:   null,
            guest_ip_hash:    null,
            receipt_path:     null,
            receipt_filename: null,
          }).eq('id', o.id);

          if (o.receipt_path) {
            await sb.storage.from('shop-receipts').remove([o.receipt_path]);
          }
        }

        // Delete children (cascades to enrolments, class_bookings, assessments,
        // student_reports, attendance via FK on delete cascade)
        await sb.from('children').delete().eq('family_id', familyId);

        // Delete conversations (cascades to messages, conversation_reads)
        await sb.from('conversations').delete().eq('family_id', familyId);

        // Remove family_members row
        await sb.from('family_members').delete().eq('family_id', familyId);

        // Delete remaining proof files in the bucket folder
        const { data: proofFiles } = await sb.storage
          .from('payment-proofs')
          .list(familyId);
        if (proofFiles?.length) {
          const paths = proofFiles.map((f: { name: string }) => `${familyId}/${f.name}`);
          await sb.storage.from('payment-proofs').remove(paths);
        }

      } else {
        // Other members remain — only remove this member's row
        await sb.from('family_members').delete()
          .eq('family_id', familyId)
          .eq('profile_id', userId);
      }
    }
  }

  if (role === 'teacher' || role === 'admin') {
    // Null audit references first
    const auditNulls: Array<{ table: string; col: string }> = [
      { table: 'payments',       col: 'submitted_by' },
      { table: 'payments',       col: 'reviewed_by' },
      { table: 'class_bookings', col: 'created_by' },
      { table: 'class_bookings', col: 'cancelled_by' },
      { table: 'assessments',    col: 'created_by' },
      { table: 'attendance',     col: 'marked_by' },
      { table: 'classes',        col: 'created_by' },
      { table: 'school_terms',   col: 'created_by' },
      { table: 'conversations',  col: 'created_by' },
      { table: 'documents',      col: 'updated_by' },
      { table: 'app_settings',   col: 'updated_by' },
      { table: 'shop_orders',    col: 'reviewed_by' },
      { table: 'class_sessions', col: 'attendance_taken_by' },
    ];
    for (const { table, col } of auditNulls) {
      const patch: Record<string, null> = {};
      patch[col] = null;
      await sb.from(table).update(patch).eq(col, userId);
    }

    // Deactivate teacher row (keep for historical classes/reports)
    const { data: teacherRow } = await sb
      .from('teachers')
      .select('id')
      .eq('profile_id', userId)
      .single();
    if (teacherRow) {
      await sb.from('teachers').update({ is_active: false, profile_id: null }).eq('id', teacherRow.id);
    }

    // Null sender_id on messages (keep message text for conversation history)
    await sb.from('messages').update({ sender_id: null }).eq('sender_id', userId);
  }

  // ── Delete profile (cascades: user_devices, notifications,
  //    notification_preferences, user_blocks, content_reports) ───────────────
  const { error: profileErr } = await sb.from('profiles').delete().eq('id', userId);
  if (profileErr) {
    console.error('[delete-account] delete profile:', profileErr.message);
    return json({ error: 'delete_failed' }, 500);
  }

  // ── Delete auth user (must be last) ──────────────────────────────────────
  const { error: deleteAuthError } = await sb.auth.admin.deleteUser(userId);
  if (deleteAuthError) {
    console.error('[delete-account] auth.admin.deleteUser:', deleteAuthError.message);
    return json({ error: 'delete_failed' }, 500);
  }

  return json({ ok: true });
});
