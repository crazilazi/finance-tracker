import test from 'node:test';
import assert from 'node:assert/strict';
import { detectAnomalies, generateAlerts, calculateHealthScore } from '../src/utils/financeEngine.js';

const row = (month, category, type, amount) => ({ month, category, type, amount });
const monthsOf2026 = (n) => Array.from({ length: n }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);

test('a large income row is not reported as a spending spike', () => {
  const months = monthsOf2026(7);
  const data = [
    ...months.map((m, i) => row(m, 'Salary', 'Income', i === 6 ? 500000 : 100000)),
    ...months.map((m, i) => row(m, 'Food', 'Expense', i === 6 ? 1000 : 100)),
  ];
  const spikes = detectAnomalies(data, []).filter(a => a.type === 'spike');
  assert.deepEqual(spikes.map(a => a.category), ['Food']);
  assert.equal(spikes[0].month, '2026-07');
});

test('EMI change is judged against the previous month, not a fixed rupee amount', () => {
  const emi = (amounts) => amounts.map((a, i) => row(`2026-0${i + 1}`, 'Home Loan', 'EMI', a));
  const emiChanges = (amounts) => detectAnomalies(emi(amounts), []).filter(a => a.type === 'emi_change');

  // +8%: ₹4,000 on ₹50,000, below the 10% line
  assert.equal(emiChanges([50000, 50000, 50000, 50000, 54000]).length, 0);
  // +12%: medium
  assert.deepEqual(emiChanges([50000, 50000, 50000, 50000, 56000]).map(a => [a.month, a.severity]), [['2026-05', 'medium']]);
  // +50% on a small EMI (₹4,000, which the old ₹5,000 rule ignored): high
  assert.deepEqual(emiChanges([8000, 8000, 8000, 8000, 12000]).map(a => [a.month, a.severity]), [['2026-05', 'high']]);
});

test('no EMI or monthly-spike anomaly is built on a zero previous month', () => {
  const data = [
    row('2026-01', 'Home Loan', 'EMI', 0), row('2026-02', 'Home Loan', 'EMI', 30000),
    row('2026-03', 'Home Loan', 'EMI', 30000), row('2026-04', 'Home Loan', 'EMI', 30000),
    row('2026-05', 'Home Loan', 'EMI', 30000),
  ];
  const anomalies = detectAnomalies(data, []);
  assert.equal(anomalies.filter(a => a.month === '2026-02' && a.type !== 'spike').length, 0);
  assert.ok(anomalies.every(a => !a.detail.includes('Infinity') && !a.detail.includes('NaN')));
});

const spendOnly = [row('2026-11', 'Rent', 'Expense', 200000), row('2026-12', 'Rent', 'Expense', 200000)];
const budget = (category, budgetAmt, spent) => ({ category, month: '2026-12', budget: budgetAmt, spent, pct: Math.round((spent / budgetAmt) * 100) });
const titles = (alerts) => alerts.map(a => a.title);

test('combined budget alert compares budgeted spending with budgets', () => {
  // Outflow is ₹2,00,000 a month, far above the budgets, but the budgeted
  // categories themselves are inside their limits: no combined alert.
  const inside = generateAlerts(spendOnly, [], { budgetStatus: [budget('Food', 10000, 5000), budget('Fuel', 5000, 2000)] });
  assert.ok(!titles(inside).includes('🚨 Budget Exceeded'));

  const over = generateAlerts(spendOnly, [], { budgetStatus: [budget('Food', 10000, 14000), budget('Fuel', 5000, 2000)] });
  const alert = over.find(a => a.title === '🚨 Budget Exceeded');
  assert.ok(alert);
  assert.match(alert.detail, /₹16,000.*₹15,000/);
  assert.equal(alert.meta, '2026-12');
});

test('no combined budget alert with one budget or none', () => {
  // One budget: the per-category alert already covers it
  const one = generateAlerts(spendOnly, [], { budgetStatus: [budget('Food', 10000, 14000)] });
  assert.ok(!titles(one).includes('🚨 Budget Exceeded'));
  assert.ok(titles(one).includes('🚨 Food over budget'));
  // No budgets: the old fixed ₹1.5L ceiling is gone
  assert.ok(!titles(generateAlerts(spendOnly, [], {})).includes('🚨 Budget Exceeded'));
});

