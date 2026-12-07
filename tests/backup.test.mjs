import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, validateBackup, countBackup, backupFileName, settingsForBackup, BACKUP_FORMAT } from '../src/utils/backupFormat.mjs';
import { restoreBackup, countDifferences, nextStep } from '../scripts/restore-backup.js';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FOOD = id(1), LOAN_CAT = id(2), SALARY = id(3);

// Rows as the database provider returns them
const parts = () => ({
  username: 'owner',
  categories: [
    { id: FOOD, name: 'Food', type: 'Expense', icon: '🍔', color: null, is_recurring: true, archived: false, default_amount: 5000, budget_amount: 6000, cadence: 'monthly', card_statement_day: null, card_due_day: null },
    { id: LOAN_CAT, name: 'Home Loan', type: 'EMI', icon: null, color: null, is_recurring: true, archived: false, default_amount: null, budget_amount: null, cadence: null, card_statement_day: null, card_due_day: null },
    { id: SALARY, name: 'Salary', type: 'Income', icon: null, color: null, is_recurring: false, archived: false, default_amount: null, budget_amount: null, cadence: null, card_statement_day: null, card_due_day: null },
  ],
  expenses: [
    { id: id(10), month: '2026-11', category_id: FOOD, type: 'Expense', amount: 4500.5, notes: 'swiggy', sheet: null, paid_at: new Date('2026-11-05T10:00:00.000Z') },
    { id: id(11), month: '2026-11', category_id: LOAN_CAT, type: 'EMI', amount: 32000, notes: null, sheet: null, paid_at: null },
    { id: id(12), month: '2026-11', category_id: SALARY, type: 'Income', amount: 150000, notes: null, sheet: null, paid_at: null },
  ],
  goals: [{ id: id(20), name: 'Emergency fund', category_id: null, target_amount: 300000, target_month: '2027-12', expected_annual_rate: 6.5, starting_amount: 10000, created_at: new Date('2026-01-01T00:00:00.000Z') }],
  loans: [{ id: id(30), name: 'Home', category_id: LOAN_CAT, principal: 3000000, annual_rate: 8.5, tenure_months: 240, start_month: '2024-01', emi_amount: null, created_at: new Date('2024-01-01T00:00:00.000Z') }],
  prepayments: [{ id: id(31), loan_id: id(30).toUpperCase(), month: '2026-03', amount: 100000, mode: 'tenure', created_at: null }],
  rateChanges: [{ id: id(32), loan_id: id(30).toUpperCase(), month: '2025-04', annual_rate: 9.15, mode: 'emi', created_at: new Date('2025-04-02T00:00:00.000Z') }],
  importRules: [{ id: id(40), pattern: 'swiggy', category_id: FOOD, created_at: null }],
  archivedExpenses: [{ id: id(50), month: '2023-05', category_id: FOOD, type: 'Expense', amount: 3000, notes: null, sheet: null, paid_at: null, archived_at: new Date('2026-06-01T00:00:00.000Z') }],
  settings: { privacy: { defaultMode: 'hidden', unlockMinutes: 15, unlockPinHash: 'scrypt$salt$hash', demoSeed: 7 }, other: { a: 1 } },
});
const backup = () => buildBackup(parts(), new Date('2026-12-05T08:00:00.000Z'));
// What a file read back from disk looks like
const fromFile = (doc = backup()) => JSON.parse(JSON.stringify(doc));

test('buildBackup holds every kind of row and counts them', () => {
  const doc = backup();
  assert.equal(doc.format, BACKUP_FORMAT);
  assert.equal(doc.version, 1);
  assert.equal(doc.exportedAt, '2026-12-05T08:00:00.000Z');
  assert.deepEqual(doc.counts, { categories: 3, budgetSteps: 0, expenses: 3, expenseTotal: 186500.5, goals: 1, loans: 1, prepayments: 1, rateChanges: 1, importRules: 1, archivedExpenses: 1, netWorthAccounts: 0, netWorthBalances: 0 });
  assert.equal(doc.expenses[0].paid_at, '2026-11-05T10:00:00.000Z');
  // A prepayment is nested under its loan, whatever the case of the id
  assert.deepEqual(doc.loans[0].prepayments.map(p => p.id), [id(31)]);
  assert.equal(backupFileName(doc.exportedAt), 'finance-tracker-backup-2026-12-05.json');
});

test('the PIN hash never goes into a backup', () => {
  const doc = backup();
  assert.equal(JSON.stringify(doc).includes('scrypt'), false);
  assert.deepEqual(doc.settings, { privacy: { defaultMode: 'hidden', unlockMinutes: 15, demoSeed: 7 }, other: { a: 1 } });
  assert.equal(settingsForBackup(null), null);
});

