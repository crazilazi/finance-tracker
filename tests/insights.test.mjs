import test from 'node:test';
import assert from 'node:assert/strict';
import { computeInsights } from '../src/utils/insights.js';

const row = (month, category, type, amount) => ({ month, category, type, amount });
const month = (m) => [
  row(m, 'Salary', 'Income', 100000),
  row(m, 'Rent', 'Expense', 20000),
  row(m, 'SIP', 'Saving', 15000),
  row(m, 'HDFC CC', 'Expense', 10000),
  row(m, 'Home Loan', 'EMI', 25000),
];
const rows = [...month('2026-10'), ...month('2026-11'), row('2026-11', 'Account Fees', 'Expense', 500)];
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);

test('income is not counted as spending', () => {
  const r = computeInsights(rows);
  assert.equal(r.totalIncome, 200000);
  assert.equal(r.totalOutflow, 140500);
  // Salary is the largest category overall; the largest outflow is the loan
  assert.equal(r.topCatName, 'Home Loan');
  assert.equal(r.topCatAmt, 50000);
  close(r.topCatPct, (50000 / 140500) * 100);
  close(r.emiRatio, (50000 / 140500) * 100);
});

test('savings rate is a share of income, or of outflow when there is no income', () => {
  const withIncome = computeInsights(rows);
  assert.equal(withIncome.savingsBase, 'income');
  close(withIncome.savingsRate, 15);   // 30,000 of 2,00,000

  const without = computeInsights(rows.filter(d => d.type !== 'Income'));
  assert.equal(without.savingsBase, 'outflow');
  close(without.savingsRate, (30000 / 140500) * 100);
});

test('card spending uses card categories, not any name containing "cc"', () => {
  const byName = computeInsights(rows);
  assert.equal(byName.cardSpend, 20000);   // HDFC CC only; "Account Fees" is not a card
  close(byName.cardRatio, (20000 / 140500) * 100);

  const flagged = computeInsights(rows, { cardCategories: ['Rent'] });
  assert.equal(flagged.cardSpend, 60000);  // the flagged category plus the one named like a card
});

test('buffer and month-over-month rise are based on outflow', () => {
  const r = computeInsights(rows);
  close(r.bufferMonths, 30000 / (140500 / 2));
  assert.equal(r.maxSpikeMonth, '2026-11');
  close(r.maxSpikePct, (500 / 70000) * 100);
});

test('rows without amounts (hidden mode) give zeros, not NaN', () => {
  const hidden = rows.map(d => ({ ...d, amount: null }));
  const r = computeInsights(hidden);
  for (const [key, value] of Object.entries(r)) {
    if (typeof value === 'number') assert.ok(Number.isFinite(value), key);
  }
  assert.equal(r.totalOutflow, 0);
  assert.equal(r.savingsRate, 0);
  assert.deepEqual(computeInsights([]).months, []);
});
