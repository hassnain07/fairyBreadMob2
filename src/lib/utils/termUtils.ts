import { addDays, differenceInWeeks, isAfter, isBefore, parseISO, startOfDay } from 'date-fns';
import type { SchoolTerm, Term } from '../../types/term';

/** Display-only: last day of a 10-week term (start + 69 days inclusive). */
export function termEndInclusive(startIso: string): Date {
  return addDays(parseISO(startIso), 69);
}

/** The school term running today (start <= today < end), or undefined. */
export function getCurrentSchoolTerm(schoolTerms: SchoolTerm[]): SchoolTerm | undefined {
  const today = startOfDay(new Date());
  return schoolTerms.find(
    (t) => !isBefore(today, parseISO(t.start_date)) && isBefore(today, parseISO(t.end_date))
  );
}

/**
 * The term running today if one exists, otherwise the next upcoming term,
 * otherwise the most recently created term.
 */
export function getActiveTerm(schoolTerms: SchoolTerm[]): SchoolTerm | undefined {
  const running = getCurrentSchoolTerm(schoolTerms);
  if (running) return running;

  const today = startOfDay(new Date());
  const upcoming = schoolTerms
    .filter((t) => isAfter(parseISO(t.start_date), today))
    .sort((a, b) => a.start_date.localeCompare(b.start_date));
  if (upcoming.length > 0) return upcoming[0];

  return schoolTerms[0]; // already sorted desc by start_date from the query
}

/**
 * Returns school terms that are purchasable:
 * - is_active
 * - end_date > today
 * - not already owned by the family
 * - no pending term payment for it
 * Sorted by start_date ascending.
 */
export function getPurchasableSchoolTerms(
  schoolTerms: SchoolTerm[],
  ownedTerms: Term[],
  pendingTermPaymentSchoolTermIds: string[]
): SchoolTerm[] {
  const today = startOfDay(new Date());
  const ownedIds = new Set(ownedTerms.map((t) => t.school_term_id));
  const pendingIds = new Set(pendingTermPaymentSchoolTermIds);

  return schoolTerms
    .filter(
      (st) =>
        st.is_active &&
        isAfter(parseISO(st.end_date), today) &&
        !ownedIds.has(st.id) &&
        !pendingIds.has(st.id)
    )
    .sort((a, b) => a.start_date.localeCompare(b.start_date));
}

/** Weeks remaining in a school term from today (0 if ended). */
export function termWeeksRemaining(term: SchoolTerm | Term): number {
  const end = parseISO((term as SchoolTerm).end_date ?? (term as Term).end_date);
  const today = startOfDay(new Date());
  return Math.max(0, differenceInWeeks(end, today));
}

/** True when fewer than 2 weeks remain in the term. */
export function isTermExpiringSoon(term: SchoolTerm | Term): boolean {
  return termWeeksRemaining(term) <= 2 && termWeeksRemaining(term) > 0;
}

/**
 * Returns true if any owned term covers the given ISO date string
 * (start_date <= date < end_date).
 */
export function termCoversDate(ownedTerms: Term[], isoDate: string): boolean {
  const date = startOfDay(parseISO(isoDate));
  return ownedTerms.some(
    (t) =>
      !isBefore(date, parseISO(t.start_date)) &&
      isBefore(date, parseISO(t.end_date))
  );
}
