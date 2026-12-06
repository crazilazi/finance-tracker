// ── Net worth: what is owned minus what is owed, month by month ──
//
// An account is something owned (kind 'asset') or owed (kind 'liability'):
//   { id, name, kind, group, balances: [{ id, month: 'YYYY-MM', amount }] }
// A balance is what the account was worth in that month. A month without one
// carries the last earlier balance forward; before the first balance the
// account counts as nothing, because it was not being tracked yet.
// Liabilities are stored as positive amounts.
//
// Loans from the Loans tab arrive separately, as what was outstanding in each
// month: { id, name, balances: { 'YYYY-MM': amount } }. They are liabilities.
// Pure functions only; the reading and writing is done in mssqlProvider.

export const ASSET_GROUPS = [
  { key: 'bank', label: 'Bank and deposits' },
  { key: 'investment', label: 'Mutual funds and stocks' },
  { key: 'retirement', label: 'PF, PPF and NPS' },
  { key: 'property', label: 'Property' },
  { key: 'gold', label: 'Gold' },
  { key: 'cash', label: 'Cash' },
  { key: 'other', label: 'Other' },
];
export const LIABILITY_GROUPS = [
  { key: 'card', label: 'Credit card' },
  { key: 'loan', label: 'Loan' },
  { key: 'other', label: 'Other' },
];
export const KINDS = ['asset', 'liability'];

export const groupsFor = (kind) => (kind === 'liability' ? LIABILITY_GROUPS : ASSET_GROUPS);
export const isValidGroup = (kind, key) => groupsFor(kind).some(g => g.key === key);
export const groupLabel = (kind, key) => groupsFor(kind).find(g => g.key === key)?.label || 'Other';

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/** The balance in force in `month`: the latest one at or before it, as { amount, month }. null = none yet. */
export function balanceAt(balances, month) {
  let best = null;
  for (const b of balances || []) {
    if (b.month <= month && (!best || b.month > best.month)) best = b;
  }
  return best ? { amount: num(best.amount) || 0, month: best.month } : null;
}

/**
 * What a loan still owed at the end of `month`, from its schedule
 * ([{ month, closing }], one row per EMI). Nothing before the first EMI or
 * after the last.
 */
export function loanBalanceAt(schedule, month) {
  const rows = schedule || [];
  if (rows.length === 0 || month < rows[0].month || month > rows[rows.length - 1].month) return 0;
  let closing = 0;
  for (const row of rows) {
    if (row.month > month) break;
    closing = Number(row.closing) || 0;
  }
  return closing;
}

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Everything the Net Worth tab shows, for `months` (oldest first; the last one
 * is the current month).
 *   series: [{ month, assets, liabilities, net, tracked }]
 *     tracked is false for months before anything was recorded
 *   firstTracked: index of the first tracked month, -1 when there is none
 *   accounts: each account with { current, asOf, carried, change }
 *     current: its balance in the last month (null before its first balance)
 *     asOf: the month that balance was recorded for
 *     carried: true when asOf is before the last month
 *     change: current minus the month before (null when either is missing)
 *   loans: [{ id, name, current, change }], only loans that owed something in these months
 *   totals: { assets, liabilities, net } for the last month
 *   change: { month, range } in net worth, against the month before and
 *     against the first tracked month (null when there is nothing to compare)
 *   groups: [{ kind, key, label, total }] for the last month, largest first, without empty ones
 */
export function buildNetWorth({ accounts = [], loans = [], months = [] }) {
  const last = months[months.length - 1];
  const prev = months.length > 1 ? months[months.length - 2] : null;

  const series = months.map(month => {
    let assets = 0;
    let liabilities = 0;
    let tracked = false;
    for (const account of accounts) {
      const b = balanceAt(account.balances, month);
      if (!b) continue;
      tracked = true;
      if (account.kind === 'liability') liabilities += b.amount; else assets += b.amount;
    }
    for (const loan of loans) {
      const owed = num(loan.balances?.[month]) || 0;
      if (owed > 0) { tracked = true; liabilities += owed; }
    }
    return { month, assets: round2(assets), liabilities: round2(liabilities), net: round2(assets - liabilities), tracked };
  });
  const firstTracked = series.findIndex(s => s.tracked);

  const accountRows = accounts.map(account => {
    const now = last ? balanceAt(account.balances, last) : null;
    const before = prev ? balanceAt(account.balances, prev) : null;
    return {
      ...account,
      current: now ? now.amount : null,
      asOf: now ? now.month : null,
      carried: !!now && now.month < last,
      change: now && before ? round2(now.amount - before.amount) : null,
    };
  }).sort((a, b) => (b.current ?? -1) - (a.current ?? -1) || a.name.localeCompare(b.name));

  const loanRows = loans
    // A loan with nothing owed in the whole period is left out. A null balance is a hidden amount, not zero.
    .filter(loan => months.some(m => loan.balances?.[m] === null || (num(loan.balances?.[m]) || 0) > 0))
    .map(loan => {
      const current = num(loan.balances?.[last]) || 0;
      const before = prev ? num(loan.balances?.[prev]) || 0 : null;
      return { id: loan.id, name: loan.name, current, change: before === null ? null : round2(current - before) };
    })
    .sort((a, b) => b.current - a.current || a.name.localeCompare(b.name));

  const end = series[series.length - 1] || { assets: 0, liabilities: 0, net: 0, tracked: false };
  const before = series.length > 1 ? series[series.length - 2] : null;
  const start = firstTracked >= 0 ? series[firstTracked] : null;

  const byGroup = new Map();
  for (const row of accountRows) {
    if (!row.current) continue;
    const key = `${row.kind}|${row.group}`;
    byGroup.set(key, (byGroup.get(key) || 0) + row.current);
  }
  const loanTotal = loanRows.reduce((sum, l) => sum + l.current, 0);
  if (loanTotal > 0) byGroup.set('liability|loan', (byGroup.get('liability|loan') || 0) + loanTotal);
  const groups = [...byGroup.entries()].map(([id, total]) => {
    const [kind, key] = id.split('|');
    return { kind, key, label: groupLabel(kind, key), total: round2(total) };
  }).sort((a, b) => (a.kind === b.kind ? b.total - a.total : a.kind === 'asset' ? -1 : 1));

  return {
    series,
    firstTracked,
    accounts: accountRows,
    loans: loanRows,
    totals: { assets: end.assets, liabilities: end.liabilities, net: end.net },
    change: {
      month: end.tracked && before?.tracked ? round2(end.net - before.net) : null,
      range: end.tracked && start && start.month !== end.month ? round2(end.net - start.net) : null,
      rangeFrom: start && start.month !== end.month ? start.month : null,
    },
    groups,
  };
}
