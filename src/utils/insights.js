// ── Insights tab numbers ──
//
// Pure: takes expense rows ({ month, category, type, amount }) and returns the
// figures the Insights tab prints. Kept out of the component so it can be tested.
//
// "Outflow" is everything except Income (Expense + EMI + Saving), the same
// definition getMonthlyTotals uses for a month's `total`. Shares are taken of
// outflow, so income rows no longer dilute them or show up as the top "spend".

import { getMonthlyTotals, getCategoryTotals, stdDev } from './financeEngine.js';
import { cardMatcher } from './cardCategory.js';

const amt = (d) => Number(d.amount) || 0;
const sum = (rows) => rows.reduce((s, d) => s + amt(d), 0);
const share = (part, whole) => (whole > 0 ? (part / whole) * 100 : 0);

export function computeInsights(rows, { cardCategories = [] } = {}) {
  const data = rows || [];
  const outflowRows = data.filter(d => d.type !== 'Income');
  const months = [...new Set(data.map(d => d.month))].sort();
  const monthlyTotals = getMonthlyTotals(data.map(d => ({ ...d, amount: amt(d) })));

  const totalOutflow = sum(outflowRows);
  const totalIncome = sum(data.filter(d => d.type === 'Income'));
  const totalSaving = sum(data.filter(d => d.type === 'Saving'));

  // 1. Largest category by money going out
  const [topCatName = 'N/A', topCatAmt = 0] = getCategoryTotals(outflowRows.map(d => ({ ...d, amount: amt(d) })))[0] || [];

  // 2. Trajectory: average monthly outflow, second half of the months vs the first
  const halfCount = Math.floor(months.length / 2);
  const avgOutflow = (list) => (list.length ? list.reduce((s, m) => s + (monthlyTotals[m]?.total || 0), 0) / list.length : 0);
  const firstHalfAvg = avgOutflow(months.slice(0, halfCount));
  const secondHalfAvg = avgOutflow(months.slice(halfCount));
  const trajectoryDiff = firstHalfAvg > 0 ? ((secondHalfAvg - firstHalfAvg) / firstHalfAvg) * 100 : 0;

  // 3. Most volatile outflow category (needs three entries)
  let mostVolatileCat = 'N/A';
  let maxStdDev = 0;
  const byCategory = new Map();
  outflowRows.forEach(d => {
    if (!byCategory.has(d.category)) byCategory.set(d.category, []);
    byCategory.get(d.category).push(amt(d));
  });
  byCategory.forEach((amounts, cat) => {
    if (amounts.length < 3) return;
    const dev = stdDev(amounts);
    if (dev > maxStdDev) { maxStdDev = dev; mostVolatileCat = cat; }
  });

  // 4. Savings rate: share of income saved; share of outflow when no income is recorded
  const savingsBase = totalIncome > 0 ? 'income' : 'outflow';
  const savingsRate = share(totalSaving, savingsBase === 'income' ? totalIncome : totalOutflow);

  // 5. Credit cards
  const isCard = cardMatcher(cardCategories);
  const cardSpend = sum(outflowRows.filter(d => isCard(d.category)));

  // 6. EMIs
  const emiSpend = sum(data.filter(d => d.type === 'EMI'));

  // 7. Largest month-over-month rise in outflow
  let maxSpikePct = 0;
  let maxSpikeMonth = 'N/A';
  for (let i = 1; i < months.length; i++) {
    const prev = monthlyTotals[months[i - 1]].total;
    const curr = monthlyTotals[months[i]].total;
    if (prev > 0) {
      const pct = ((curr - prev) / prev) * 100;
      if (pct > maxSpikePct) { maxSpikePct = pct; maxSpikeMonth = months[i]; }
    }
  }

  // 8. How many months of average outflow the accumulated savings cover
  const monthlyAvgOutflow = months.length ? totalOutflow / months.length : 0;
  const bufferMonths = monthlyAvgOutflow > 0 ? totalSaving / monthlyAvgOutflow : 0;

  return {
    months,
    totalOutflow, totalIncome, totalSaving,
    topCatName, topCatAmt, topCatPct: share(topCatAmt, totalOutflow),
    trajectoryDiff,
    mostVolatileCat, maxStdDev,
    savingsRate, savingsBase,
    cardSpend, cardRatio: share(cardSpend, totalOutflow),
    emiSpend, emiRatio: share(emiSpend, totalOutflow),
    maxSpikePct, maxSpikeMonth,
    bufferMonths,
  };
}
