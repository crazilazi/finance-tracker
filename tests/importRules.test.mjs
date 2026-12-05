import test from 'node:test';
import assert from 'node:assert/strict';
import { matchRule, applyCategory, recategoriseRows, suggestRulePattern } from '../src/utils/importRules.js';
import { validateImportRule } from '../src/lib/validation.js';

const known = ['Food', 'Rent', 'Home Loan', 'Salary'];
const rules = [
  { id: 'r1', pattern: 'swiggy', category: 'Food', type: 'Expense' },
  { id: 'r2', pattern: 'swiggy instamart', category: 'Groceries', type: 'Expense' },
  { id: 'r3', pattern: 'hdfc ltd', category: 'Home Loan', type: 'EMI' },
];
// A debit row as parseStatementRows hands it over
const debit = (description, extra = {}) => ({ description, explicitCategory: null, fileType: 'Expense', typeSource: 'guess', explicitType: false, ...extra });
const SWIGGY = 'UPI-SWIGGY-SWIGGY8@YBL-YESB0000001-123456789012-PAYMENT';

test('a rule matches text anywhere in the line, whatever the case or spacing', () => {
  assert.equal(matchRule(SWIGGY, rules).id, 'r1');
  assert.equal(matchRule('ach d- HDFC   LTD-0012345', rules).id, 'r3');
  assert.equal(matchRule('UPI-ZOMATO-ZOMATO@HDFCBANK', rules), null);
  assert.equal(matchRule('', rules), null);
  assert.equal(matchRule(SWIGGY, []), null);
});

test('the longest matching pattern wins', () => {
  assert.equal(matchRule('UPI-SWIGGY INSTAMART-123', rules).id, 'r2');
  // The order of the list does not matter
  assert.equal(matchRule('UPI-SWIGGY INSTAMART-123', [...rules].reverse()).id, 'r2');
});

test('patterns shorter than three characters never match', () => {
  assert.equal(matchRule('UPI-SWIGGY', [{ id: 'x', pattern: 'up', category: 'Food', type: 'Expense' }]), null);
});

test('without a rule, a line is filed under its first three words (the old behaviour)', () => {
  const row = applyCategory(debit(SWIGGY), known, []);
  assert.equal(row.category, SWIGGY);   // no spaces, so the whole narration
  assert.equal(row.matchedBy, 'fallback');
  assert.equal(applyCategory(debit('POS 4375XX1234 BIG BAZAAR MUMBAI'), known, []).category, 'POS 4375XX1234 BIG');
});

test('a rule files the line under its category and gives it that category\'s type', () => {
  const food = applyCategory(debit(SWIGGY), known, rules);
  assert.deepEqual([food.category, food.type, food.matchedBy, food.ruleId], ['Food', 'Expense', 'rule', 'r1']);

  const loan = applyCategory(debit('ACH D- HDFC LTD-0012345'), known, rules);
  assert.deepEqual([loan.category, loan.type, loan.matchedBy], ['Home Loan', 'EMI', 'rule']);
});

test('a rule beats a category named in the line; a category column in the file beats a rule', () => {
  // "rent" is in the text, but the rule is the user's explicit choice
  assert.equal(applyCategory(debit('SWIGGY RENT A BIKE'), known, rules).category, 'Food');
  assert.equal(applyCategory(debit('PAID RENT FOR MAY'), known, rules).matchedBy, 'name');
  const fromFile = applyCategory(debit(SWIGGY, { explicitCategory: 'Eating Out' }), known, rules);
  assert.deepEqual([fromFile.category, fromFile.matchedBy, fromFile.ruleId], ['Eating Out', 'file', null]);
});

test('a type the file states is kept', () => {
  // A refund: the credit column made it Income, and the rule does not undo that
  const refund = applyCategory(debit(SWIGGY, { fileType: 'Income', typeSource: 'credit' }), known, rules);
  assert.deepEqual([refund.category, refund.type], ['Food', 'Income']);
  // A type column that says Expense stays Expense even for a loan rule
  const typed = applyCategory(debit('ACH D- HDFC LTD-0012345', { typeSource: 'explicit', explicitType: true }), known, rules);
  assert.equal(typed.type, 'Expense');
});

test('recategoriseRows applies a changed rule list to rows already read', () => {
  const rows = [applyCategory(debit(SWIGGY, { id: 1 }), known, []), applyCategory(debit('PAID RENT FOR MAY', { id: 2 }), known, [])];
  const after = recategoriseRows(rows, known, rules);
  assert.deepEqual(after.map(r => [r.id, r.category, r.matchedBy]), [[1, 'Food', 'rule'], [2, 'Rent', 'name']]);
  // Deleting the rule puts the row back
  assert.equal(recategoriseRows(after, known, [])[0].category, SWIGGY);
});

test('suggestRulePattern picks the merchant word out of a narration', () => {
  assert.equal(suggestRulePattern(SWIGGY), 'swiggy');
  assert.equal(suggestRulePattern('POS 4375XXXXXXXX1234 AMAZON PAY INDIA'), 'amazon');
  assert.equal(suggestRulePattern('NEFT-HDFCN52022012345-ACME TECHNOLOGIES PVT LTD-SALARY'), 'acme');
  // Grouped rows join their narrations with " | "; the first one is used
  assert.equal(suggestRulePattern('UPI-ZOMATO-1 | UPI-SWIGGY-2'), 'zomato');
  assert.equal(suggestRulePattern('UPI-123456-PAYMENT'), '');
  assert.equal(suggestRulePattern(null), '');
});

test('validateImportRule normalises the pattern and checks both fields', () => {
  const id = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
  assert.deepEqual(validateImportRule({ pattern: '  SWIGGY   Instamart ', category_id: id }), { value: { pattern: 'swiggy instamart', category_id: id } });
  assert.match(validateImportRule({ pattern: 'ab', category_id: id }).error, /at least 3/);
  assert.match(validateImportRule({ pattern: 'x'.repeat(101), category_id: id }).error, /at most 100/);
  assert.match(validateImportRule({ pattern: 'swiggy', category_id: 'nope' }).error, /category_id/);
  assert.match(validateImportRule({ category_id: id }).error, /pattern/);
  assert.match(validateImportRule(null).error, /pattern/);
});