test('card alert compares the latest month with the usual card spending', () => {
  const card = (name, amounts) => amounts.map((a, i) => row(`2026-0${i + 1}`, name, 'Expense', a));
  const hasCardAlert = (data, extras) => titles(generateAlerts(data, [], extras)).includes('💳 High Credit Card Bill');

  assert.equal(hasCardAlert(card('HDFC CC', [10000, 10000, 10000, 13000])), true);   // 30% above usual
  assert.equal(hasCardAlert(card('HDFC CC', [10000, 10000, 10000, 12000])), false);  // 20% above usual
  assert.equal(hasCardAlert(card('HDFC CC', [10000, 10000, 13000])), false);         // only two earlier months
  // ₹50,000 every month is normal for this user; the old fixed ₹20,000 line fired every time
  assert.equal(hasCardAlert(card('HDFC CC', [50000, 50000, 50000, 50000])), false);
  // A name that merely contains "cc" is not a card
  assert.equal(hasCardAlert(card('Account Fees', [10000, 10000, 10000, 30000])), false);
  // A category flagged as a card counts whatever it is called
  assert.equal(hasCardAlert(card('Amex', [10000, 10000, 10000, 13000])), false);
  assert.equal(hasCardAlert(card('Amex', [10000, 10000, 10000, 13000]), { cardCategories: ['Amex'] }), true);

  const [alert] = generateAlerts(card('HDFC CC', [10000, 10000, 10000, 13000]), [], {}).filter(a => a.title.includes('Credit Card'));
  assert.match(alert.detail, /₹13,000, 30% above your usual ₹10,000/);
});

const fullMonth = (m) => [
  row(m, 'Salary', 'Income', 100000), row(m, 'SIP', 'Saving', 20000),
  row(m, 'Rent', 'Expense', 50000), row(m, 'Home Loan', 'EMI', 30000),
];

test('health score describes the last finished month', () => {
  const data = [...fullMonth('2026-10'), ...fullMonth('2026-11'), row('2026-12', 'Food', 'Expense', 5000)];

  const h = calculateHealthScore(data, [], { currentMonth: '2026-12' });
  assert.equal(h.month, '2026-11');
  assert.equal(h.savingsBase, 'income');
  assert.equal(h.savingsRate, 20);   // 20,000 saved of 1,00,000 income
  assert.equal(h.emiBurden, 30);     // 30,000 of 1,00,000 outflow
  assert.equal(h.stability, 100);    // the two finished months are identical
  assert.equal(h.anomalyScore, 100);
  assert.equal(h.score, 100);

  // Without currentMonth the partly entered December is scored, as before
  const partial = calculateHealthScore(data, []);
  assert.equal(partial.month, '2026-12');
  assert.equal(partial.savingsRate, 0);
  assert.ok(partial.score < h.score);
});

test('health score uses the only month there is, and ignores future months', () => {
  const onlyCurrent = calculateHealthScore(fullMonth('2026-12'), [], { currentMonth: '2026-12' });
  assert.equal(onlyCurrent.month, '2026-12');

  const withFuture = calculateHealthScore([...fullMonth('2026-11'), ...fullMonth('2027-01')], [], { currentMonth: '2026-12' });
  assert.equal(withFuture.month, '2026-11');
});

test('savings rate falls back to outflow when the month has no income', () => {
  const noIncome = fullMonth('2026-11').filter(d => d.type !== 'Income');
  const h = calculateHealthScore(noIncome, [], { currentMonth: '2026-12' });
  assert.equal(h.savingsBase, 'outflow');
  assert.equal(h.savingsRate, 20);   // 20,000 of 1,00,000 outflow
});

test('anomalies count only when they are in the scored month', () => {
  const data = [...fullMonth('2026-10'), ...fullMonth('2026-11'), row('2026-12', 'Food', 'Expense', 5000)];
  const anomalies = [{ severity: 'high', month: '2026-12' }, { severity: 'medium', month: '2026-11' }];
  const h = calculateHealthScore(data, anomalies, { currentMonth: '2026-12' });
  assert.equal(h.anomalyScore, 75);  // one medium in November: 20 - 5 = 15 of 20
});

test('health score of no data, or of months with no outflow, is a number', () => {
  assert.deepEqual(calculateHealthScore([], []), { score: 0, savingsRate: 0, emiBurden: 0, stability: 0, anomalyScore: 0, month: null, savingsBase: null });
  const incomeOnly = [row('2026-10', 'Salary', 'Income', 1000), row('2026-11', 'Salary', 'Income', 1000)];
  const h = calculateHealthScore(incomeOnly, [], { currentMonth: '2026-12' });
  assert.ok(Number.isFinite(h.score));
  assert.ok(Number.isFinite(h.stability));
});
