// ── Financial Analytics Engine ──

import { cardMatcher } from './cardCategory.js';

const inr = (n) => '₹' + Math.round(n).toLocaleString('en-IN');

export function mean(arr) {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

export function stdDev(arr) {
  const m = mean(arr);
  return Math.sqrt(arr.reduce((sum, x) => sum + (x - m) ** 2, 0) / arr.length);
}

export function pctChange(curr, prev) {
  if (!prev || prev === 0) return { pct: 0, dir: 'neutral' };
  const pct = ((curr - prev) / prev) * 100;
  return { pct: Math.abs(pct).toFixed(1), dir: pct > 2 ? 'up' : pct < -2 ? 'down' : 'neutral' };
}

export function getMonthlyTotals(data) {
  const totals = {};
  data.forEach(d => {
    if (!totals[d.month]) totals[d.month] = { Expense: 0, EMI: 0, Saving: 0, Income: 0, total: 0 };
    if (totals[d.month][d.type] === undefined) {
      totals[d.month][d.type] = 0;
    }
    totals[d.month][d.type] += d.amount;
    if (d.type !== 'Income') {
      totals[d.month].total += d.amount;
    }
  });
  return totals;
}

export function getCategoryTotals(data) {
  const totals = {};
  data.forEach(d => {
    if (!totals[d.category]) totals[d.category] = 0;
    totals[d.category] += d.amount;
  });
  return Object.entries(totals).sort((a, b) => b[1] - a[1]);
}

/**
 * Categories that appear in most months of the dataset (at least 3 months and
 * 80% of all months). Used when the caller cannot supply a server-derived list.
 */
export function learnUsualCategories(data, months) {
  if (!data || !months || months.length < 3) return [];
  const monthsByCat = {};
  data.forEach(d => {
    if (!monthsByCat[d.category]) monthsByCat[d.category] = new Set();
    monthsByCat[d.category].add(d.month);
  });
  const threshold = Math.max(3, Math.ceil(months.length * 0.8));
  return Object.entries(monthsByCat)
    .filter(([, set]) => set.size >= threshold)
    .map(([cat]) => cat);
}

// ── Anomaly Detection Engine ──
export function detectAnomalies(data, usualCategories = null) {
  const anomalies = [];
  if (!data || data.length < 5) return anomalies;

  // 1. Category-level anomalies (Z-score based). Money going out only: an
  // unusually large income row (a bonus) is not a spending problem.
  const outflowRows = data.filter(d => d.type !== 'Income');
  const categories = [...new Set(outflowRows.map(d => d.category))];

  categories.forEach(cat => {
    const catData = outflowRows.filter(d => d.category === cat);
    const amounts = catData.map(d => d.amount).filter(a => a > 0);
    if (amounts.length < 3) return;

    const m = mean(amounts);
    const s = stdDev(amounts);
    if (s === 0) return;

    catData.forEach(d => {
      const z = (d.amount - m) / s;
      if (z > 1.8) {
        anomalies.push({
          type: 'spike',
          severity: z > 2.5 ? 'high' : z > 2 ? 'medium' : 'low',
          month: d.month,
          category: d.category,
          amount: d.amount,
          expected: m,
          zScore: z.toFixed(2),
          detail: `${d.category} in ${d.month} was ₹${Math.round(d.amount).toLocaleString('en-IN')} — ${((d.amount / m - 1) * 100).toFixed(0)}% above average (₹${Math.round(m).toLocaleString('en-IN')})`
        });
      }
    });
  });

  // 2. Month-over-month total spikes
  const monthlyTotals = getMonthlyTotals(data);
  const sortedMonths = Object.keys(monthlyTotals).sort();
  const monthTotals = sortedMonths.map(m => monthlyTotals[m].total);

  for (let i = 1; i < sortedMonths.length; i++) {
    const prev = monthTotals[i - 1];
    const curr = monthTotals[i];
    if (!(prev > 0)) continue;
    const change = ((curr - prev) / prev) * 100;

    if (change > 25) {
      anomalies.push({
        type: 'monthly_spike',
        severity: change > 40 ? 'high' : 'medium',
        month: sortedMonths[i],
        category: 'Total Monthly',
        amount: curr,
        expected: prev,
        zScore: (change / 10).toFixed(2),
        detail: `Total spending in ${sortedMonths[i]} jumped ${change.toFixed(0)}% vs previous month (₹${Math.round(curr).toLocaleString('en-IN')} vs ₹${Math.round(prev).toLocaleString('en-IN')})`
      });
    }
  }

  // 3. Missing/zero category detection.
  // Uses the caller-supplied "usual" categories (server-derived from the
  // user's own history); falls back to learning them from the data itself.
  const expectedCategories = Array.isArray(usualCategories)
    ? usualCategories
    : learnUsualCategories(data, sortedMonths);
  sortedMonths.forEach(month => {
    const monthData = data.filter(d => d.month === month);

    expectedCategories.forEach(cat => {
      const entry = monthData.find(d => d.category === cat);
      if (!entry) {
        anomalies.push({
          type: 'missing',
          severity: 'low',
          month: month,
          category: cat,
          amount: 0,
          expected: 0,
          zScore: '0',
          detail: `${cat} not recorded in ${month} — possibly missing data`
        });
      }
    });
  });

  // 4. Sudden EMI changes
  const emiData = data.filter(d => d.type === 'EMI');
  const emiByMonth = {};
  emiData.forEach(d => {
    if (!emiByMonth[d.month]) emiByMonth[d.month] = 0;
    emiByMonth[d.month] += d.amount;
  });
  const emiMonths = Object.keys(emiByMonth).sort();
  // Measured against the previous month's EMI total, so the same rule works
  // for a ₹8,000 EMI and a ₹90,000 one: 10% is worth a look, 25% is a big move.
  for (let i = 1; i < emiMonths.length; i++) {
    const prevEmi = emiByMonth[emiMonths[i - 1]];
    const currEmi = emiByMonth[emiMonths[i]];
    if (!(prevEmi > 0)) continue;
    const diff = Math.abs(currEmi - prevEmi);
    const changePct = (diff / prevEmi) * 100;
    if (changePct >= 10) {
      anomalies.push({
        type: 'emi_change',
        severity: changePct >= 25 ? 'high' : 'medium',
        month: emiMonths[i],
        category: 'EMI Total',
        amount: currEmi,
        expected: prevEmi,
        zScore: (changePct / 10).toFixed(2),
        detail: `EMI burden changed by ${inr(diff)} (${changePct.toFixed(0)}%) in ${emiMonths[i]} (from ${inr(prevEmi)} to ${inr(currEmi)})`
      });
    }
  }

  // Sort by severity and Z-score
  const severityOrder = { high: 0, medium: 1, low: 2 };
  anomalies.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity] || parseFloat(b.zScore) - parseFloat(a.zScore));

  return anomalies;
}

