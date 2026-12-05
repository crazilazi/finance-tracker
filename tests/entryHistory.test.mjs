import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffVersions, describeHistory, changeText } from '../src/utils/entryHistory.mjs';

const CAT_A = '11111111-1111-4111-8111-111111111111';
const CAT_B = '22222222-2222-4222-8222-222222222222';

const version = (auditId, action, at, over = {}) => ({
  auditId, action, at, uuid: 'e1', month: '2026-03', categoryId: CAT_A, category: 'Groceries',
  type: 'Expense', amount: 1200, tags: null, sheet: null, paidAt: null, ...over,
});

test('diffVersions lists only the fields that differ', () => {
  const before = version('a1', 'INSERT', '2026-03-01T10:00:00.000Z');
  const after = version('a2', 'UPDATE', '2026-03-02T10:00:00.000Z', { amount: 1500, tags: 'weekly shop' });
  assert.deepEqual(diffVersions(before, after), [
    { field: 'amount', from: 1200, to: 1500 },
    { field: 'tags', from: '', to: 'weekly shop' },
  ]);
});

test('diffVersions treats null and empty notes as the same, and equal amounts of different types as the same', () => {
  const before = version('a1', 'INSERT', '2026-03-01T10:00:00.000Z', { tags: null, sheet: '', amount: 1200 });
  const after = version('a2', 'UPDATE', '2026-03-02T10:00:00.000Z', { tags: '', sheet: null, amount: '1200.00' });
  assert.deepEqual(diffVersions(before, after), []);
});

test('diffVersions compares categories by id, so two deleted categories still differ', () => {
  const before = version('a1', 'INSERT', '2026-03-01T10:00:00.000Z', { category: null, categoryId: CAT_A });
  const after = version('a2', 'UPDATE', '2026-03-02T10:00:00.000Z', { category: null, categoryId: CAT_B });
  assert.deepEqual(diffVersions(before, after), [{ field: 'category', from: null, to: null }]);
  // Same id in a different letter case is the same category
  assert.deepEqual(diffVersions(before, { ...before, categoryId: CAT_A.toUpperCase() }), []);
});

test('diffVersions reports paid, pending and a changed paid date', () => {
  const pending = version('a1', 'INSERT', '2026-03-01T10:00:00.000Z');
  const paid = version('a2', 'UPDATE', '2026-03-05T10:00:00.000Z', { paidAt: '2026-03-05T10:00:00.000Z' });
  assert.deepEqual(diffVersions(pending, paid), [{ field: 'paid', from: null, to: '2026-03-05T10:00:00.000Z' }]);
  assert.deepEqual(diffVersions(paid, pending), [{ field: 'paid', from: '2026-03-05T10:00:00.000Z', to: null }]);
  // A Date object and the same instant as text are equal
  assert.deepEqual(diffVersions(paid, { ...paid, paidAt: new Date('2026-03-05T10:00:00.000Z') }), []);
});

test('describeHistory returns events newest first whatever order the rows arrive in', () => {
  const rows = [
    version('a2', 'UPDATE', '2026-03-02T10:00:00.000Z', { amount: 1500 }),
    version('a3', 'DELETE', '2026-03-09T10:00:00.000Z', { amount: 1500 }),
    version('a1', 'INSERT', '2026-03-01T10:00:00.000Z'),
  ];
  const events = describeHistory(rows);
  assert.deepEqual(events.map(e => [e.auditId, e.kind]), [['a3', 'deleted'], ['a2', 'changed'], ['a1', 'created']]);
  assert.deepEqual(events[1].changes, [{ field: 'amount', from: 1200, to: 1500 }]);
  assert.equal(events[0].values.amount, 1500);
  assert.equal(events[2].at, '2026-03-01T10:00:00.000Z');
});

