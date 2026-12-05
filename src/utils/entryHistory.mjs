// ── Entry history: turning audit rows into "what changed" ──
//
// A trigger copies every insert, update and delete of an expense row into
// Expenses_Audit. One copy is a "version":
//   { auditId, action: 'INSERT' | 'UPDATE' | 'DELETE', at, month, categoryId,
//     category, type, amount, tags, sheet, paidAt }
// holding the values the row had after the change (for DELETE, the values it
// had when it was deleted). `category` is null when that category no longer
// exists. Pure functions only; the reading is done in mssqlProvider.

// Two changes can carry the same timestamp (DATETIME ticks are about 3 ms, and
// a restore deletes and re-inserts in one transaction). Then a delete comes
// before the insert that brought the row back, and an insert before its update.
const TIE_ORDER = { DELETE: 0, INSERT: 1, UPDATE: 2 };

const time = (v) => {
  const t = new Date(v?.at).getTime();
  return Number.isNaN(t) ? 0 : t;
};
const text = (v) => (v === null || v === undefined ? '' : String(v));
const iso = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Fields that differ between two versions: [{ field, from, to }]. */
export function diffVersions(before, after) {
  const changes = [];
  const add = (field, from, to) => changes.push({ field, from, to });

  if (text(before.month) !== text(after.month)) add('month', before.month, after.month);

  // By id when both versions have one, so two deleted categories still differ
  const sameCategory = before.categoryId && after.categoryId
    ? String(before.categoryId).toLowerCase() === String(after.categoryId).toLowerCase()
    : text(before.category) === text(after.category);
  if (!sameCategory) add('category', before.category ?? null, after.category ?? null);

  if (text(before.type) !== text(after.type)) add('type', before.type ?? null, after.type ?? null);
  if (Number(before.amount) !== Number(after.amount)) add('amount', Number(before.amount), Number(after.amount));
  if (text(before.tags) !== text(after.tags)) add('tags', text(before.tags), text(after.tags));
  if (text(before.sheet) !== text(after.sheet)) add('sheet', text(before.sheet), text(after.sheet));
  if (iso(before.paidAt) !== iso(after.paidAt)) add('paid', iso(before.paidAt), iso(after.paidAt));
  return changes;
}

/**
 * The history of one entry as events, newest first:
 *   { auditId, at, kind, changes, values }
 * kind: 'created' | 'changed' | 'deleted' | 'restored' (an insert that follows a delete).
 * `changes` lists what differs from the version before; it is null when that
 * version is not among the rows given (the list was cut off), so nothing can
 * be compared. Updates that changed nothing are left out: saving a statement
 * or a month again rewrites rows with the same values.
 */
export function describeHistory(versions = []) {
  const ordered = (versions || [])
    .map((v, index) => ({ v, index }))
    .sort((a, b) => time(a.v) - time(b.v)
      || (TIE_ORDER[a.v.action] ?? 3) - (TIE_ORDER[b.v.action] ?? 3)
      || a.index - b.index)
    .map(x => x.v);

  const events = [];
  let previous = null;
  for (const version of ordered) {
    const base = { auditId: version.auditId, at: iso(version.at), values: version };
    if (version.action === 'DELETE') {
      events.push({ ...base, kind: 'deleted', changes: [] });
    } else if (version.action === 'INSERT') {
      const restored = previous?.action === 'DELETE';
      events.push({ ...base, kind: restored ? 'restored' : 'created', changes: restored ? diffVersions(previous, version) : [] });
    } else {
      const changes = previous ? diffVersions(previous, version) : null;
      if (changes === null || changes.length > 0) events.push({ ...base, kind: 'changed', changes });
    }
    previous = version;
  }
  return events.reverse();
}

const DEFAULT_FORMAT = {
  amount: (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN'),
  month: (m) => text(m),
  date: (d) => text(d).slice(0, 10),
};

/**
 * One change as a line of text, e.g. "Amount ₹1,200 → ₹1,500".
 * `format` may replace the amount, month and date formatters; `paidWords` are
 * the words for the entry's type ({ done, pending }, see utils/paidLabel.js).
 */
export function changeText(change, format = {}, paidWords = { done: 'Paid', pending: 'Pending' }) {
  const f = { ...DEFAULT_FORMAT, ...format };
  const quoted = (s) => (s ? `"${s}"` : 'none');
  const { field, from, to } = change;
  if (field === 'amount') return `Amount ${f.amount(from)} → ${f.amount(to)}`;
  if (field === 'month') return `Month ${f.month(from)} → ${f.month(to)}`;
  if (field === 'category') return `Category ${from || '(deleted category)'} → ${to || '(deleted category)'}`;
  if (field === 'type') return `Type ${from || 'unknown'} → ${to || 'unknown'}`;
  if (field === 'tags') return `Notes ${quoted(from)} → ${quoted(to)}`;
  if (field === 'sheet') return `Sheet ${quoted(from)} → ${quoted(to)}`;
  if (field === 'paid') {
    if (!from && to) return `Marked ${paidWords.done.toLowerCase()} (${f.date(to)})`;
    if (from && !to) return `Marked ${paidWords.pending.toLowerCase()}`;
    return `${paidWords.done} date ${f.date(from)} → ${f.date(to)}`;
  }
  return `${field} changed`;
}
