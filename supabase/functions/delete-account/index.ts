// supabase/functions/delete-account/index.ts
// Deletes the calling user's account and associated personal data.
// Financial records (payments, terms, shop_orders) are anonymised for legal retention.
// Returns { ok: true } or { error: '<code>' } with Content-Type: application/json.
//
// Ordering guarantee: family_members is deleted LAST so that a retry after a
// partial failure re-enters the same branch (sole-member vs multi-member) and
// every step is idempotent.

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

// Audit columns that have no ON DELETE action and block profile deletion.
// Must be nulled before deleting the profile row.
const AUDIT_NULLS: Array<{ table: string; col: string }> = [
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
  const today  = new Date().toISOString().split('T')[0];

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
  // Rule: if any pre-check query returns an error, fail closed with delete_failed.
  // Never treat a query error as a count of 0.

  if (role === 'admin') {
    const { count, error } = await sb
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin')
      .eq('is_active', true);
    if (error) return json({ error: 'delete_failed' }, 500);
    if ((count ?? 0) <= 1) return json({ error: 'last_admin' }, 422);
  }

  // Load teacher row for both teacher and admin roles: an admin may also have
  // a teacher record ("My Teaching" feature). All pre-checks must pass before
  // any write occurs.
  let teacherRow: { id: string } | null = null;

  if (role === 'teacher' || role === 'admin') {
    const { data: tr, error: trErr } = await sb
      .from('teachers')
      .select('id')
      .eq('profile_id', userId)
      .single();
    if (trErr && trErr.code !== 'PGRST116') return json({ error: 'delete_failed' }, 500);
    teacherRow = tr ?? null;

    if (teacherRow) {
      // FIX 1.2: use embedded join — .in() does not accept a query builder
      const { count, error } = await sb
        .from('class_sessions')
        .select('id, classes!inner(teacher_id)', { count: 'exact', head: true })
        .eq('classes.teacher_id', teacherRow.id)
        .gte('session_date', today)
        .neq('status', 'cancelled');
      if (error) return json({ error: 'delete_failed' }, 500);
      if ((count ?? 0) > 0) return json({ error: 'has_future_sessions' }, 422);
    }
  }

  let familyId: string | null = null;

  if (role === 'parent') {
    const { data: memberRow, error: memberErr } = await sb
      .from('family_members')
      .select('family_id')
      .eq('profile_id', userId)
      .single();
    if (memberErr && memberErr.code !== 'PGRST116') return json({ error: 'delete_failed' }, 500);
    familyId = memberRow?.family_id ?? null;

    if (familyId) {
      // Pending payments
      const { count: pendingPayments, error: ppErr } = await sb
        .from('payments')
        .select('id', { count: 'exact', head: true })
        .eq('family_id', familyId)
        .eq('status', 'pending');
      if (ppErr) return json({ error: 'delete_failed' }, 500);
      if ((pendingPayments ?? 0) > 0) return json({ error: 'has_pending_payments' }, 422);

      // FIX 1.3: single embedded query — avoids the two-step fetch that breaks at scale
      const { count: activeBookings, error: abErr } = await sb
        .from('class_bookings')
        .select('id, class_sessions!inner(session_date, status)', { count: 'exact', head: true })
        .eq('family_id', familyId)
        .in('status', ['confirmed', 'pending_payment'])
        .gte('class_sessions.session_date', today)
        .eq('class_sessions.status', 'scheduled');
      if (abErr) return json({ error: 'delete_failed' }, 500);
      if ((activeBookings ?? 0) > 0) return json({ error: 'has_active_bookings' }, 422);

      // Pending shop orders
      const { count: pendingOrders, error: poErr } = await sb
        .from('shop_orders')
        .select('id', { count: 'exact', head: true })
        .eq('family_id', familyId)
        .in('payment_status', ['unpaid', 'pending_verification']);
      if (poErr) return json({ error: 'delete_failed' }, 500);
      if ((pendingOrders ?? 0) > 0) return json({ error: 'has_pending_orders' }, 422);
    }
  }

  // ── Null audit-column references ──────────────────────────────────────────
  // These columns have no ON DELETE action so they block profile deletion.
  for (const { table, col } of AUDIT_NULLS) {
    const patch: Record<string, null> = { [col]: null };
    const { error: e } = await sb.from(table).update(patch).eq(col, userId);
    if (e) console.error(`[delete-account] null ${table}.${col}:`, e.message);
    // Non-fatal: the column may simply have no rows referencing this user.
  }

  // ── Parent-specific cleanup ───────────────────────────────────────────────
  if (role === 'parent' && familyId) {
    // family_members has composite PK (family_id, profile_id) — no id column
    const { count: otherMembers, error: omErr } = await sb
      .from('family_members')
      .select('profile_id', { count: 'exact', head: true })
      .eq('family_id', familyId)
      .neq('profile_id', userId);
    if (omErr) return json({ error: 'delete_failed' }, 500);

    if ((otherMembers ?? 0) === 0) {
      // ── Sole member: anonymise the families row in place ──────────────────
      // RESTRICT FKs from payments/terms/shop_orders prevent deletion of the
      // families row, so we anonymise it instead.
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

      // ── Anonymise payments ────────────────────────────────────────────────
      // FIX 1.4: also strip child_name from payments.details (written by
      // submit_payment for individual_class and assessment types, and by
      // admin_record_payment for individual_class). admin_record_payment does
      // not write any other personal keys. submit_payment writes only
      // child_name, date, time (assessment) and subject/day/time/tutor/starts_at
      // (individual_class) — none of the latter are personal.
      const { data: allPayments, error: apErr } = await sb
        .from('payments')
        .select('id, proof_path, details')
        .eq('family_id', familyId);
      if (apErr) {
        console.error('[delete-account] fetch payments:', apErr.message);
        return json({ error: 'delete_failed' }, 500);
      }

      for (const p of allPayments ?? []) {
        const patch: Record<string, unknown> = {};

        // Clear proof fields on non-pending payments (pending has NOT NULL on proof_path)
        if (p.proof_path) {
          patch.proof_path     = null;
          patch.proof_filename = null;
        }

        // Strip child_name from details JSONB
        if (p.details && typeof p.details === 'object' && 'child_name' in p.details) {
          const { child_name: _removed, ...rest } = p.details as Record<string, unknown>;
          patch.details = rest;
        }

        if (Object.keys(patch).length > 0) {
          const { error: pErr } = await sb.from('payments').update(patch).eq('id', p.id);
          if (pErr) {
            console.error('[delete-account] anonymise payment:', pErr.message);
            return json({ error: 'delete_failed' }, 500);
          }
        }

        // Delete proof file from storage
        if (p.proof_path) {
          const { error: sErr } = await sb.storage.from('payment-proofs').remove([p.proof_path]);
          if (sErr) console.error('[delete-account] proof remove:', sErr.message);
        }
      }

      // ── Anonymise shop_orders ─────────────────────────────────────────────
      // FIX 1.1: delivery_phone must be 5–40 chars (CHECK constraint).
      // receipt_path must stay non-null for 'advance' orders (CHECK constraint).
      // Use placeholder 'deleted' so the constraint is satisfied; the storage
      // object is removed below, so the path is intentionally dead.
      const { data: familyOrders, error: foErr } = await sb
        .from('shop_orders')
        .select('id, receipt_path')
        .eq('family_id', familyId);
      if (foErr) {
        console.error('[delete-account] fetch shop_orders:', foErr.message);
        return json({ error: 'delete_failed' }, 500);
      }

      for (const o of familyOrders ?? []) {
        const { error: oErr } = await sb.from('shop_orders').update({
          customer_name:    'Deleted customer',
          delivery_name:    'Deleted',
          delivery_address: 'Deleted',
          delivery_phone:   '00000',   // 5 chars — satisfies check (5–40)
          delivery_email:   null,
          guest_ip_hash:    null,
          receipt_filename: null,
          // Keep a non-null placeholder so the 'advance' CHECK constraint passes.
          // The actual storage object is removed below.
          receipt_path:     'deleted',
        }).eq('id', o.id);
        if (oErr) {
          console.error('[delete-account] shop_orders:', oErr.message);
          return json({ error: 'delete_failed' }, 500);
        }

        if (o.receipt_path && o.receipt_path !== 'deleted') {
          const { error: sErr } = await sb.storage.from('shop-receipts').remove([o.receipt_path]);
          if (sErr) console.error('[delete-account] receipt remove:', sErr.message);
        }
      }

      // ── Delete children ───────────────────────────────────────────────────
      // Cascades to: enrolments (→ signature_name, signed_ip, parent_snapshot),
      // class_bookings, assessments, student_reports, attendance.
      const { error: chErr } = await sb.from('children').delete().eq('family_id', familyId);
      if (chErr) {
        console.error('[delete-account] delete children:', chErr.message);
        return json({ error: 'delete_failed' }, 500);
      }

      // ── Delete conversations ──────────────────────────────────────────────
      // Cascades to messages and conversation_reads.
      const { error: cvErr } = await sb.from('conversations').delete().eq('family_id', familyId);
      if (cvErr) {
        console.error('[delete-account] delete conversations:', cvErr.message);
        return json({ error: 'delete_failed' }, 500);
      }

      // ── Delete remaining proof files in the bucket folder ─────────────────
      const { data: proofFiles } = await sb.storage.from('payment-proofs').list(familyId);
      if (proofFiles?.length) {
        const paths = proofFiles.map((f: { name: string }) => `${familyId}/${f.name}`);
        await sb.storage.from('payment-proofs').remove(paths);
      }

      // ── Remove family_members row (LAST — keeps retry safe) ───────────────
      const { error: fmErr } = await sb.from('family_members').delete()
        .eq('family_id', familyId)
        .eq('profile_id', userId);
      if (fmErr) {
        console.error('[delete-account] delete family_members:', fmErr.message);
        return json({ error: 'delete_failed' }, 500);
      }

    } else {
      // ── Multi-member: only remove this member's row ───────────────────────
      // FIX 1.4: blank sender_name and null sender_id on this user's messages
      // so their name does not persist in conversation history.
      const { error: msgErr } = await sb.from('messages')
        .update({ sender_id: null, sender_name: 'Deleted user' })
        .eq('sender_id', userId);
      if (msgErr) console.error('[delete-account] blank messages (multi):', msgErr.message);

      const { error: fmErr } = await sb.from('family_members').delete()
        .eq('family_id', familyId)
        .eq('profile_id', userId);
      if (fmErr) {
        console.error('[delete-account] delete family_members (multi):', fmErr.message);
        return json({ error: 'delete_failed' }, 500);
      }
    }
  }

  // ── Teacher / admin cleanup ───────────────────────────────────────────────
  if (role === 'teacher' || role === 'admin') {
    // Deactivate teacher row (keep for historical classes/reports)
    if (teacherRow) {
      const { error: tErr } = await sb.from('teachers')
        .update({ is_active: false, profile_id: null })
        .eq('id', teacherRow.id);
      if (tErr) console.error('[delete-account] deactivate teacher:', tErr.message);
    }

    // FIX 1.4: blank sender_name and null sender_id (same policy as multi-member parent)
    const { error: msgErr } = await sb.from('messages')
      .update({ sender_id: null, sender_name: 'Deleted user' })
      .eq('sender_id', userId);
    if (msgErr) console.error('[delete-account] blank messages (staff):', msgErr.message);
  }

  // ── Delete profile ────────────────────────────────────────────────────────
  // Cascades: user_devices, notifications, notification_preferences,
  // user_blocks, content_reports.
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
