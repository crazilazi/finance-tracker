import test from 'node:test';
import assert from 'node:assert/strict';
import { reminderEvents, reminderDigest, MAX_LINES } from '../src/utils/reminderDigest.mjs';

const CARD = { categoryId: 'AAAAAAAA-0000-4000-8000-000000000001', category: 'HDFC Card', dueDate: '2026-12-10', paidThisMonth: false };
const base = (extra = {}) => ({ asOf: '2026-12-07', yearly: [], cards: [], budgets: [], unpaid: [], ...extra });
const texts = (r, o) => reminderEvents(r, o).map(e => e.text);
const keys = (r, o) => reminderEvents(r, o).map(e => e.key);

test('nothing to say gives no events and no notification', () => {
  assert.deepEqual(reminderEvents(base()), []);
  assert.deepEqual(reminderEvents(null), []);
  assert.equal(reminderDigest([]), null);
});

test('a card is announced 3 days before, the day before and on the day', () => {
  assert.deepEqual(texts(base({ cards: [{ ...CARD, daysUntil: 4 }] })), []);
  assert.deepEqual(texts(base({ cards: [{ ...CARD, daysUntil: 3 }] })), ['HDFC Card is due in 3 days']);
  assert.deepEqual(texts(base({ cards: [{ ...CARD, daysUntil: 2 }] })), ['HDFC Card is due in 2 days']);
  assert.deepEqual(texts(base({ cards: [{ ...CARD, daysUntil: 1 }] })), ['HDFC Card is due tomorrow']);
  assert.deepEqual(texts(base({ cards: [{ ...CARD, daysUntil: 0 }] })), ['HDFC Card is due today']);
});

test('each card stage has its own key, shared by the days inside the stage', () => {
  const key = (daysUntil) => keys(base({ cards: [{ ...CARD, daysUntil }] }))[0];
  assert.equal(key(3), 'card:aaaaaaaa-0000-4000-8000-000000000001:2026-12-10:d3');
  assert.equal(key(2), key(3));
  assert.notEqual(key(1), key(3));
  assert.notEqual(key(0), key(1));
  // next month's bill is a different moment
  assert.notEqual(keys(base({ cards: [{ ...CARD, dueDate: '2027-01-10', daysUntil: 3 }] }))[0], key(3));
});

test('a card whose bill is marked paid this month is left out', () => {
  assert.deepEqual(reminderEvents(base({ cards: [{ ...CARD, daysUntil: 1, paidThisMonth: true }] })), []);
});

test('a yearly item is announced the month before and in its month', () => {
  const item = { categoryId: 'B1', category: 'Car insurance', nextMonth: '2027-01' };
  assert.deepEqual(texts(base({ yearly: [{ ...item, monthsAway: 2 }] })), []);
  assert.deepEqual(texts(base({ yearly: [{ ...item, monthsAway: 1 }] })), ['Car insurance is due next month']);
  assert.deepEqual(texts(base({ yearly: [{ ...item, monthsAway: 0 }] })), ['Car insurance is due this month']);
  assert.deepEqual(texts(base({ yearly: [{ ...item, monthsAway: -1 }] })), ['Car insurance was due last month']);
  assert.deepEqual(keys(base({ yearly: [{ ...item, monthsAway: 1 }] })), ['yearly:b1:2027-01:next']);
  // "this month" and "overdue" are the same stage: one notification, not two
  assert.deepEqual(keys(base({ yearly: [{ ...item, monthsAway: 0 }] })), keys(base({ yearly: [{ ...item, monthsAway: -1 }] })));
});

test('a budget is announced at 80% and again when it is exceeded', () => {
  const b = { categoryId: 'C1', category: 'Groceries', month: '2026-12' };
  assert.deepEqual(texts(base({ budgets: [{ ...b, pct: 79 }] })), []);
  assert.deepEqual(texts(base({ budgets: [{ ...b, pct: 80 }] })), ['Groceries is close to its budget']);
  assert.deepEqual(texts(base({ budgets: [{ ...b, pct: 100 }] })), ['Groceries is over its budget']);
  assert.deepEqual(keys(base({ budgets: [{ ...b, pct: 95 }] })), ['budget:c1:2026-12:near']);
  assert.deepEqual(keys(base({ budgets: [{ ...b, pct: 140 }] })), ['budget:c1:2026-12:over']);
});