test('a backup written by buildBackup validates after a round trip through JSON', () => {
  const { errors, counts } = validateBackup(fromFile());
  assert.deepEqual(errors, []);
  assert.equal(counts.expenses, 3);
  // An account with nothing in it is a valid backup too
  assert.deepEqual(validateBackup(fromFile(buildBackup({}))).errors, []);
});

test('validateBackup rejects files that are not backups', () => {
  assert.match(validateBackup(null).errors[0], /not a backup/);
  assert.match(validateBackup([]).errors[0], /not a backup/);
  assert.match(validateBackup({ format: 'something-else' }).errors[0], /not a backup/);
  assert.match(validateBackup({ ...fromFile(), version: 2 }).errors[0], /version 2 is not supported/);
  const noList = fromFile(); delete noList.expenses;
  assert.match(validateBackup(noList).errors[0], /"expenses" is missing/);
});

test('validateBackup catches what the database would refuse', () => {
  const firstError = (change) => { const doc = fromFile(); change(doc); return validateBackup(doc).errors[0] || ''; };

  assert.match(firstError(d => { d.expenses[0].category_id = id(99); }), /expenses\[0\]: category_id points at a category that is not in the file/);
  assert.match(firstError(d => { d.expenses[1].category_id = FOOD; }), /second entry for 2026-11 in the same category/);
  assert.match(firstError(d => { d.expenses[0].month = '2026-13'; }), /month "2026-13" is not YYYY-MM/);
  assert.match(firstError(d => { d.expenses[0].amount = '4500'; }), /amount is not a number/);
  assert.match(firstError(d => { d.expenses[1].id = d.expenses[0].id; }), /is used twice/);
  assert.match(firstError(d => { d.categories[1].name = 'food'; d.categories[1].type = 'Expense'; }), /second category named "food" of type Expense/);
  assert.match(firstError(d => { d.categories[0].type = 'Fun'; }), /type "Fun" is not one of/);
  assert.match(firstError(d => { d.goals[0].category_id = id(99); }), /goals\[0\]: category_id/);
  assert.match(firstError(d => { d.loans[0].tenure_months = 0; }), /tenure_months/);
  assert.match(firstError(d => { d.loans[0].prepayments[0].mode = 'both'; }), /mode is not "tenure" or "emi"/);
  assert.match(firstError(d => { d.importRules[0].pattern = 'sw'; }), /pattern must be 3 to 100 characters/);
  assert.match(firstError(d => { d.importRules.push({ ...d.importRules[0], id: id(41), pattern: 'SWIGGY' }); }), /second rule for "SWIGGY"/);
  assert.match(firstError(d => { d.archivedExpenses[0].id = d.expenses[0].id; }), /is used twice/);
});

test('validateBackup lists at most 20 problems', () => {
  const doc = fromFile();
  doc.expenses = Array.from({ length: 50 }, (_, i) => ({ id: `bad-${i}`, month: 'x', category_id: null, type: 'x', amount: null }));
  assert.equal(validateBackup(doc).errors.length, 20);
});

// ── restoreBackup against a scripted stand-in for the database driver ──────────

const EMPTY = { categories: 0, budgetSteps: 0, expenses: 0, expenseTotal: 0, goals: 0, loans: 0, prepayments: 0, rateChanges: 0, importRules: 0, archivedExpenses: 0, netWorthAccounts: 0, netWorthBalances: 0 };

/**
 * Records every query. `countsQueue` answers the "what is in the account"
 * query, in order (before the restore, then after it).
 */
function fakeDb({ countsQueue, tables = { importRules: 1, archive: 1, rateChanges: 1 }, types = ['Expense', 'Income', 'EMI', 'Saving'], settings = null }) {
  const calls = [];
  const request = () => {
    const inputs = {};
    return {
      input(name, _type, value) { inputs[name] = value; },
      async query(sql) {
        calls.push({ sql, inputs });
        if (/OBJECT_ID\('ImportRules', 'U'\) AS importRules/.test(sql)) return { recordset: [tables] };
        if (/AS categories,/.test(sql)) return { recordset: [countsQueue.shift()] };
        if (/SELECT name FROM Types/.test(sql)) return { recordset: types.map(name => ({ name })) };
        if (/SELECT settings FROM UserSettings/.test(sql)) return { recordset: settings ? [{ settings: JSON.stringify(settings) }] : [] };
        return { recordset: [] };
      },
    };
  };
  const writes = () => calls.filter(c => /\b(INSERT INTO|DELETE|UPDATE|CREATE TABLE)\b/.test(c.sql));
  const inserted = (table) => {
    const call = calls.find(c => new RegExp(`INSERT INTO ${table} \\(`).test(c.sql));
    return call ? JSON.parse(call.inputs.rows) : null;
  };
  return { request, calls, writes, inserted };
}

