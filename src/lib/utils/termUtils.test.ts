import { termCoversDate, getCurrentSchoolTerm, getPurchasableSchoolTerms, termEndInclusive } from './termUtils';
import type { Term } from '../../types/term';
import type { SchoolTerm } from '../../types/term';

function test(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`✓ ${name}`);
  } catch (e) {
    console.error(`✗ ${name}: ${e}`);
    process.exit(1);
  }
}

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected '${expected}' but got '${actual}'`);
  }
}

function isoDate(d: Date): string {
  return d.toISOString().split('T')[0];
}

function makeTerm(startDate: Date, endDate: Date, schoolTermId = 'st-1'): Term {
  return {
    id: 'term-' + Math.random().toString(36).slice(2, 9),
    family_id: 'fam-1',
    school_term_id: schoolTermId,
    status: 'active',
    start_date: isoDate(startDate),
    end_date: isoDate(endDate),
  };
}

function makeSchoolTerm(startDate: Date, endDate: Date, id = 'st-1'): SchoolTerm {
  return {
    id,
    label: 'Term 1 2025',
    start_date: isoDate(startDate),
    end_date: isoDate(endDate),
    is_active: true,
    created_at: new Date().toISOString(),
  };
}

const now = new Date();
const past = (days: number) => new Date(now.getTime() - days * 86400_000);
const future = (days: number) => new Date(now.getTime() + days * 86400_000);

// ── termCoversDate ────────────────────────────────────────────────────────────

test('termCoversDate: empty terms → false', () => {
  assert(!termCoversDate([], isoDate(now)), 'empty terms should return false');
});

test('termCoversDate: date inside active term → true', () => {
  const terms = [makeTerm(past(5), future(65))];
  assert(termCoversDate(terms, isoDate(now)), 'date inside term should return true');
});

test('termCoversDate: date after term end → false', () => {
  const terms = [makeTerm(past(80), past(10))];
  assert(!termCoversDate(terms, isoDate(now)), 'date after term end should return false');
});

test('termCoversDate: date equals end_date (exclusive) → false', () => {
  const terms = [makeTerm(past(70), now)];
  assert(!termCoversDate(terms, isoDate(now)), 'end_date is exclusive');
});

// ── getCurrentSchoolTerm ──────────────────────────────────────────────────────

test('getCurrentSchoolTerm: no terms → undefined', () => {
  assert(getCurrentSchoolTerm([]) === undefined, 'should return undefined for empty list');
});

test('getCurrentSchoolTerm: running term → found', () => {
  const st = makeSchoolTerm(past(5), future(65));
  const result = getCurrentSchoolTerm([st]);
  assert(result?.id === st.id, 'should find the running term');
});

test('getCurrentSchoolTerm: expired term → undefined', () => {
  const st = makeSchoolTerm(past(80), past(10));
  assert(getCurrentSchoolTerm([st]) === undefined, 'expired term should not be current');
});

// ── getPurchasableSchoolTerms ─────────────────────────────────────────────────

test('getPurchasableSchoolTerms: already owned → excluded', () => {
  const st = makeSchoolTerm(future(5), future(75), 'st-owned');
  const owned = [makeTerm(future(5), future(75), 'st-owned')];
  const result = getPurchasableSchoolTerms([st], owned, []);
  assertEqual(result.length, 0, 'owned term should be excluded');
});

test('getPurchasableSchoolTerms: pending payment → excluded', () => {
  const st = makeSchoolTerm(future(5), future(75), 'st-pending');
  const result = getPurchasableSchoolTerms([st], [], ['st-pending']);
  assertEqual(result.length, 0, 'term with pending payment should be excluded');
});

test('getPurchasableSchoolTerms: available term → included', () => {
  const st = makeSchoolTerm(future(5), future(75), 'st-new');
  const result = getPurchasableSchoolTerms([st], [], []);
  assertEqual(result.length, 1, 'available term should be included');
});

// ── termEndInclusive ──────────────────────────────────────────────────────────

test('termEndInclusive: start + 69 days', () => {
  const start = new Date('2025-01-27');
  const end = termEndInclusive('2025-01-27');
  const expected = new Date('2025-04-06');
  assertEqual(isoDate(end), isoDate(expected), 'end should be start + 69 days');
});

console.log('All termUtils tests passed ✓');