test('describeHistory leaves out updates that changed nothing', () => {
  const events = describeHistory([
    version('a1', 'INSERT', '2026-03-01T10:00:00.000Z'),
    version('a2', 'UPDATE', '2026-03-02T10:00:00.000Z'),
    version('a3', 'UPDATE', '2026-03-03T10:00:00.000Z', { amount: 900 }),
  ]);
  assert.deepEqual(events.map(e => e.auditId), ['a3', 'a1']);
  // The change is measured against the unchanged save before it
  assert.deepEqual(events[0].changes, [{ field: 'amount', from: 1200, to: 900 }]);
});

test('describeHistory calls an insert after a delete a restore', () => {
  const events = describeHistory([
    version('a1', 'INSERT', '2026-03-01T10:00:00.000Z'),
    version('a2', 'DELETE', '2026-03-02T10:00:00.000Z'),
    version('a3', 'INSERT', '2026-03-04T10:00:00.000Z'),
  ]);
  assert.deepEqual(events.map(e => e.kind), ['restored', 'deleted', 'created']);
  assert.deepEqual(events[0].changes, []);
});

test('describeHistory orders a delete and re-insert with the same timestamp as delete first', () => {
  const at = '2026-03-02T10:00:00.000Z';
  const events = describeHistory([
    version('a3', 'INSERT', at),
    version('a2', 'DELETE', at),
    version('a1', 'INSERT', '2026-03-01T10:00:00.000Z'),
  ]);
  assert.deepEqual(events.map(e => [e.auditId, e.kind]), [['a3', 'restored'], ['a2', 'deleted'], ['a1', 'created']]);
});

test('describeHistory marks an update with nothing before it as not comparable', () => {
  // The list was cut off: the oldest row given is an update
  const events = describeHistory([version('a9', 'UPDATE', '2026-03-02T10:00:00.000Z', { amount: 700 })]);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'changed');
  assert.equal(events[0].changes, null);
});

test('describeHistory copes with no rows', () => {
  assert.deepEqual(describeHistory([]), []);
  assert.deepEqual(describeHistory(null), []);
});

test('changeText writes one readable line per change', () => {
  assert.equal(changeText({ field: 'amount', from: 1200, to: 150000 }), 'Amount ₹1,200 → ₹1,50,000');
  assert.equal(changeText({ field: 'month', from: '2026-03', to: '2026-04' }), 'Month 2026-03 → 2026-04');
  assert.equal(changeText({ field: 'category', from: 'Groceries', to: null }), 'Category Groceries → (deleted category)');
  assert.equal(changeText({ field: 'type', from: 'Expense', to: 'EMI' }), 'Type Expense → EMI');
  assert.equal(changeText({ field: 'tags', from: '', to: 'weekly shop' }), 'Notes none → "weekly shop"');
  assert.equal(changeText({ field: 'sheet', from: 'Jan', to: '' }), 'Sheet "Jan" → none');
});

test('changeText uses the words of the entry type for paid changes', () => {
  const to = '2026-03-05T10:00:00.000Z';
  assert.equal(changeText({ field: 'paid', from: null, to }), 'Marked paid (2026-03-05)');
  assert.equal(changeText({ field: 'paid', from: to, to: null }), 'Marked pending');
  assert.equal(changeText({ field: 'paid', from: null, to }, {}, { done: 'Received', pending: 'Expected' }), 'Marked received (2026-03-05)');
  assert.equal(changeText({ field: 'paid', from: to, to: '2026-03-07T10:00:00.000Z' }, { date: (d) => d.slice(5, 10) }), 'Paid date 03-05 → 03-07');
});

test('changeText accepts replacement formatters', () => {
  const format = { amount: (n) => `Rs ${n}`, month: (m) => m.replace('-', '/') };
  assert.equal(changeText({ field: 'amount', from: 1, to: 2 }, format), 'Amount Rs 1 → Rs 2');
  assert.equal(changeText({ field: 'month', from: '2026-03', to: '2026-04' }, format), 'Month 2026/03 → 2026/04');
});
