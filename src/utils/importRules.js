// ── Statement import: choosing a category for a transaction ──
//
// Pure helpers used by statementParser.js and the reconciler. A "rule" is
// { pattern, category, type }: a statement line whose description contains
// `pattern` belongs to `category`. Rules are saved per user (ImportRules table).

import { guessType } from './nlpParser.js';

const squash = (text) => String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();

/** The rule whose pattern the description contains; the longest pattern wins. */
export function matchRule(description, rules = []) {
  const haystack = squash(description);
  if (!haystack) return null;
  let best = null;
  let bestLength = 0;
  for (const rule of rules || []) {
    const needle = squash(rule?.pattern);
    if (needle.length >= 3 && needle.length > bestLength && haystack.includes(needle)) {
      best = rule;
      bestLength = needle.length;
    }
  }
  return best;
}

/** A known category named in the description, or null. The longest name wins; an exact match ends the search. */
function matchCategoryName(description, knownCategories = []) {
  const lowerDesc = String(description || '').trim().toLowerCase();
  let category = null;
  let highest = 0;
  for (const known of knownCategories || []) {
    const knownLower = String(known).toLowerCase();
    if (!knownLower) continue;
    if (lowerDesc === knownLower) return known;
    if (lowerDesc.includes(knownLower)) {
      const score = (knownLower.length / lowerDesc.length) * 100;
      if (score > highest) { highest = score; category = known; }
    }
  }
  return category;
}

/**
 * Category and type for one parsed transaction.
 *
 * `row` carries what the file said: { description, explicitCategory, fileType,
 * typeSource, explicitType }. Order of preference for the category:
 *   1. a category column in the file,
 *   2. a saved rule,
 *   3. a known category named in the description,
 *   4. the first three words of the description.
 * `matchedBy` records which one applied: 'file' | 'rule' | 'name' | 'fallback'.
 *
 * A type the file states (a type column, or a credit) is kept. Otherwise a
 * rule gives its category's own type, and the rest is guessed from the name.
 */
export function applyCategory(row, knownCategories = [], rules = []) {
  const description = String(row.description || '').trim();
  let category;
  let matchedBy;
  let rule = null;

  if (row.explicitCategory) {
    category = String(row.explicitCategory).trim();
    matchedBy = 'file';
  } else if ((rule = matchRule(description, rules))) {
    category = rule.category;
    matchedBy = 'rule';
  } else {
    const named = matchCategoryName(description, knownCategories);
    if (named) {
      category = named;
      matchedBy = 'name';
    } else {
      category = description.split(/\s+/).slice(0, 3).join(' ') || 'General Expense';
      matchedBy = 'fallback';
    }
  }

  let type = row.fileType;
  if (type === 'Expense' && !row.explicitType) {
    type = rule?.type || guessType(category);
  }

  return { ...row, category, type, matchedBy, ruleId: rule?.id || null };
}

/** Re-runs the category choice for rows already read from a file, after the rules changed. */
export function recategoriseRows(rows, knownCategories = [], rules = []) {
  return (rows || []).map(row => applyCategory(row, knownCategories, rules));
}

// Words that appear in most bank narrations and say nothing about the merchant
const GENERIC_WORDS = new Set([
  'upi', 'neft', 'imps', 'rtgs', 'pos', 'ach', 'nach', 'ecs', 'atm', 'emi', 'mandate', 'autopay', 'ecom',
  'payment', 'payments', 'pay', 'paid', 'txn', 'transaction', 'transfer', 'trf', 'ref', 'refno',
  'debit', 'credit', 'card', 'purchase', 'online', 'bank', 'ltd', 'limited', 'pvt', 'private', 'india',
  'the', 'and', 'for', 'from', 'via', 'www', 'com', 'net', 'org', 'bill', 'billpay', 'inb', 'mob', 'mobile',
  'ybl', 'okaxis', 'oksbi', 'okhdfcbank', 'okicici', 'axl', 'ibl', 'apl', 'hdfcbank', 'icici', 'sbin', 'yesb', 'utib',
]);

/**
 * A starting point for a rule's pattern, taken from a statement description:
 * the first word that looks like a merchant name. Words with digits (reference
 * numbers, masked cards), short words and banking terms are passed over.
 * "UPI-SWIGGY-SWIGGY8@YBL-YESB0000001-123456789012-PAYMENT" gives "swiggy".
 * The user sees and can change it before a rule is saved. '' when nothing fits.
 */
export function suggestRulePattern(description) {
  const first = String(description || '').split(' | ')[0];
  const words = first.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.find(w => w.length >= 3 && !/\d/.test(w) && !GENERIC_WORDS.has(w)) || '';
}
