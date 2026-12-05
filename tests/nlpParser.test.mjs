import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNLPInput } from '../src/utils/nlpParser.js';

const cats = ['Rent', 'Home Loan', 'Food', 'Groceries', 'Salary', 'HDFC CC', 'Coffee'];
const now = new Date(2026, 11, 5);   // 5 Dec 2026
const parse = (text) => parseNLPInput(text, cats, now);
const expectParse = (text, month, category, amount) => {
  const r = parse(text);
  assert.ok(r, `${text}: nothing parsed`);
  assert.deepEqual([r.month, r.category, r.amount], [month, category, amount], text);
};

test('a year is not taken for the amount', () => {
  // Both of these used to give ₹2,026
  expectParse('jan 2026 rent 12000', '2026-01', 'Rent', 12000);
  expectParse('2026-11 home loan 32000', '2026-11', 'Home Loan', 32000);
  expectParse('food 500 january 2025', '2025-01', 'Food', 500);
  expectParse('home loan 32000 dec 25', '2025-12', 'Home Loan', 32000);
  expectParse('groceries may 25 500', '2025-05', 'Groceries', 500);
});

test('a number after a month name is the amount when it cannot be a year', () => {
  expectParse('rent jan 2000', '2026-01', 'Rent', 2000);
  expectParse('rent jan 5000', '2026-01', 'Rent', 5000);
  expectParse('coffee jan 50', '2026-01', 'Coffee', 50);
});

test('decimals and size suffixes', () => {
  // Both of these used to give ₹1
  expectParse('paid 1.5k for food', '2026-12', 'Food', 1500);
  expectParse('food 1.5l', '2026-12', 'Food', 150000);
  expectParse('groceries 1.15l', '2026-12', 'Groceries', 115000);
  expectParse('salary 1.2 lakh last month', '2026-11', 'Salary', 120000);
  expectParse('hdfc cc 45,300.50 nov', '2026-11', 'HDFC CC', 45300.5);
  expectParse('1,50,000 salary', '2026-12', 'Salary', 150000);
  assert.equal(parse('2cr land').amount, 20000000);
});

test('currency marks and plain numbers', () => {
  expectParse('₹500 coffee', '2026-12', 'Coffee', 500);
  expectParse('rs. 1,200 groceries', '2026-12', 'Groceries', 1200);
  expectParse('rent 12000', '2026-12', 'Rent', 12000);
  expectParse('12000 rent', '2026-12', 'Rent', 12000);
  expectParse('spent 250 on coffee this month', '2026-12', 'Coffee', 250);
  expectParse('sept 500 food', '2026-09', 'Food', 500);
});

test('"last month" in January is December of the year before', () => {
  const r = parseNLPInput('rent 12000 last month', cats, new Date(2026, 0, 10));
  assert.equal(r.month, '2025-12');
});

test('type follows the matched category', () => {
  assert.equal(parse('salary 100000').type, 'Income');
  assert.equal(parse('home loan 32000').type, 'EMI');
  assert.equal(parse('coffee 80').type, 'Expense');
});

test('an unknown category is kept as typed, without the amount in it', () => {
  // Used to come back as "Petrol 12000"
  expectParse('petrol 12000', '2026-12', 'Petrol', 12000);
});

test('no category is guessed from an amount alone, and no amount means no result', () => {
  // Used to match the longest known category, because every name "includes" the empty string
  expectParse('500', '2026-12', null, 500);
  assert.equal(parse('rent'), null);
  assert.equal(parse('ab'), null);
  assert.equal(parse(''), null);
});