test('unpaid entries are mentioned from the 15th and in the last three days', () => {
  const unpaid = [{ uuid: 1 }, { uuid: 2 }, { uuid: 3 }];
  const on = (asOf, list = unpaid) => reminderEvents(base({ asOf, unpaid: list }));
  assert.deepEqual(on('2026-12-14'), []);
  assert.deepEqual(on('2026-12-15'), [{ key: 'unpaid:2026-12:mid', text: '3 entries for December are still unpaid' }]);
  assert.deepEqual(on('2026-12-28').map(e => e.key), ['unpaid:2026-12:mid']);
  assert.deepEqual(on('2026-12-29').map(e => e.key), ['unpaid:2026-12:end']);
  assert.deepEqual(on('2026-12-31').map(e => e.key), ['unpaid:2026-12:end']);
  // months of other lengths
  assert.deepEqual(on('2027-02-25').map(e => e.key), ['unpaid:2027-02:mid']);
  assert.deepEqual(on('2027-02-26').map(e => e.key), ['unpaid:2027-02:end']);
  assert.deepEqual(on('2028-02-26').map(e => e.key), ['unpaid:2028-02:mid']);
  assert.deepEqual(on('2028-02-27').map(e => e.key), ['unpaid:2028-02:end']);
  assert.deepEqual(on('2026-12-20', [{ uuid: 1 }]).map(e => e.text), ['1 entry for December is still unpaid']);
  assert.deepEqual(on('2026-12-20', []), []);
});

test('no text ever carries an amount, whatever the reminders hold', () => {
  const all = base({
    asOf: '2026-12-30',
    cards: [{ ...CARD, daysUntil: 1, lastAmount: 48211.55 }],
    yearly: [{ categoryId: 'B1', category: 'Car insurance', nextMonth: '2026-12', monthsAway: 0, lastAmount: 23999 }],
    budgets: [{ categoryId: 'C1', category: 'Groceries', month: '2026-12', pct: 131, spent: 13100, budget: 10000 }],
    unpaid: [{ uuid: 1, category: 'Rent', amount: 35000 }],
  });
  const body = reminderDigest(reminderEvents(all)).body;
  for (const secret of ['48211', '23999', '13100', '10000', '35000', '131', '₹']) assert.ok(!body.includes(secret), `${secret} in: ${body}`);
});

test('with masked category names the text carries no names either', () => {
  const all = base({
    asOf: '2026-12-30',
    cards: [{ ...CARD, daysUntil: 1 }, { ...CARD, categoryId: 'X2', category: 'Amex', daysUntil: 1 }],
    yearly: [{ categoryId: 'B1', category: 'Car insurance', nextMonth: '2026-12', monthsAway: 0 }],
    budgets: [{ categoryId: 'C1', category: 'Groceries', month: '2026-12', pct: 131 }],
    unpaid: [{ uuid: 1, category: 'Rent' }],
  });
  const events = reminderEvents(all, { maskNames: true });
  const digest = reminderDigest(events);
  for (const name of ['HDFC', 'Amex', 'insurance', 'Groceries', 'Rent']) assert.ok(!digest.body.includes(name), `${name} in: ${digest.body}`);
  // the two cards read the same once masked: said once, both recorded as sent
  assert.equal(digest.body.split('\n').filter(l => l === 'A card payment is due tomorrow').length, 1);
  assert.equal(digest.keys.length, 5);
  // keys do not depend on masking, so switching the setting does not repeat a notification
  assert.deepEqual(events.map(e => e.key), reminderEvents(all).map(e => e.key));
});

test('only events not sent before go into the notification', () => {
  const events = [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }, { key: 'c', text: 'C' }];
  assert.deepEqual(reminderDigest(events, new Set(['a', 'c'])), { keys: ['b'], title: 'Finance Tracker', body: 'B' });
  assert.equal(reminderDigest(events, new Set(['a', 'b', 'c'])), null);
});

test('a long list is cut, and says how many more there are', () => {
  const events = Array.from({ length: 7 }, (_, i) => ({ key: `k${i}`, text: `Item ${i}` }));
  const digest = reminderDigest(events);
  assert.equal(digest.keys.length, 7);
  assert.deepEqual(digest.body.split('\n'), ['Item 0', 'Item 1', 'Item 2', 'Item 3', `and ${7 - MAX_LINES} more`]);
});
