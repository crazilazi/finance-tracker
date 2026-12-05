import test from 'node:test';
import assert from 'node:assert/strict';
import { isCardCategoryName, flaggedCardNames, cardMatcher } from '../src/utils/cardCategory.js';

test('card names match whole words only', () => {
  for (const name of ['HDFC CC', 'cc bill', 'Credit Card', 'ICICI credit', 'Creditcard', 'Credit Cards']) {
    assert.equal(isCardCategoryName(name), true, name);
  }
  // The old test was name.includes('cc'), which caught all of these
  for (const name of ['Account Fees', 'Soccer', 'Accessories', 'Vaccine', 'Rent', '', null, undefined]) {
    assert.equal(isCardCategoryName(name), false, String(name));
  }
});

test('flaggedCardNames picks categories with a statement or due day', () => {
  const categories = [
    { name: 'Amex', card_due_day: 5, card_statement_day: null },
    { name: 'Visa', card_due_day: null, card_statement_day: 18 },
    { name: 'Rent', card_due_day: null, card_statement_day: null },
    { name: 'Food' },
  ];
  assert.deepEqual(flaggedCardNames(categories), ['Amex', 'Visa']);
  assert.deepEqual(flaggedCardNames(undefined), []);
});

test('cardMatcher accepts flagged names and card-like names', () => {
  const isCard = cardMatcher(['Amex']);
  assert.equal(isCard('Amex'), true);
  assert.equal(isCard('HDFC CC'), true);
  assert.equal(isCard('Account Fees'), false);
  assert.equal(cardMatcher()('Amex'), false);
});
