import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetForMonth, monthsEndingAt, cellStatus, buildBudgetRows, budgetTotals, rowSummary, categoriesWithoutBudget } from '../src/utils/budgetHistory.mjs';

const STEPS = [
  { id: 'b', month: '2026-08', amount: 12000 },
  { id: 'a', month: '2026-03', amount: 10000 },
  { id: 'c', month: '2026-11', amount: null },
];

test('the budget of a month is the latest step at or before it', () => {
  assert.equal(budgetForMonth(STEPS, '2026-02'), null, 'before the first step there is no budget');
  assert.equal(budgetForMonth(STEPS, '2026-03'), 10000);
  assert.equal(budgetForMonth(STEPS, '2026-07'), 10000);
  assert.equal(budgetForMonth(STEPS, '2026-08'), 12000);
  assert.equal(budgetForMonth(STEPS, '2026-10'), 12000);
  assert.equal(budgetForMonth(STEPS, '2026-11'), null, 'a step without an amount ends the budget');
  assert.equal(budgetForMonth(STEPS, '2027-05'), null);
  assert.equal(budgetForMonth([], '2026-05'), null);
  assert.equal(budgetForMonth([{ month: '2026-01', amount: 0 }], '2026-05'), null, 'zero is no budget');
  assert.equal(budgetForMonth([{ month: '2026-01', amount: '7500.50' }], '2026-05'), 7500.5, 'amounts may arrive as text');
});

test('months are listed oldest first and cross a year boundary', () => {
  assert.deepEqual(monthsEndingAt('2026-02', 4), ['2025-11', '2025-12', '2026-01', '2026-02']);
  assert.deepEqual(monthsEndingAt('2026-12', 1), ['2026-12']);
  assert.equal(monthsEndingAt('2026-12', 24)[0], '2025-01');
});

test('status: none without a budget, near from 80%, over only above the budget', () => {
  assert.equal(cellStatus(500, null), 'none');
  assert.equal(cellStatus(0, 1000), 'ok');
  assert.equal(cellStatus(799, 1000), 'ok');
  assert.equal(cellStatus(800, 1000), 'near');
  assert.equal(cellStatus(1000, 1000), 'near', 'spending exactly the budget is not over it');
  assert.equal(cellStatus(1000.01, 1000), 'over');
});

const CATEGORIES = [
  { id: 'g', name: 'Groceries', icon: '🛒', type: 'Expense', archived: false, steps: STEPS, spent: { '2026-07': 9000, '2026-08': 12500, '2026-09': 9600, '2026-10': 13000, '2026-11': 4000 } },
  { id: 'f', name: 'Fuel', type: 'Expense', steps: [{ id: 'x', month: '2026-10', amount: 3000 }], spent: { '2026-09': 2500, '2026-10': 2000, '2026-11': 3500, '2026-12': 100 } },
  { id: 'n', name: 'Never budgeted in range', type: 'Expense', steps: [{ id: 'y', month: '2025-01', amount: null }], spent: { '2026-10': 50 } },
];
const MONTHS = monthsEndingAt('2026-12', 6); // Jul..Dec 2026

test('rows compare each month with the budget that applied then', () => {
  const rows = buildBudgetRows(CATEGORIES, MONTHS, '2026-12');
  assert.deepEqual(rows.map(r => r.name), ['Fuel', 'Groceries'], 'sorted by name; a category with no budget in range is left out');

  const groceries = rows[1];
  assert.deepEqual(groceries.cells.map(c => c.budget), [10000, 12000, 12000, 12000, null, null]);
  assert.deepEqual(groceries.cells.map(c => c.status), ['near', 'over', 'near', 'over', 'none', 'none']);
  assert.deepEqual(groceries.cells.map(c => c.pct), [90, 104, 80, 108, null, null]);
  assert.equal(groceries.cells[1].step.id, 'b', 'the month a budget changed carries its step');
  assert.equal(groceries.cells[4].step.id, 'c');
  assert.equal(groceries.cells[2].step, null);
  assert.equal(groceries.fullMonths, 4);
  assert.equal(groceries.overMonths, 2);
  assert.equal(groceries.icon, '🛒');
});

test('the running month is shown but not counted', () => {
  const [fuel] = buildBudgetRows(CATEGORIES, MONTHS, '2026-12');
  assert.deepEqual(fuel.cells.map(c => c.budget), [null, null, null, 3000, 3000, 3000]);
  assert.equal(fuel.cells[5].current, true);
  assert.equal(fuel.cells[5].spent, 100);
  assert.equal(fuel.fullMonths, 2, 'October and November; December is still running');
  assert.equal(fuel.overMonths, 1);
  assert.equal(fuel.cells[2].spent, 2500, 'spending before the budget started is still shown');
  assert.equal(fuel.cells[2].status, 'none');
});

test('totals add up only the categories that had a budget that month', () => {
  const rows = buildBudgetRows(CATEGORIES, MONTHS, '2026-12');
  const totals = budgetTotals(rows, MONTHS);
  assert.deepEqual(totals.map(t => t.budget), [10000, 12000, 12000, 15000, 3000, 3000]);
  assert.deepEqual(totals.map(t => t.spent), [9000, 12500, 9600, 15000, 3500, 100], 'September leaves out fuel, November leaves out groceries');
  assert.deepEqual(totals.map(t => t.status), ['near', 'over', 'near', 'near', 'over', 'ok']);
  assert.equal(totals[5].current, true);
  assert.deepEqual(budgetTotals([], ['2026-12']), [{ month: '2026-12', spent: 0, budget: null, pct: null, status: 'none', current: false }]);
});

test('summary line', () => {
  assert.equal(rowSummary({ fullMonths: 0, overMonths: 0 }), '');
  assert.equal(rowSummary({ fullMonths: 11, overMonths: 3 }), 'Over in 3 of 11 months');
  assert.equal(rowSummary({ fullMonths: 1, overMonths: 1 }), 'Over in 1 of 1 month');
  assert.equal(rowSummary({ fullMonths: 5, overMonths: 0 }), 'Within budget in all 5 months');
  assert.equal(rowSummary({ fullMonths: 1, overMonths: 0 }), 'Within budget in the 1 finished month');
});

test('categories offered for a first budget: not archived, not already a row', () => {
  const rows = buildBudgetRows(CATEGORIES, MONTHS, '2026-12'); // Fuel and Groceries
  const all = [
    { id: 'G', name: 'Groceries', type: 'Expense' },              // a row already (ids compare without case)
    { id: 'f', name: 'Fuel', type: 'Expense' },
    { id: 'n', name: 'Never budgeted in range', type: 'Expense' }, // had steps once, none in these months
    { id: 'z', name: 'Zoo', type: 'Expense' },
    { id: 'a', name: 'Amex', type: 'Expense' },
    { id: 'o', name: 'Old', type: 'Expense', archived: true },
  ];
  assert.deepEqual(categoriesWithoutBudget(all, rows).map(c => c.name), ['Amex', 'Never budgeted in range', 'Zoo']);
  assert.deepEqual(categoriesWithoutBudget(all, []).map(c => c.name), ['Amex', 'Fuel', 'Groceries', 'Never budgeted in range', 'Zoo']);
  assert.deepEqual(categoriesWithoutBudget(undefined, undefined), []);
});
