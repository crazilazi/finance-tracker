// ── Budget history: which budget applied in which month ──
//
// A budget step says "from this month on, this category's budget is X":
//   { id, month: 'YYYY-MM', amount }     amount null = no budget from then on
// Steps live in CategoryBudgets (migration 011). Categories.budget_amount stays
// the budget in force now, i.e. the amount of the category's latest step.
// Pure functions only; the reading and writing is done in mssqlProvider.

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/** The budget that applied in `month`: the latest step at or before it. null = none. */
export function budgetForMonth(steps, month) {
  let best = null;
  for (const step of steps || []) {
    if (step.month <= month && (!best || step.month > best.month)) best = step;
  }
  const amount = best ? num(best.amount) : null;
  return amount > 0 ? amount : null;
}

/** The last `count` months ending with `lastMonth`, oldest first. */
export function monthsEndingAt(lastMonth, count) {
  const [y, m] = String(lastMonth).split('-').map(Number);
  const out = [];
  for (let i = Math.max(1, count) - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/**
 * 'none' (no budget that month), 'ok', 'near' (80% or more) or 'over'.
 * Spending exactly the budget is not over it.
 */
export function cellStatus(spent, budget) {
  if (!budget) return 'none';
  if (spent > budget) return 'over';
  return spent >= budget * 0.8 ? 'near' : 'ok';
}

/**
 * One row per category for the history table.
 *   categories: [{ id, name, icon, type, archived, steps: [...], spent: { 'YYYY-MM': amount } }]
 *   months: the months to show, oldest first
 *   currentMonth: still running, so it is shown but not counted in the summary
 * Row: { id, name, icon, type, archived, cells, fullMonths, overMonths }
 * Cell: { month, spent, budget, pct, status, step, current }
 *   step: the step that starts in this month, if any (the budget changed here)
 * fullMonths / overMonths count finished months that had a budget.
 * Categories with no budget in any of the months are left out.
 */
export function buildBudgetRows(categories, months, currentMonth) {
  const rows = [];
  for (const category of categories || []) {
    const steps = category.steps || [];
    let fullMonths = 0;
    let overMonths = 0;
    const cells = months.map(month => {
      const budget = budgetForMonth(steps, month);
      const spent = num(category.spent?.[month]) || 0;
      const status = cellStatus(spent, budget);
      const current = month === currentMonth;
      if (budget && !current) {
        fullMonths++;
        if (status === 'over') overMonths++;
      }
      return {
        month, spent, budget, status, current,
        pct: budget ? Math.round((spent / budget) * 100) : null,
        step: steps.find(s => s.month === month) || null,
      };
    });
    if (!cells.some(c => c.budget)) continue;
    rows.push({ id: category.id, name: category.name, icon: category.icon || null, type: category.type, archived: !!category.archived, cells, fullMonths, overMonths });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Per month, the budgeted categories taken together: what was spent in the
 * categories that had a budget that month against the sum of those budgets.
 * [{ month, spent, budget, pct, status, current }]
 */
export function budgetTotals(rows, months) {
  return months.map((month, i) => {
    let spent = 0;
    let budget = 0;
    let current = false;
    for (const row of rows) {
      const cell = row.cells[i];
      current = current || cell.current;
      if (!cell.budget) continue;
      spent += cell.spent;
      budget += cell.budget;
    }
    return { month, spent, budget: budget || null, pct: budget ? Math.round((spent / budget) * 100) : null, status: cellStatus(spent, budget), current };
  });
}

/** "Over in 3 of 11 months", "Within budget in all 11 months", or '' when no finished month had a budget. */
export function rowSummary(row) {
  const { fullMonths, overMonths } = row;
  if (!fullMonths) return '';
  const months = fullMonths === 1 ? 'month' : 'months';
  if (overMonths === 0) return fullMonths === 1 ? 'Within budget in the 1 finished month' : `Within budget in all ${fullMonths} ${months}`;
  return `Over in ${overMonths} of ${fullMonths} ${months}`;
}

/**
 * Categories that can be given a budget from the history view: not archived
 * and not already a row there (a row means it had a budget in the months
 * shown, and its cells are where to change it). Sorted by name.
 */
export function categoriesWithoutBudget(categories, rows) {
  const listed = new Set((rows || []).map(r => String(r.id).toLowerCase()));
  return (categories || [])
    .filter(c => !c.archived && !listed.has(String(c.id).toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));
}