const USER = id(900);

test('restore into an empty account inserts every table, parents first, and verifies the result', async () => {
  const doc = fromFile();
  const db = fakeDb({ countsQueue: [EMPTY, countBackup(doc)] });
  const result = await restoreBackup(db.request, doc, USER);
  assert.deepEqual(result, countBackup(doc));

  const order = db.writes().map(c => (c.sql.match(/INSERT INTO (\w+)|CREATE TABLE (\w+)|(DELETE)|UPDATE (\w+)/) || []).slice(1).find(Boolean));
  assert.deepEqual(order, ['Categories', 'Expenses', 'SavingsGoals', 'Loans', 'LoanPrepayments', 'LoanRateChanges', 'ImportRules', 'Expenses_Archive', 'Expenses_Archive', 'UserSettings']);
  assert.ok(db.writes().every(c => c.inputs.userId === USER));

  assert.equal(db.inserted('Categories').length, 3);
  assert.deepEqual(db.inserted('Categories')[0].is_recurring, 1);          // bits go as 0/1
  assert.equal(db.inserted('Expenses')[0].paid_at, '2026-11-05T10:00:00.000');
  assert.equal(db.inserted('Expenses')[1].paid_at, null);
  assert.deepEqual(db.inserted('LoanPrepayments').map(p => p.loan_id), [id(30)]);
  assert.equal(db.inserted('Loans')[0].prepayments, undefined);
});

test('restore refuses an account that has data unless --replace is given, before writing anything', async () => {
  const doc = fromFile();
  const db = fakeDb({ countsQueue: [{ ...EMPTY, categories: 2 }] });
  await assert.rejects(restoreBackup(db.request, doc, USER), /already has data/);
  assert.equal(db.writes().length, 0);
});

test('with replace, the account is emptied first, children before parents', async () => {
  const doc = fromFile();
  const db = fakeDb({ countsQueue: [{ ...EMPTY, categories: 2, expenses: 9, expenseTotal: 100 }, countBackup(doc)] });
  await restoreBackup(db.request, doc, USER, { replace: true });
  const [first, second] = db.writes();
  const deleted = [...first.sql.matchAll(/DELETE (?:p )?FROM (\w+)/g)].map(m => m[1]);
  assert.deepEqual(deleted, ['ImportRules', 'Expenses_Archive', 'LoanPrepayments', 'Loans', 'SavingsGoals', 'Expenses', 'Categories']);
  assert.match(second.sql, /INSERT INTO Categories/);
});

test('tables that do not exist are neither emptied nor counted', async () => {
  const doc = fromFile(); doc.importRules = []; doc.archivedExpenses = []; doc.loans[0].rateChanges = [];
  const db = fakeDb({ tables: { importRules: null, archive: null, rateChanges: null }, countsQueue: [{ ...EMPTY, expenses: 1 }, countBackup(doc)] });
  await restoreBackup(db.request, doc, USER, { replace: true });
  const sql = db.calls.map(c => c.sql).join('\n');
  assert.equal(/ImportRules WHERE|Expenses_Archive WHERE|INSERT INTO ImportRules|INSERT INTO Expenses_Archive|LoanRateChanges c|INSERT INTO LoanRateChanges/.test(sql), false);
});

test('rules in the file need the ImportRules table; a missing type stops the restore too', async () => {
  const doc = fromFile();
  const noTable = fakeDb({ tables: { importRules: null, archive: 1, rateChanges: 1 }, countsQueue: [EMPTY] });
  await assert.rejects(restoreBackup(noTable.request, doc, USER), /no ImportRules table/);
  assert.equal(noTable.writes().length, 0);

  const noType = fakeDb({ types: ['Expense', 'Income'], countsQueue: [EMPTY] });
  await assert.rejects(restoreBackup(noType.request, doc, USER), /no row for: EMI/);
  assert.equal(noType.writes().length, 0);
});

test('a database that does not match the file afterwards fails the restore', async () => {
  const doc = fromFile();
  const wrong = { ...countBackup(doc), expenses: 2, expenseTotal: 36500.5 };
  const db = fakeDb({ countsQueue: [EMPTY, wrong] });
  await assert.rejects(restoreBackup(db.request, doc, USER), /does not match the backup.*expenses: file 3, database 2.*expenseTotal/);
});

