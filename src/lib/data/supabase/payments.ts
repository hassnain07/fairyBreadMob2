import { v4 as uuid } from 'uuid';
import type { AppSupabase } from '../../supabase';
import type { Payment, PaymentIntent, PriceQuote } from '../../../types/payment';
import { toAppError } from '../errors';
import { toPayment } from './mappers';
import { rpc } from './rpc';
import { uploadLocalFile } from './uploadFile';

const safe = (n: string) => n.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80);
const alreadyExists = (m?: string) => /already exists|duplicate/i.test(m ?? '');

export async function getPriceQuote(sb: AppSupabase, type: Payment['type'], familyId: string): Promise<PriceQuote> {
  const result = await rpc<any>(sb, 'quote_price', { p_family_id: familyId, p_type: type });
  return {
    base_cents: result.base_cents,
    registration_cents: result.registration_cents,
    amount_cents: result.amount_cents,
    gst_cents: result.gst_cents,
    total_cents: result.total_cents,
    currency: result.currency,
  };
}

export async function getPayments(sb: AppSupabase, familyId: string): Promise<Payment[]> {
  const { data, error } = await sb
    .from('payments')
    .select('*, family:families(parent_name)')
    .eq('family_id', familyId)
    .order('created_at', { ascending: false });

  if (error) throw toAppError(error);
  return (data ?? []).map(toPayment);
}

export async function getAllPayments(sb: AppSupabase, opts?: { status?: Payment['status'] }): Promise<Payment[]> {
  let q = sb.from('payments').select('*, family:families(parent_name)');
  if (opts?.status) q = q.eq('status', opts.status);
  const { data, error } = await q.order('created_at', { ascending: false });

  if (error) throw toAppError(error);
  return (data ?? []).map(toPayment);
}

export async function submitPayment(sb: AppSupabase, intent: PaymentIntent): Promise<Payment> {
  if (!intent.proof?.uri) throw toAppError({ message: 'proof_missing' });

  const paymentId = intent.paymentId ?? uuid();
  const name = safe(intent.proof.name || 'proof.jpg');
  const path = `${intent.familyId}/${paymentId}/${name}`;
  const { error: uploadError } = await uploadLocalFile(sb, 'payment-proofs', path, intent.proof as any);
  if (uploadError && !alreadyExists(uploadError.message)) throw toAppError(uploadError);

  const result = await rpc<any>(sb, 'submit_payment', {
    p_id: paymentId,
    p_family_id: intent.familyId,
    p_type: intent.type,
    p_proof_path: path,
    p_proof_filename: name,
    p_child_id: 'childId' in intent ? (intent.childId ?? null) : null,
    p_class_session_id: intent.type === 'individual_class' ? intent.sessionId : null,
    p_assessment_date: intent.type === 'assessment' ? intent.assessmentDate : null,
    p_assessment_time: intent.type === 'assessment' ? intent.assessmentTime : null,
    p_school_term_id: intent.type === 'term' ? (intent.schoolTermId ?? null) : null,
  });

  return toPayment(result);
}

export async function getProofUrl(sb: AppSupabase, paymentId: string): Promise<string | null> {
  const { data, error } = await sb
    .from('payments')
    .select('proof_path')
    .eq('id', paymentId)
    .single();

  if (error) throw toAppError(error);
  if (!data?.proof_path) return null;

  const { data: signedData, error: signError } = await sb.storage
    .from('payment-proofs')
    .createSignedUrl(data.proof_path, 3600);

  if (signError) return null;
  return signedData?.signedUrl || null;
}

export async function verifyPayment(
  sb: AppSupabase,
  paymentId: string,
  action: 'approve' | 'reject',
  note?: string
): Promise<Payment> {
  const result = await rpc<any>(sb, 'verify_payment', {
    p_payment_id: paymentId,
    p_action: action,
    p_note: note ?? null,
  });
  return toPayment(result);
}

export async function adminRecordPayment(
  sb: AppSupabase,
  input: { familyId: string; type: 'term' | 'individual_class'; childId?: string; sessionId?: string; schoolTermId?: string; note?: string }
): Promise<Payment> {
  const result = await rpc<any>(sb, 'admin_record_payment', {
    p_family_id: input.familyId,
    p_type: input.type,
    p_child_id: input.childId ?? null,
    p_class_session_id: input.sessionId ?? null,
    p_note: input.note ?? null,
    p_school_term_id: input.schoolTermId ?? null,
  });
  return toPayment(result);
}
