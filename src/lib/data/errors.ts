export class AppError extends Error {
  constructor(public code: string, message: string, public cause?: unknown) {
    super(message);
  }
}

const COPY: Record<string, string> = {
  not_authenticated: 'Please sign in again.',
  forbidden: "You don't have permission to do that.",
  child_not_found: "We couldn't find that child.",
  child_not_enrolled: 'Please complete enrolment for this child first.',
  session_unavailable: 'That class is no longer available.',
  session_started: 'That class has already started.',
  class_time_conflict: 'This teacher already has a class at that time on that day. Choose a different time or teacher.',
  assessment_time_unavailable: 'That date or time is not available for assessments. Please choose another.',
  session_outside_term: "That class isn't part of a term you've purchased.",
  no_term_ever: 'Buy a term first to unlock classes.',
  term_expired: 'Your term has ended. Buy the next term, or buy a single class.',
  term_active: "Your current term already includes every class, so a single class can't be bought right now.",
  already_unlocked: 'That class is already included in a term you own.',
  already_purchased: 'You have already bought this class — you can book it for your children.',
  payment_pending: 'A payment for this is already waiting to be verified.',
  term_not_available: 'That term is not open for purchase.',
  term_already_purchased: 'You have already bought that term.',
  term_overlap: 'This term overlaps an existing term.',
  term_label_exists: 'A term with that name already exists.',
  invalid_term_length: 'A term must be exactly 10 weeks.',
  no_class_for_subject: 'There is no active class for that subject yet.',
  class_full: 'Sorry, that class is full.',
  already_booked: 'This child is already booked into that class.',
  booking_not_found: "We couldn't find that booking.",
  already_cancelled: 'This booking was already cancelled.',
  payment_not_found: "We couldn't find that payment.",
  payment_not_pending: 'That payment has already been reviewed.',
  proof_missing: 'Please attach your proof of payment and try again.',
  consent_required: 'Please agree to all three documents to continue.',
  signature_required: 'Please type your full name as a signature.',
  seat_unavailable: 'That seat is no longer available. Please reject this payment and contact the family.',
  class_has_bookings: 'This class has upcoming bookings. Cancel the sessions first.',
  invalid_input: 'Some of the details look wrong. Please check and try again.',
  invalid_message: 'Messages must be between 1 and 4000 characters.',
  duplicate: 'That already exists.',
  // shop
  out_of_stock: 'Sorry — one or more items just sold out. Please review your cart.',
  product_unavailable: 'One of the items in your cart is no longer available.',
  payment_method_disabled: "That payment method isn't available right now.",
  guest_checkout_disabled: 'Guest checkout is currently unavailable. Please sign in to order.',
  captcha_failed: "We couldn't verify you're human. Please try again.",
  order_not_found: "We couldn't find that order.",
  invalid_transition: "That status change isn't allowed from the current status.",
  payment_required: 'Verify the payment before moving this order to Processing.',
  // account deletion
  last_admin: 'You are the only admin. Assign another admin before deleting your account.',
  has_future_sessions: 'You have upcoming classes assigned. Ask an admin to reassign them before deleting your account.',
  has_pending_payments: 'You have a pending payment. Please contact the studio to settle it before deleting your account.',
  has_active_bookings: 'You have upcoming bookings. Please contact the studio to cancel them before deleting your account.',
  has_pending_orders: 'You have a pending shop order. Please wait for it to be processed before deleting your account.',
  delete_failed: 'Account deletion failed. Please try again or contact support.',
  // messaging
  blocked: 'You can no longer message this person.',
  // auth / OTP
  otp_invalid: 'That code is incorrect or has expired. Check it, or request a new one.',
  rate_limited: 'Too many attempts. Please wait a minute and try again.',
  weak_password: 'Please choose a stronger password (at least 8 characters).',
};

export function toAppError(e: unknown): AppError {
  const err = e as { message?: string; code?: string; status?: number };
  const msg = err?.message ?? '';
  if (COPY[msg]) return new AppError(msg, COPY[msg], e);
  if (err?.code === '42501' || err?.status === 403)
    return new AppError('forbidden', COPY.forbidden, e);
  if (err?.code === '23505') return new AppError('duplicate', COPY.duplicate, e);
  if (/Invalid login credentials/i.test(msg))
    return new AppError('bad_login', 'Incorrect email or password. Please try again.', e);
  if (
    /Token has expired or is invalid|otp_expired|invalid.*(token|otp)/i.test(msg)
  ) return new AppError('otp_invalid', COPY.otp_invalid, e);
  if (
    /rate limit|over_email_send_rate_limit|only request this after|too many requests/i.test(
      msg
    ) || err?.status === 429
  ) return new AppError('rate_limited', COPY.rate_limited, e);
  if (/Password should be|weak.password/i.test(msg))
    return new AppError('weak_password', COPY.weak_password, e);
  if (
    /Failed to fetch|NetworkError|network/i.test(msg)
  ) return new AppError('network', "We can't reach the server. Check your connection and try again.", e);
  console.error('[data]', e);
  return new AppError('unknown', 'Something went wrong. Please try again.', e);
}