test('settings are restored but the PIN on the account is kept', async () => {
  const doc = fromFile();
  const db = fakeDb({ countsQueue: [EMPTY, countBackup(doc)], settings: { privacy: { defaultMode: 'real', unlockPinHash: 'scrypt$current$pin' } } });
  await restoreBackup(db.request, doc, USER);
  const written = JSON.parse(db.calls.find(c => /UPDATE UserSettings/.test(c.sql)).inputs.settings);
  assert.deepEqual(written, { privacy: { defaultMode: 'hidden', unlockMinutes: 15, demoSeed: 7, unlockPinHash: 'scrypt$current$pin' }, other: { a: 1 } });
});

test('countDifferences compares the total in paise', () => {
  const a = { ...EMPTY, expenseTotal: 0.1 + 0.2 };
  assert.deepEqual(countDifferences(a, { ...EMPTY, expenseTotal: 0.3 }), []);
  assert.deepEqual(countDifferences(a, { ...EMPTY, expenseTotal: 0.31, goals: 1 }), ['expenseTotal', 'goals']);
});

// ── Net Worth accounts (added to the format later) ───────────────────────────

const NW_PARTS = {
  netWorthAccounts: [
    { id: id(70), name: 'Savings account', kind: 'asset', group_key: 'bank', created_at: new Date('2026-09-01T00:00:00.000Z') },
    { id: id(71), name: 'Amex dues', kind: 'liability', group_key: 'card', created_at: null },
  ],
  netWorthBalances: [
    { id: id(72), account_id: id(70).toUpperCase(), month: '2026-09', amount: 200000, created_at: new Date('2026-09-30T00:00:00.000Z') },
    { id: id(73), account_id: id(70), month: '2026-12', amount: 260000.5, created_at: null },
  ],
};
const backupWithNetWorth = () => buildBackup({ ...parts(), ...NW_PARTS }, new Date('2026-12-05T08:00:00.000Z'));
const NW_TABLES = { importRules: 1, archive: 1, rateChanges: 1, netWorth: 1 };

test('net worth accounts carry their balances and are counted', () => {
  const doc = backupWithNetWorth();
  assert.deepEqual(doc.netWorthAccounts, [
    { id: id(70), name: 'Savings account', kind: 'asset', group: 'bank', created_at: '2026-09-01T00:00:00.000Z', balances: [
      { id: id(72), month: '2026-09', amount: 200000, created_at: '2026-09-30T00:00:00.000Z' },
      { id: id(73), month: '2026-12', amount: 260000.5, created_at: null },
    ] },
    { id: id(71), name: 'Amex dues', kind: 'liability', group: 'card', created_at: null, balances: [] },
  ]);
  assert.equal(doc.counts.netWorthAccounts, 2);
  assert.equal(doc.counts.netWorthBalances, 2);
  assert.deepEqual(validateBackup(fromFile(doc)).errors, []);
  assert.deepEqual(backup().netWorthAccounts, [], 'no accounts, or no tables yet: an empty list');
});

test('a backup made before net worth existed still validates and restores', async () => {
  const doc = fromFile();
  delete doc.netWorthAccounts;
  const { errors, counts } = validateBackup(doc);
  assert.deepEqual(errors, []);
  assert.equal(counts.netWorthAccounts, 0);
  const db = fakeDb({ countsQueue: [EMPTY, countBackup(doc)] }); // default tables: no net worth tables either
  await restoreBackup(db.request, doc, USER);
  assert.equal(db.inserted('NetWorthAccounts'), null);
});

test('validateBackup checks net worth accounts', () => {
  const firstError = (change) => { const doc = fromFile(backupWithNetWorth()); change(doc); return validateBackup(doc).errors[0]; };
  assert.match(firstError(d => { d.netWorthAccounts = 'none'; }), /"netWorthAccounts" is not a list/);
  assert.match(firstError(d => { d.netWorthAccounts[0].kind = 'debt'; }), /kind is not "asset" or "liability"/);
  assert.match(firstError(d => { d.netWorthAccounts[0].group = 'Bank!'; }), /group is not valid/);
  assert.match(firstError(d => { d.netWorthAccounts[1].name = 'SAVINGS ACCOUNT'; d.netWorthAccounts[1].kind = 'asset'; }), /second asset named/);
  assert.match(firstError(d => { delete d.netWorthAccounts[1].balances; }), /balances is not a list/);
  assert.match(firstError(d => { d.netWorthAccounts[0].balances[1].month = '2026-09'; }), /second balance for 2026-09/);
  assert.match(firstError(d => { d.netWorthAccounts[0].balances[0].amount = -1; }), /amount is not a number/);
  assert.match(firstError(d => { d.netWorthAccounts[0].balances[0].id = d.netWorthAccounts[1].id; }), /is used twice/);
});

