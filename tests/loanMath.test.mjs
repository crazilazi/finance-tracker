import test from 'node:test';
import assert from 'node:assert/strict';
import { emiFor, buildSchedule, loanSnapshot, simulatePrepayment } from '../src/utils/loanMath.js';
import { validateRateChange } from '../src/lib/validation.js';

const LOAN = { principal: 3000000, annualRate: 8.5, tenureMonths: 240, startMonth: '2024-01', emiAmount: null, prepayments: [] };
const near = (actual, expected, tolerance = 0.01) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
const repaid = (rows) => rows.reduce((sum, row) => sum + row.principal + row.prepayment, 0);

test('emiFor matches the textbook formula', () => {
  // 12,00,000 at 12% over 12 months: r = 0.01, EMI = P·r·(1+r)^n / ((1+r)^n − 1)
  const f = Math.pow(1.01, 12);
  near(emiFor(1200000, 12, 12), (1200000 * 0.01 * f) / (f - 1), 1e-6);
  near(emiFor(1200000, 12, 12), 106618.55);
  assert.equal(emiFor(120000, 0, 12), 10000);
});

test('a loan without rate changes runs its tenure and repays exactly the principal', () => {
  const rows = buildSchedule(LOAN);
  assert.equal(rows.length, 240);
  assert.equal(rows[0].month, '2024-01');
  assert.equal(rows[239].month, '2043-12');
  near(rows[0].emi, emiFor(3000000, 8.5, 240));
  near(rows[0].interest, 3000000 * 8.5 / 1200);
  assert.ok(rows.every(row => row.rate === 8.5));
  near(repaid(rows), 3000000, 1);
  assert.equal(rows[239].closing, 0);
});

test('passing no rate changes, or an empty list, gives the same schedule', () => {
  assert.deepEqual(buildSchedule({ ...LOAN, rateChanges: [] }), buildSchedule(LOAN));
  assert.deepEqual(buildSchedule({ ...LOAN, rateChanges: undefined }), buildSchedule(LOAN));
  assert.deepEqual(buildSchedule({ ...LOAN, rateChanges: null }), buildSchedule(LOAN));
});

test('a rate rise that keeps the EMI makes the loan run longer', () => {
  const base = buildSchedule(LOAN);
  const rows = buildSchedule({ ...LOAN, rateChanges: [{ month: '2026-01', annualRate: 9.5, mode: 'tenure' }] });
  // Nothing before the change moves
  assert.deepEqual(rows.slice(0, 24), base.slice(0, 24));
  const changed = rows[24];
  assert.equal(changed.month, '2026-01');
  assert.equal(changed.rate, 9.5);
  near(changed.interest, changed.opening * 9.5 / 1200);
  assert.equal(changed.emi, base[24].emi);
  assert.ok(rows.length > 240, `expected more than 240 months, got ${rows.length}`);
  assert.ok(rows.slice(24).every(row => row.rate === 9.5));
  near(repaid(rows), 3000000, 1);
});

test('a rate cut that keeps the EMI closes the loan sooner and costs less interest', () => {
  const base = buildSchedule(LOAN);
  const rows = buildSchedule({ ...LOAN, rateChanges: [{ month: '2026-01', annualRate: 7.5, mode: 'tenure' }] });
  assert.ok(rows.length < 240);
  const interest = (list) => list.reduce((sum, row) => sum + row.interest, 0);
  assert.ok(interest(rows) < interest(base));
  near(repaid(rows), 3000000, 1);
});

test('a rate change that resets the EMI keeps the original end date', () => {
  const base = buildSchedule(LOAN);
  const rows = buildSchedule({ ...LOAN, rateChanges: [{ month: '2026-01', annualRate: 9.5, mode: 'emi' }] });
  assert.equal(rows.length, 240);
  assert.equal(rows[239].month, '2043-12');
  // The new EMI is the standard one for the balance, the new rate and the 216 months left
  near(rows[24].emi, emiFor(base[24].opening, 9.5, 216));
  assert.ok(rows[24].emi > base[24].emi);
  near(repaid(rows), 3000000, 1);
});

test('several rate changes apply in month order, whatever order they are given in', () => {
  const changes = [
    { month: '2027-01', annualRate: 8.0, mode: 'emi' },
    { month: '2025-01', annualRate: 9.0, mode: 'emi' },
  ];
  const rows = buildSchedule({ ...LOAN, rateChanges: changes });
  assert.deepEqual(rows, buildSchedule({ ...LOAN, rateChanges: [...changes].reverse() }));
  assert.equal(rows[11].rate, 8.5);
  assert.equal(rows[12].rate, 9.0);
  assert.equal(rows[35].rate, 9.0);
  assert.equal(rows[36].rate, 8.0);
  assert.equal(rows.length, 240);
});

test('a rate change outside the life of the loan, or with a bad rate, changes nothing', () => {
  const base = buildSchedule(LOAN);
  assert.deepEqual(buildSchedule({ ...LOAN, rateChanges: [{ month: '2023-06', annualRate: 12, mode: 'emi' }] }), base);
  assert.deepEqual(buildSchedule({ ...LOAN, rateChanges: [{ month: '2050-01', annualRate: 12, mode: 'emi' }] }), base);
  assert.deepEqual(buildSchedule({ ...LOAN, rateChanges: [{ month: '2026-01', annualRate: 'high' }, { month: '2026-02', annualRate: -1 }, null] }), base);
});