// ── Alert Generator ──
export function generateAlerts(data, anomalies, extras = {}) {
  const alerts = [];
  const budgetStatus = Array.isArray(extras.budgetStatus) ? extras.budgetStatus : [];
  const isCard = cardMatcher(extras.cardCategories);
  if (!data || data.length === 0) return alerts;

  const months = [...new Set(data.map(d => d.month))].sort();
  const latestMonth = months[months.length - 1];
  const prevMonth = months[months.length - 2];

  const monthlyTotals = getMonthlyTotals(data);
  const latest = monthlyTotals[latestMonth];
  const prev = monthlyTotals[prevMonth];

  // Alert 0: Category budgets (from the category manager) for the current month
  for (const b of budgetStatus) {
    if (!b.budget) continue;
    if (b.pct >= 100) {
      alerts.push({ type: 'danger', title: `🚨 ${b.category} over budget`, detail: `Spent ₹${Math.round(b.spent).toLocaleString('en-IN')} of the ₹${Math.round(b.budget).toLocaleString('en-IN')} budget (${b.pct}%)`, meta: b.month });
    } else if (b.pct >= 80) {
      alerts.push({ type: 'warning', title: `⚠️ ${b.category} at ${b.pct}% of budget`, detail: `₹${Math.round(b.budget - b.spent).toLocaleString('en-IN')} left of ₹${Math.round(b.budget).toLocaleString('en-IN')}`, meta: b.month });
    }
  }

  // Alert 1: Budgeted categories taken together. Compares like with like: what
  // was spent in the categories that have a budget against the sum of those
  // budgets. With a single budget the per-category alert above already says it.
  const budgeted = budgetStatus.filter(b => b.budget > 0);
  if (budgeted.length >= 2) {
    const totalBudget = budgeted.reduce((s, b) => s + b.budget, 0);
    const totalSpent = budgeted.reduce((s, b) => s + (b.spent || 0), 0);
    if (totalSpent > totalBudget) {
      alerts.push({
        type: 'danger',
        title: '🚨 Budget Exceeded',
        detail: `Spending across your ${budgeted.length} budgeted categories is ${inr(totalSpent)}, above their combined budget of ${inr(totalBudget)}`,
        meta: budgeted[0].month
      });
    }
  }

  // Alert 2: Expense increase
  if (latest && prev && latest.Expense > prev.Expense * 1.15) {
    const pct = ((latest.Expense / prev.Expense - 1) * 100).toFixed(0);
    alerts.push({
      type: 'warning',
      title: '⚠️ Expense Increase',
      detail: `Expenses rose ${pct}% from ${prevMonth} to ${latestMonth}`,
      meta: latestMonth
    });
  }

  // Alert 3: Card bill well above this user's own usual. "Usual" is the
  // average of the earlier months that had card spending; it takes three of
  // them before the comparison means anything.
  const cardByMonth = {};
  data.forEach(d => {
    if (d.type === 'Income' || !isCard(d.category)) return;
    cardByMonth[d.month] = (cardByMonth[d.month] || 0) + d.amount;
  });
  const cardLatest = cardByMonth[latestMonth] || 0;
  const cardEarlier = months.slice(0, -1).map(m => cardByMonth[m] || 0).filter(v => v > 0);
  if (cardLatest > 0 && cardEarlier.length >= 3) {
    const usual = mean(cardEarlier);
    if (cardLatest > usual * 1.25) {
      alerts.push({
        type: 'warning',
        title: '💳 High Credit Card Bill',
        detail: `Credit card spending in ${latestMonth} is ${inr(cardLatest)}, ${((cardLatest / usual - 1) * 100).toFixed(0)}% above your usual ${inr(usual)}`,
        meta: latestMonth
      });
    }
  }

  // Alert 4: Savings trend
  const savingMonths = months.slice(-6);
  const savingAmounts = savingMonths.map(m => {
    const mt = monthlyTotals[m];
    return mt ? mt.Saving : 0;
  });
  const avgSaving = mean(savingAmounts);
  if (avgSaving > 0) {
    alerts.push({
      type: 'success',
      title: '🎉 Savings Growing',
      detail: `Average savings over last 6 months: ₹${Math.round(avgSaving).toLocaleString('en-IN')}/month`,
      meta: 'Last 6 months'
    });
  }

  // Alert 5: Anomaly count
  const highAnomalies = anomalies.filter(a => a.severity === 'high');
  if (highAnomalies.length > 0) {
    alerts.push({
      type: 'danger',
      title: `🔴 ${highAnomalies.length} Critical Anomalies`,
      detail: `Found ${highAnomalies.length} high-severity spending anomalies that need attention`,
      meta: 'All time'
    });
  }

  // Alert 6: EMI burden
  if (latest && latest.EMI > latest.total * 0.3) {
    const pct = (latest.EMI / latest.total * 100).toFixed(0);
    alerts.push({
      type: 'info',
      title: '🏦 EMI Burden Notice',
      detail: `EMIs constitute ${pct}% of your total monthly outflow in ${latestMonth}`,
      meta: latestMonth
    });
  }

  return alerts;
}