test('restore writes net worth accounts, then their balances, and empties them first with replace', async () => {
  const doc = fromFile(backupWithNetWorth());
  const db = fakeDb({ tables: NW_TABLES, countsQueue: [{ ...EMPTY, netWorthAccounts: 4, netWorthBalances: 9 }, countBackup(doc)] });
  const result = await restoreBackup(db.request, doc, USER, { replace: true });
  assert.equal(result.netWorthAccounts, 2);
  assert.match(db.writes()[0].sql, /DELETE FROM NetWorthAccounts WHERE user_id = @userId/);
  const order = db.writes().map(c => (c.sql.match(/INSERT INTO (\w+)/) || [])[1]).filter(Boolean);
  assert.ok(order.indexOf('NetWorthAccounts') !== -1 && order.indexOf('NetWorthAccounts') < order.indexOf('NetWorthBalances'));
  assert.deepEqual(db.inserted('NetWorthAccounts')[0], { id: id(70), name: 'Savings account', kind: 'asset', group: 'bank', created_at: '2026-09-01T00:00:00.000' });
  assert.deepEqual(db.inserted('NetWorthBalances'), [
    { id: id(72), month: '2026-09', amount: 200000, created_at: '2026-09-30T00:00:00.000', account_id: id(70) },
    { id: id(73), month: '2026-12', amount: 260000.5, created_at: null, account_id: id(70) },
  ]);
});

test('net worth accounts in the file need the tables', async () => {
  const doc = fromFile(backupWithNetWorth());
  const db = fakeDb({ countsQueue: [EMPTY] });
  await assert.rejects(restoreBackup(db.request, doc, USER), /no NetWorthAccounts table/);
  assert.equal(db.writes().length, 0);
});

// ── Budget history (added to the format later, like rate changes) ────────────

import { budgetStepsToRestore } from '../src/utils/backupFormat.mjs';

const STEPS = [
  { id: id(60), category_id: FOOD.toUpperCase(), month: '2026-03', amount: 5000, created_at: new Date('2026-03-02T00:00:00.000Z') },
  { id: id(61), category_id: FOOD, month: '2026-09', amount: 6000, created_at: null },
  { id: id(62), category_id: SALARY, month: '2026-01', amount: null, created_at: null },
];
const backupWithSteps = () => buildBackup({ ...parts(), budgetSteps: STEPS }, new Date('2026-12-05T08:00:00.000Z'));
const ALL_TABLES = { importRules: 1, archive: 1, rateChanges: 1, budgets: 1 };

test('budget steps are nested under their category and counted', () => {
  const doc = backupWithSteps();
  assert.deepEqual(doc.categories[0].budgetSteps, [
    { id: id(60), month: '2026-03', amount: 5000, created_at: '2026-03-02T00:00:00.000Z' },
    { id: id(61), month: '2026-09', amount: 6000, created_at: null },
  ]);
  assert.deepEqual(doc.categories[1].budgetSteps, [], 'a category without steps still says so');
  assert.deepEqual(doc.categories[2].budgetSteps, [{ id: id(62), month: '2026-01', amount: null, created_at: null }]);
  assert.equal(doc.counts.budgetSteps, 3);
  assert.deepEqual(validateBackup(fromFile(doc)).errors, []);
});

test('without the table the backup says nothing about budget history', () => {
  const doc = backup(); // parts() has no budgetSteps, as when CategoryBudgets does not exist
  assert.equal('budgetSteps' in doc.categories[0], false);
  assert.equal(doc.counts.budgetSteps, 0);
});

test('validateBackup checks budget steps', () => {
  const firstError = (change) => { const doc = fromFile(backupWithSteps()); change(doc); return validateBackup(doc).errors[0]; };
  assert.match(firstError(d => { d.categories[0].budgetSteps = 'none'; }), /budgetSteps is not a list/);
  assert.match(firstError(d => { d.categories[0].budgetSteps[0].month = '2026-3'; }), /budgetSteps\[0\]: month is not YYYY-MM/);
  assert.match(firstError(d => { d.categories[0].budgetSteps[0].amount = '5000'; }), /amount is not a number/);
  assert.match(firstError(d => { d.categories[0].budgetSteps[1].month = '2026-03'; }), /second budget for 2026-03/);
  assert.match(firstError(d => { d.categories[0].budgetSteps[0].id = d.categories[1].id; }), /is used twice/);
});

