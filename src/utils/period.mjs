// ── Financial years in the period filter ──
//
// The Indian financial year runs from April to March. A filter value of
// "fy2026" means April 2026 to March 2027, shown as "FY 2026-27".
// Months are 'YYYY-MM' strings throughout.

export const FY_START_MONTH = 4;

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const FY_RE = /^fy(\d{4})$/;

/** The year a month's financial year starts in: Mar 2027 → 2026, Apr 2027 → 2027. null for a bad month. */
export function financialYearOf(month) {
  const m = MONTH_RE.exec(String(month || ''));
  if (!m) return null;
  const year = parseInt(m[1], 10);
  return parseInt(m[2], 10) >= FY_START_MONTH ? year : year - 1;
}

export const fyFilterValue = (startYear) => `fy${startYear}`;

/** 2026 → "FY 2026-27" */
export function fyLabel(startYear) {
  return `FY ${startYear}-${String((Number(startYear) + 1) % 100).padStart(2, '0')}`;
}

/** "fy2026" → { startYear: 2026, from: '2026-04', to: '2027-03' }; null for any other filter. */
export function parseFyFilter(filter) {
  const m = FY_RE.exec(String(filter || ''));
  if (!m) return null;
  const startYear = parseInt(m[1], 10);
  const pad = (n) => String(n).padStart(2, '0');
  const endMonth = FY_START_MONTH - 1;
  return {
    startYear,
    from: `${startYear}-${pad(FY_START_MONTH)}`,
    to: endMonth === 0 ? `${startYear}-12` : `${startYear + 1}-${pad(endMonth)}`,
  };
}

/**
 * Start years of the financial years that have entries, newest first.
 * The financial year of `currentMonth` is always included.
 */
export function financialYearOptions(months = [], currentMonth = null) {
  const years = new Set();
  for (const month of [...(months || []), currentMonth]) {
    const fy = financialYearOf(month);
    if (fy !== null) years.add(fy);
  }
  return [...years].sort((a, b) => b - a);
}