test('a rate change in the first month replaces the starting rate', () => {
  const rows = buildSchedule({ ...LOAN, rateChanges: [{ month: '2024-01', annualRate: 9, mode: 'emi' }] });
  assert.deepEqual(rows.map(({ rate, ...rest }) => rest), buildSchedule({ ...LOAN, annualRate: 9 }).map(({ rate, ...rest }) => rest));
});

test('an EMI-reducing prepayment after a rate change uses the new rate', () => {
  const rows = buildSchedule({
    ...LOAN,
    rateChanges: [{ month: '2026-01', annualRate: 9.5, mode: 'emi' }],
    prepayments: [{ month: '2026-06', amount: 500000, mode: 'emi' }],
  });
  const after = rows[30];
  assert.equal(after.month, '2026-07');
  near(after.emi, emiFor(rows[29].closing, 9.5, 210));
  assert.equal(rows.length, 240);
});

test('the snapshot reports the EMI and the rate in force now, not the first ones', () => {
  const loan = { ...LOAN, rateChanges: [{ month: '2026-01', annualRate: 9.5, mode: 'emi' }] };
  const before = loanSnapshot(loan, '2025-12');
  const after = loanSnapshot(loan, '2026-03');
  assert.equal(before.currentRate, 8.5);
  assert.equal(after.currentRate, 9.5);
  near(before.emi, emiFor(3000000, 8.5, 240));
  assert.equal(after.emi, after.schedule[26].emi);
  assert.ok(after.emi > before.emi);
  // Before the first EMI month the first row is reported
  assert.equal(loanSnapshot(loan, '2023-06').emi, before.schedule[0].emi);
  assert.equal(loanSnapshot(loan, '2023-06').paidMonths, 0);
});

test('the snapshot EMI follows an EMI-reducing prepayment', () => {
  const loan = { ...LOAN, prepayments: [{ month: '2025-06', amount: 500000, mode: 'emi' }] };
  const snap = loanSnapshot(loan, '2026-01');
  // Before this change the snapshot always reported the first row's EMI
  assert.ok(snap.emi < snap.schedule[0].emi, `${snap.emi} should be below ${snap.schedule[0].emi}`);
  assert.equal(snap.emi, snap.schedule[24].emi);
});

test('a prepayment simulation keeps the loan\'s rate changes', () => {
  const loan = { ...LOAN, rateChanges: [{ month: '2026-01', annualRate: 9.5, mode: 'tenure' }] };
  const sim = simulatePrepayment(loan, { month: '2027-01', amount: 200000, mode: 'tenure' }, '2026-12');
  assert.equal(sim.baseline.monthsTotal, buildSchedule(loan).length);
  assert.ok(sim.monthsSaved > 0);
  assert.ok(sim.interestSaved > 0);
  assert.equal(sim.withExtra.schedule[30].rate, 9.5);
});

test('an EMI below the interest after a rate rise is flagged by the schedule never ending early', () => {
  // 50,00,000 at 20% needs 83,333 of interest a month; an EMI of 44,986 cannot cover it
  const loan = { principal: 5000000, annualRate: 9, tenureMonths: 240, startMonth: '2024-01', rateChanges: [{ month: '2024-06', annualRate: 20, mode: 'tenure' }] };
  const rows = buildSchedule(loan);
  assert.equal(rows.length, 720);
  assert.ok(rows[719].closing > 0);
});

test('the snapshot says when the EMI no longer covers the interest', () => {
  const loan = { principal: 5000000, annualRate: 9, tenureMonths: 240, startMonth: '2024-01', rateChanges: [{ month: '2024-06', annualRate: 20, mode: 'tenure' }] };
  assert.equal(loanSnapshot(loan, '2024-05').emiCoversInterest, true);
  assert.equal(loanSnapshot(loan, '2024-07').emiCoversInterest, false);
  // Resetting the EMI with the change fixes it
  const reset = { ...loan, rateChanges: [{ month: '2024-06', annualRate: 20, mode: 'emi' }] };
  assert.equal(loanSnapshot(reset, '2024-07').emiCoversInterest, true);
  assert.equal(loanSnapshot(LOAN, '2026-01').emiCoversInterest, true);
});

test('validateRateChange accepts a month, a rate and a mode', () => {
  assert.deepEqual(validateRateChange({ month: '2026-01', annual_rate: 9.1234, mode: 'emi' }).value, { month: '2026-01', annual_rate: 9.123, mode: 'emi' });
  assert.deepEqual(validateRateChange({ month: '2026-01', annual_rate: '8.5' }).value, { month: '2026-01', annual_rate: 8.5, mode: 'tenure' });
  assert.equal(validateRateChange({ month: '2026-01', annual_rate: 0 }).value.annual_rate, 0);
  assert.match(validateRateChange({ month: '2026-13', annual_rate: 9 }).error, /month/);
  assert.match(validateRateChange({ month: '2026-01' }).error, /annual_rate is required/);
  assert.match(validateRateChange({ month: '2026-01', annual_rate: null }).error, /annual_rate is required/);
  assert.match(validateRateChange({ month: '2026-01', annual_rate: 61 }).error, /between 0 and 60/);
  assert.match(validateRateChange({ month: '2026-01', annual_rate: -1 }).error, /between 0 and 60/);
  assert.match(validateRateChange(null).error, /object/);
});