test('the steps to restore: those in the file, or one made for a budget from an older file', () => {
  const withSteps = fromFile(backupWithSteps());
  assert.deepEqual(budgetStepsToRestore(withSteps).map(b => [b.id, b.category_id, b.month, b.amount]), [
    [id(60), FOOD, '2026-03', 5000], [id(61), FOOD, '2026-09', 6000], [id(62), SALARY, '2026-01', null],
  ]);

  // An older file: Food has a budget of 6000 and its first entry is in 2026-11
  const older = fromFile();
  assert.deepEqual(budgetStepsToRestore(older), [{ id: null, category_id: FOOD, month: '2026-11', amount: 6000, created_at: null }]);
  // No entry for the category: the month the backup was made
  older.expenses = older.expenses.filter(e => e.category_id !== FOOD);
  assert.equal(budgetStepsToRestore(older)[0].month, '2026-12');
  // A category that lists no steps gets none made up, even with a budget
  older.categories[0].budgetSteps = [];
  assert.deepEqual(budgetStepsToRestore(older), []);
});

test('restore writes budget steps right after the categories, which go in without the nested list', async () => {
  const doc = fromFile(backupWithSteps());
  const db = fakeDb({ tables: ALL_TABLES, countsQueue: [EMPTY, countBackup(doc)] });
  const result = await restoreBackup(db.request, doc, USER);
  assert.equal(result.budgetSteps, 3);
  const order = db.writes().map(c => (c.sql.match(/INSERT INTO (\w+)/) || [])[1]).filter(Boolean);
  assert.deepEqual(order.slice(0, 3), ['Categories', 'CategoryBudgets', 'Expenses']);
  assert.equal(db.inserted('Categories')[0].budgetSteps, undefined);
  assert.deepEqual(db.inserted('CategoryBudgets')[0], { id: id(60), category_id: FOOD, month: '2026-03', amount: 5000, created_at: '2026-03-02T00:00:00.000' });
});

test('an older backup gets a budget step made for each budget, and the count is checked against that', async () => {
  const doc = fromFile(); // no budgetSteps anywhere; Food has a budget
  const db = fakeDb({ tables: ALL_TABLES, countsQueue: [EMPTY, { ...countBackup(doc), budgetSteps: 1 }] });
  await restoreBackup(db.request, doc, USER);
  assert.deepEqual(db.inserted('CategoryBudgets'), [{ id: null, category_id: FOOD, month: '2026-11', amount: 6000, created_at: null }]);

  // If that row did not arrive, the restore fails
  const missing = fakeDb({ tables: ALL_TABLES, countsQueue: [EMPTY, countBackup(doc)] });
  await assert.rejects(restoreBackup(missing.request, doc, USER), /budgetSteps: file 1, database 0/);
});

test('budget history in the file needs the CategoryBudgets table; an older file restores without it', async () => {
  const doc = fromFile(backupWithSteps());
  const noTable = fakeDb({ countsQueue: [EMPTY] }); // default tables: no budgets
  await assert.rejects(restoreBackup(noTable.request, doc, USER), /no CategoryBudgets table/);
  assert.equal(noTable.writes().length, 0);

  const older = fromFile();
  const db = fakeDb({ countsQueue: [EMPTY, countBackup(older)] });
  await restoreBackup(db.request, older, USER);
  assert.equal(db.inserted('CategoryBudgets'), null, 'migration 011 makes the rows when it runs');
});

// ── Loan rate changes (added to the format after the first backups) ───────────

test('rate changes are nested under their loan and counted', () => {
  const doc = backup();
  assert.deepEqual(doc.loans[0].rateChanges, [{ id: id(32), month: '2025-04', annual_rate: 9.15, mode: 'emi', created_at: '2025-04-02T00:00:00.000Z' }]);
  assert.equal(countBackup(doc).rateChanges, 1);
  assert.deepEqual(validateBackup(fromFile(doc)).errors, []);
});

test('a backup made before rate changes existed still validates and restores', async () => {
  const doc = fromFile();
  delete doc.loans[0].rateChanges;
  const { errors, counts } = validateBackup(doc);
  assert.deepEqual(errors, []);
  assert.equal(counts.rateChanges, 0);

  // Restores into a database that does not have the table either
  const db = fakeDb({ tables: { importRules: 1, archive: 1, rateChanges: null }, countsQueue: [EMPTY, countBackup(doc)] });
  await restoreBackup(db.request, doc, USER);
  assert.equal(db.inserted('LoanRateChanges'), null);
  assert.equal(db.inserted('Loans').length, 1);
});

