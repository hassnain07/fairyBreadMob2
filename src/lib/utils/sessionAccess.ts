import type { ClassSession } from '../../types/teacher';
import type { ClassBooking } from '../../types/booking';
import type { GatingSnapshot, Term } from '../../types/term';
import type { Payment } from '../../types/payment';
import { termCoversDate } from './termUtils';

export type Access =
  | { kind: 'booked'; pending: boolean }
  | { kind: 'unlocked'; via: 'term' | 'purchase' }
  | { kind: 'locked_buy_single' }
  | { kind: 'locked_need_term' }
  | { kind: 'locked_outside_term' }
  | { kind: 'payment_pending' };

/**
 * Compute the access state for a session for a given child.
 *
 * @param session      The class session to evaluate.
 * @param childId      The child being considered for booking.
 * @param gating       Result of get_family_gating for the family.
 * @param ownedTerms   Family's purchased terms (status != cancelled).
 * @param bookings     Family's non-cancelled bookings.
 * @param payments     Family's payments (to detect pending individual_class payments).
 */
export function computeSessionAccess(
  session: ClassSession,
  childId: string,
  gating: GatingSnapshot,
  ownedTerms: Term[],
  bookings: ClassBooking[],
  payments: Payment[]
): Access {
  // Already booked for this child?
  const existing = bookings.find(
    (b) => b.class_session_id === session.id && b.child_id === childId
  );
  if (existing) {
    return { kind: 'booked', pending: existing.status === 'pending_payment' };
  }

  // Pending individual_class payment for this session (any child in family)?
  const hasPendingPayment = payments.some(
    (p) =>
      p.type === 'individual_class' &&
      p.status === 'pending' &&
      p.class_session_id === session.id
  );
  if (hasPendingPayment) return { kind: 'payment_pending' };

  // Unlocked via term?
  const sessionDate = session.starts_at.slice(0, 10);
  if (termCoversDate(ownedTerms, sessionDate)) {
    return { kind: 'unlocked', via: 'term' };
  }

  // Unlocked via individual purchase?
  if (gating.purchased_session_ids.includes(session.id)) {
    return { kind: 'unlocked', via: 'purchase' };
  }

  // No term ever — must buy a term first
  if (gating.state === 'NO_TERM_EVER') return { kind: 'locked_need_term' };

  // Can buy a single class?
  if (gating.can_buy_individual_class) return { kind: 'locked_buy_single' };

  // Has a running/future term but this session isn't in it
  return { kind: 'locked_outside_term' };
}
