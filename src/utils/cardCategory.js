// ── Which categories are credit cards ──
//
// A category is a card when it has a statement day or a due day
// (card_statement_day / card_due_day, set in the Card column of the category
// manager). The name covers every category without those, and it matches
// whole words: "HDFC CC" and "Credit Card" count, "Account" and "Soccer" do not.

export const CARD_NAME_RE = /\b(cc|credit(\s*cards?)?)\b/i;

export function isCardCategoryName(name) {
  return typeof name === 'string' && CARD_NAME_RE.test(name);
}

/** Names of the categories that carry a statement day or a due day. */
export function flaggedCardNames(categories) {
  return (categories || [])
    .filter(c => c && (c.card_due_day != null || c.card_statement_day != null))
    .map(c => c.name);
}

/** 1 → "1st", 2 → "2nd", 11 → "11th", 23 → "23rd" */
export function ordinalDay(day) {
  const n = Number(day);
  const lastTwo = n % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
}

/** Short text for a category's card days: "statement 5th · due 25th", or '' when it has none. */
export function cardDaysLabel(category) {
  const parts = [];
  if (category?.card_statement_day != null) parts.push(`statement ${ordinalDay(category.card_statement_day)}`);
  if (category?.card_due_day != null) parts.push(`due ${ordinalDay(category.card_due_day)}`);
  return parts.join(' · ');
}

/** Returns a `(categoryName) => boolean` test: flagged as a card, or named like one. */
export function cardMatcher(flaggedNames = []) {
  const flagged = new Set(flaggedNames || []);
  return (name) => flagged.has(name) || isCardCategoryName(name);
}