test('validateBackup checks rate changes', () => {
  const firstError = (change) => { const doc = fromFile(); change(doc); return validateBackup(doc).errors[0] || ''; };
  assert.match(firstError(d => { d.loans[0].rateChanges = 'none'; }), /rateChanges is not a list/);
  assert.match(firstError(d => { d.loans[0].rateChanges[0].month = '2025-4'; }), /rateChanges\[0\]: month is not YYYY-MM/);
  assert.match(firstError(d => { d.loans[0].rateChanges[0].annual_rate = '9'; }), /annual_rate is not a number/);
  assert.match(firstError(d => { d.loans[0].rateChanges[0].mode = 'both'; }), /mode is not "tenure" or "emi"/);
  assert.match(firstError(d => { d.loans[0].rateChanges.push({ ...d.loans[0].rateChanges[0], id: id(33) }); }), /second rate change for 2025-04/);
  assert.match(firstError(d => { d.loans[0].rateChanges[0].id = d.loans[0].id; }), /is used twice/);
});

test('restore inserts rate changes after their loans and without the nested lists', async () => {
  const doc = fromFile();
  const db = fakeDb({ countsQueue: [EMPTY, countBackup(doc)] });
  await restoreBackup(db.request, doc, USER);
  assert.deepEqual(db.inserted('LoanRateChanges'), [{ id: id(32), month: '2025-04', annual_rate: 9.15, mode: 'emi', created_at: '2025-04-02T00:00:00.000', loan_id: id(30) }]);
  assert.equal(db.inserted('Loans')[0].rateChanges, undefined);
  const order = db.writes().map(c => (c.sql.match(/INSERT INTO (\w+)/) || [])[1]).filter(Boolean);
  assert.ok(order.indexOf('Loans') < order.indexOf('LoanRateChanges'));
});

test('rate changes in the file need the LoanRateChanges table', async () => {
  const doc = fromFile();
  const db = fakeDb({ tables: { importRules: 1, archive: 1, rateChanges: null }, countsQueue: [EMPTY] });
  await assert.rejects(restoreBackup(db.request, doc, USER), /no LoanRateChanges table/);
  assert.equal(db.writes().length, 0);
});

test('with replace, rate changes are deleted before their loans', async () => {
  const doc = fromFile();
  const db = fakeDb({ countsQueue: [{ ...EMPTY, loans: 1, rateChanges: 2 }, countBackup(doc)] });
  await restoreBackup(db.request, doc, USER, { replace: true });
  const wipe = db.writes()[0].sql;
  assert.ok(wipe.indexOf('DELETE c FROM LoanRateChanges') !== -1);
  assert.ok(wipe.indexOf('DELETE c FROM LoanRateChanges') < wipe.indexOf('DELETE FROM Loans'));
});

test('a check without --apply never fails, whether or not the account has data', () => {
  // The check is the first thing run against a live account, so it has to report, not refuse
  for (const replace of [false, true]) {
    const full = nextStep({ apply: false, replace, occupied: true });
    assert.equal(full.action, 'report');
    assert.match(full.message, /Nothing changed/);
    assert.match(full.message, /--apply --replace/);
    const empty = nextStep({ apply: false, replace, occupied: false });
    assert.equal(empty.action, 'report');
    assert.doesNotMatch(empty.message, /--replace/);
  }
});

test('--apply on an account with data needs --replace', () => {
  assert.equal(nextStep({ apply: true, replace: false, occupied: true }).action, 'refuse');
  assert.equal(nextStep({ apply: true, replace: true, occupied: true }).action, 'restore');
  assert.equal(nextStep({ apply: true, replace: false, occupied: false }).action, 'restore');
});

test('the confirmation question gives the typed answer, and null when the input ends without one', async () => {
  const { ask } = await import('../scripts/restore-backup.js');
  const { Readable, Writable } = await import('node:stream');
  const quiet = () => new Writable({ write(chunk, encoding, done) { done(); } });
  assert.equal(await ask('Sure? ', Readable.from(['restore\n']), quiet()), 'restore');
  assert.equal(await ask('Sure? ', Readable.from(['no\n']), quiet()), 'no');
  // A piped answer without a line ending still counts
  assert.equal(await ask('Sure? ', Readable.from(['restore']), quiet()), 'restore');
  // No terminal: a script, a scheduler or a closed pipe
  assert.equal(await ask('Sure? ', Readable.from([]), quiet()), null);
});

// ── Restoring from inside the app (POST /api/backup/restore) ────────────────────

import { settingsForRestore } from '../src/utils/backupFormat.mjs';

