// ── Which categories are credit cards ──
//
// A category is a card when it has a statement day or a due day
// (card_statement_day / card_due_day, accepted by PUT /api/master/categories/:id;
// the category manager screen has no field for them yet). The name covers every
// category without those, and it matches whole words: "HDFC CC" and
// "Credit Card" count, "Account" and "Soccer" do not.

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

/** Returns a `(categoryName) => boolean` test: flagged as a card, or named like one. */
export function cardMatcher(flaggedNames = []) {
  const flagged = new Set(flaggedNames || []);
  return (name) => flagged.has(name) || isCardCategoryName(name);
}
