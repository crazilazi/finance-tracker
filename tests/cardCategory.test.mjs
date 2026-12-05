import test from 'node:test';
import assert from 'node:assert/strict';
import { isCardCategoryName, flaggedCardNames, cardMatcher, ordinalDay, cardDaysLabel } from '../src/utils/cardCategory.js';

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

test('ordinalDay writes every day of a month correctly', () => {
  const expected = {
    1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 10: '10th', 11: '11th', 12: '12th', 13: '13th',
    14: '14th', 20: '20th', 21: '21st', 22: '22nd', 23: '23rd', 24: '24th', 30: '30th', 31: '31st',
  };
  for (const [day, text] of Object.entries(expected)) assert.equal(ordinalDay(Number(day)), text);
});

test('cardDaysLabel names the days a category has', () => {
  assert.equal(cardDaysLabel({ card_statement_day: 5, card_due_day: 25 }), 'statement 5th · due 25th');
  assert.equal(cardDaysLabel({ card_statement_day: null, card_due_day: 2 }), 'due 2nd');
  assert.equal(cardDaysLabel({ card_statement_day: 21 }), 'statement 21st');
  assert.equal(cardDaysLabel({ card_statement_day: null, card_due_day: null }), '');
  assert.equal(cardDaysLabel(null), '');
});
