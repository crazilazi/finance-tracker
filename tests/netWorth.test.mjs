import test from 'node:test';
import assert from 'node:assert/strict';
import { balanceAt, loanBalanceAt, buildNetWorth, groupLabel, isValidGroup, groupsFor } from '../src/utils/netWorth.mjs';

test('a month without a balance carries the last earlier one forward', () => {
  const balances = [{ month: '2026-09', amount: 120000 }, { month: '2026-06', amount: '100000.50' }, { month: '2026-11', amount: 0 }];
  assert.equal(balanceAt(balances, '2026-05'), null, 'nothing before the first balance');
  assert.deepEqual(balanceAt(balances, '2026-06'), { amount: 100000.5, month: '2026-06' });
  assert.deepEqual(balanceAt(balances, '2026-08'), { amount: 100000.5, month: '2026-06' });
  assert.deepEqual(balanceAt(balances, '2026-10'), { amount: 120000, month: '2026-09' });
  assert.deepEqual(balanceAt(balances, '2026-12'), { amount: 0, month: '2026-11' }, 'a zero balance is a balance: the account was emptied');
  assert.equal(balanceAt([], '2026-12'), null);
});

test('a loan owes nothing before its first EMI or after its last', () => {
  const schedule = [{ month: '2026-03', closing: 90000 }, { month: '2026-04', closing: 60000 }, { month: '2026-05', closing: 30000 }, { month: '2026-06', closing: 0 }];
  assert.equal(loanBalanceAt(schedule, '2026-02'), 0);
  assert.equal(loanBalanceAt(schedule, '2026-03'), 90000);
  assert.equal(loanBalanceAt(schedule, '2026-05'), 30000);
  assert.equal(loanBalanceAt(schedule, '2026-06'), 0);
  assert.equal(loanBalanceAt(schedule, '2026-07'), 0);
  assert.equal(loanBalanceAt([], '2026-05'), 0);
});

test('groups belong to a kind', () => {
  assert.equal(isValidGroup('asset', 'gold'), true);
  assert.equal(isValidGroup('liability', 'gold'), false);
  assert.equal(isValidGroup('liability', 'card'), true);
  assert.equal(groupLabel('asset', 'retirement'), 'PF, PPF and NPS');
  assert.equal(groupLabel('liability', 'nonsense'), 'Other');
  assert.equal(groupsFor('liability').length, 3);
});

const MONTHS = ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
const ACCOUNTS = [
  { id: 'a1', name: 'Savings account', kind: 'asset', group: 'bank', balances: [{ id: 'b1', month: '2026-09', amount: 200000 }, { id: 'b2', month: '2026-12', amount: 260000 }] },
  { id: 'a2', name: 'Mutual funds', kind: 'asset', group: 'investment', balances: [{ id: 'b3', month: '2026-10', amount: 500000 }] },
  { id: 'a3', name: 'Amex', kind: 'liability', group: 'card', balances: [{ id: 'b4', month: '2026-11', amount: 40000 }] },
  { id: 'a4', name: 'Not started', kind: 'asset', group: 'gold', balances: [] },
];
const LOANS = [
  { id: 'l1', name: 'Home', balances: { '2026-08': 0, '2026-09': 0, '2026-10': 3000000, '2026-11': 2990000, '2026-12': 2980000 } },
  { id: 'l2', name: 'Closed years ago', balances: { '2026-08': 0, '2026-12': 0 } },
];

test('the series adds assets, subtracts liabilities and loans, month by month', () => {
  const { series, firstTracked } = buildNetWorth({ accounts: ACCOUNTS, loans: LOANS, months: MONTHS });
  assert.deepEqual(series, [
    { month: '2026-08', assets: 0, liabilities: 0, net: 0, tracked: false },
    { month: '2026-09', assets: 200000, liabilities: 0, net: 200000, tracked: true },
    { month: '2026-10', assets: 700000, liabilities: 3000000, net: -2300000, tracked: true },
    { month: '2026-11', assets: 700000, liabilities: 3030000, net: -2330000, tracked: true },
    { month: '2026-12', assets: 760000, liabilities: 3020000, net: -2260000, tracked: true },
  ]);
  assert.equal(firstTracked, 1);
});

test('each account shows its latest balance, when it is from, and the change in the last month', () => {
  const { accounts, loans } = buildNetWorth({ accounts: ACCOUNTS, loans: LOANS, months: MONTHS });
  const by = Object.fromEntries(accounts.map(a => [a.name, a]));
  assert.deepEqual([by['Savings account'].current, by['Savings account'].asOf, by['Savings account'].carried, by['Savings account'].change], [260000, '2026-12', false, 60000]);
  assert.deepEqual([by['Mutual funds'].current, by['Mutual funds'].asOf, by['Mutual funds'].carried, by['Mutual funds'].change], [500000, '2026-10', true, 0]);
  assert.deepEqual([by['Not started'].current, by['Not started'].asOf, by['Not started'].carried, by['Not started'].change], [null, null, false, null]);
  assert.deepEqual(accounts.map(a => a.name), ['Mutual funds', 'Savings account', 'Amex', 'Not started'], 'largest first, untracked last');
  assert.deepEqual(loans, [{ id: 'l1', name: 'Home', current: 2980000, change: -10000 }], 'a loan that owed nothing in these months is left out');
});

test('totals, changes and groups describe the last month', () => {
  const { totals, change, groups } = buildNetWorth({ accounts: ACCOUNTS, loans: LOANS, months: MONTHS });
  assert.deepEqual(totals, { assets: 760000, liabilities: 3020000, net: -2260000 });
  assert.deepEqual(change, { month: 70000, range: -2460000, rangeFrom: '2026-09' });
  assert.deepEqual(groups, [
    { kind: 'asset', key: 'investment', label: 'Mutual funds and stocks', total: 500000 },
    { kind: 'asset', key: 'bank', label: 'Bank and deposits', total: 260000 },
    { kind: 'liability', key: 'loan', label: 'Loan', total: 2980000 },
    { kind: 'liability', key: 'card', label: 'Credit card', total: 40000 },
  ]);
});

test('nothing recorded yet', () => {
  const out = buildNetWorth({ accounts: [], loans: [], months: MONTHS });
  assert.equal(out.firstTracked, -1);
  assert.deepEqual(out.totals, { assets: 0, liabilities: 0, net: 0 });
  assert.deepEqual(out.change, { month: null, range: null, rangeFrom: null });
  assert.deepEqual(out.groups, []);
  assert.deepEqual(buildNetWorth({}).series, []);
});

test('a first balance this month has nothing to be compared with', () => {
  const out = buildNetWorth({ accounts: [{ id: 'x', name: 'New', kind: 'asset', group: 'cash', balances: [{ month: '2026-12', amount: 5000 }] }], months: MONTHS });
  assert.deepEqual(out.change, { month: null, range: null, rangeFrom: null });
  assert.equal(out.accounts[0].change, null);
  assert.equal(out.totals.net, 5000);
});

test('a loan stays listed when its amounts are hidden, and drops out once nothing is owed in the period', () => {
  const hidden = { id: 'h', name: 'Home', balances: { '2026-10': null, '2026-11': null, '2026-12': null } };
  const closed = { id: 'c', name: 'Car', balances: { '2026-10': 0, '2026-11': 0, '2026-12': 0 } };
  const out = buildNetWorth({ accounts: [], loans: [hidden, closed], months: ['2026-10', '2026-11', '2026-12'] });
  assert.deepEqual(out.loans.map(l => l.name), ['Home']);
  assert.equal(out.totals.liabilities, 0);
  assert.equal(out.firstTracked, -1);
});