// ── Financial Health Score Calculator ──
//
// Scores one month. When `currentMonth` (YYYY-MM) is given, that is the last
// month before it that has data, because the running month is only partly
// entered and would read as a bad month for most of its length. Without a
// finished month (or without `currentMonth`) the latest month is used.
export function calculateHealthScore(data, anomalies, { currentMonth } = {}) {
  const empty = { score: 0, savingsRate: 0, emiBurden: 0, stability: 0, anomalyScore: 0, month: null, savingsBase: null };
  if (!data || data.length === 0) return empty;

  const months = [...new Set(data.map(d => d.month))].sort();
  const finished = currentMonth ? months.filter(m => m < currentMonth) : [];
  const scoreMonth = finished.length ? finished[finished.length - 1] : months[months.length - 1];
  const monthlyTotals = getMonthlyTotals(data);
  const latest = monthlyTotals[scoreMonth];

  // 1. Savings Rate (30 pts): share of that month's income that was saved.
  // Without income recorded for the month, falls back to share of outflow.
  const savingsBase = latest.Income > 0 ? 'income' : 'outflow';
  const savingsDenominator = savingsBase === 'income' ? latest.Income : latest.total;
  const savingsRate = savingsDenominator > 0 ? (latest.Saving / savingsDenominator) * 100 : 0;
  const savingsPoints = Math.min(30, (savingsRate / 15) * 30); // 15% is standard benchmark

  // 2. EMI Burden (30 pts)
  const emiBurden = latest.total > 0 ? (latest.EMI / latest.total) * 100 : 0;
  const emiPoints = Math.max(0, 30 - Math.max(0, emiBurden - 30) * 1.5); // Deduct if > 30%

  // 3. Spending Stability (20 pts), over finished months when there are enough
  const stabilityMonths = finished.length >= 2 ? finished : months;
  const monthlyOutflows = stabilityMonths.map(m => monthlyTotals[m].total);
  const avgOutflow = mean(monthlyOutflows);
  const stabilityPct = monthlyOutflows.length > 1 && avgOutflow > 0 ? stdDev(monthlyOutflows) / avgOutflow : 0;
  const stabilityPoints = Math.max(0, 20 - stabilityPct * 40);

  // 4. Anomaly Deduction (20 pts)
  const list = anomalies || [];
  const highAnomalyCount = list.filter(a => a.severity === 'high' && a.month === scoreMonth).length;
  const medAnomalyCount = list.filter(a => a.severity === 'medium' && a.month === scoreMonth).length;
  const anomalyDeduction = highAnomalyCount * 10 + medAnomalyCount * 5;
  const anomalyPoints = Math.max(0, 20 - anomalyDeduction);

  const totalScore = Math.round(savingsPoints + emiPoints + stabilityPoints + anomalyPoints);

  return {
    score: Math.min(100, Math.max(0, totalScore)),
    savingsRate: Math.round(savingsRate),
    emiBurden: Math.round(emiBurden),
    stability: Math.round(Math.max(0, 100 - stabilityPct * 100)),
    anomalyScore: Math.round(anomalyPoints * 5),
    month: scoreMonth,
    savingsBase,
  };
}

// Smart query parsing lives in src/utils/smartQuery.js and is applied server-side.