test('the app takes only the privacy choices it knows from a file, each checked', () => {
  assert.deepEqual(
    settingsForRestore({ privacy: { defaultMode: 'demo', maskCategoryNames: true, unlockMinutes: 30, demoSeed: 7, unlockPinHash: 'scrypt$x$y', extra: 1 }, other: { a: 1 } }),
    { privacy: { defaultMode: 'demo', maskCategoryNames: true, unlockMinutes: 30, demoSeed: 7 } }
  );
  // Values Settings would refuse are left out, so the account's defaults apply
  assert.deepEqual(
    settingsForRestore({ privacy: { defaultMode: 'open', maskCategoryNames: 'yes', unlockMinutes: 100000, demoSeed: -1 } }),
    { privacy: {} }
  );
  assert.deepEqual(settingsForRestore({ privacy: { unlockMinutes: 1.5, demoSeed: '7' } }), { privacy: {} });
  assert.deepEqual(settingsForRestore({ privacy: 'x' }), { privacy: {} });
  for (const none of [null, undefined, 'text', 5, []]) assert.equal(settingsForRestore(none), null);
});

test('a PIN hash put into a file is never taken over', async () => {
  const doc = fromFile();
  doc.settings.privacy.unlockPinHash = 'scrypt$from$file';
  // The account has no PIN: it still has none afterwards
  const noPin = fakeDb({ countsQueue: [EMPTY, countBackup(doc)], settings: { privacy: { defaultMode: 'real' } } });
  await restoreBackup(noPin.request, doc, USER);
  assert.equal('unlockPinHash' in JSON.parse(noPin.calls.find(c => /UPDATE UserSettings/.test(c.sql)).inputs.settings).privacy, false);
  // The account has one: it keeps its own
  const withPin = fakeDb({ countsQueue: [EMPTY, countBackup(doc)], settings: { privacy: { unlockPinHash: 'scrypt$current$pin' } } });
  await restoreBackup(withPin.request, doc, USER);
  assert.equal(JSON.parse(withPin.calls.find(c => /UPDATE UserSettings/.test(c.sql)).inputs.settings).privacy.unlockPinHash, 'scrypt$current$pin');
});

test('with cleanSettings only what it returns is written, plus the account\'s PIN', async () => {
  const doc = fromFile();
  const db = fakeDb({ countsQueue: [EMPTY, countBackup(doc)], settings: { privacy: { unlockPinHash: 'scrypt$current$pin' } } });
  await restoreBackup(db.request, doc, USER, { cleanSettings: settingsForRestore });
  const written = JSON.parse(db.calls.find(c => /UPDATE UserSettings/.test(c.sql)).inputs.settings);
  assert.deepEqual(written, { privacy: { defaultMode: 'hidden', unlockMinutes: 15, demoSeed: 7, unlockPinHash: 'scrypt$current$pin' } });
});

test('without leave to create tables, archived entries need the archive table to exist', async () => {
  const doc = fromFile();
  const missing = fakeDb({ countsQueue: [EMPTY], tables: { importRules: 1, archive: null, rateChanges: 1 } });
  await assert.rejects(
    restoreBackup(missing.request, doc, USER, { createArchiveTable: false }),
    (err) => err.code === 'schema' && /no Expenses_Archive table/.test(err.message)
  );
  assert.equal(missing.writes().length, 0);

  // With the table there, nothing is created
  const present = fakeDb({ countsQueue: [EMPTY, countBackup(doc)] });
  await restoreBackup(present.request, doc, USER, { createArchiveTable: false });
  assert.ok(present.inserted('Expenses_Archive'));

  // A file without archived entries does not need the table
  const plain = fromFile(buildBackup({ ...parts(), archivedExpenses: [] }));
  const db = fakeDb({ countsQueue: [EMPTY, countBackup(plain)], tables: { importRules: 1, archive: null, rateChanges: 1 } });
  await restoreBackup(db.request, plain, USER, { createArchiveTable: false });
  assert.equal(db.calls.some(c => /Expenses_Archive \(/.test(c.sql)), false);
});

test('each way a restore stops has its own code', async () => {
  const doc = fromFile();
  const code = (promise) => promise.then(() => 'none', err => err.code);
  assert.equal(await code(restoreBackup(fakeDb({ countsQueue: [{ ...EMPTY, expenses: 1 }] }).request, doc, USER)), 'occupied');
  assert.equal(await code(restoreBackup(fakeDb({ countsQueue: [EMPTY], tables: { importRules: null, archive: 1, rateChanges: 1 } }).request, doc, USER)), 'schema');
  assert.equal(await code(restoreBackup(fakeDb({ countsQueue: [EMPTY], types: ['Expense'] }).request, doc, USER)), 'schema');
  assert.equal(await code(restoreBackup(fakeDb({ countsQueue: [EMPTY, { ...countBackup(doc), goals: 0 }] }).request, doc, USER)), 'mismatch');
});
