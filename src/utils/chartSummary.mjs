// ── Text alternatives for charts ──
//
// A chart is drawn on a <canvas>, which a screen reader cannot read. These
// functions turn the data a chart is given ({ labels, datasets }, the Chart.js
// shape) into one sentence or two for the canvas's aria-label.
//
// `hidden` is for the mode where amounts are masked: the text then names
// where the peaks are and the order of the parts, which the drawing shows
// anyway, and gives no number.

const DEFAULT_FORMAT = (n) => '₹' + Math.round(n).toLocaleString('en-IN');

const MAX_SERIES = 6;
const MAX_PARTS = 5;

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Index of the last number in a series, or -1 */
function lastIndex(values) {
  for (let i = values.length - 1; i >= 0; i--) if (isNumber(values[i])) return i;
  return -1;
}

/**
 * A chart with one value per point on a shared axis (lines, bars over months).
 * "Monthly overview. 12 points, Jan 25 to Dec 25. Expenses: highest ₹90,000 in
 *  Mar 25, latest ₹70,000 in Dec 25. EMIs: ..."
 * opts: { format, hidden, unit: ['point', 'points'] }
 */
export function describeSeriesChart(title, data, opts = {}) {
  const { format = DEFAULT_FORMAT, hidden = false, unit = ['point', 'points'] } = opts;
  const labels = (data?.labels || []).map(String);
  const datasets = (data?.datasets || []).filter(d => (d?.data || []).some(isNumber));
  if (labels.length === 0 || datasets.length === 0) return `${title}. No data.`;

  const parts = [`${title}.`];
  parts.push(labels.length === 1
    ? `${plural(1, unit[0], unit[1])}, ${labels[0]}.`
    : `${plural(labels.length, unit[0], unit[1])}, ${labels[0]} to ${labels[labels.length - 1]}.`);

  for (const dataset of datasets.slice(0, MAX_SERIES)) {
    const values = dataset.data || [];
    let peak = -1;
    values.forEach((v, i) => { if (isNumber(v) && (peak === -1 || v > values[peak])) peak = i; });
    const last = lastIndex(values);
    const name = dataset.label || 'Series';
    const at = (i) => labels[i] ?? `point ${i + 1}`;
    if (hidden) {
      parts.push(`${name}: highest in ${at(peak)}.`);
    } else if (peak === last) {
      parts.push(`${name}: highest and latest ${format(values[peak])} in ${at(peak)}.`);
    } else {
      parts.push(`${name}: highest ${format(values[peak])} in ${at(peak)}, latest ${format(values[last])} in ${at(last)}.`);
    }
  }
  if (datasets.length > MAX_SERIES) parts.push(`And ${plural(datasets.length - MAX_SERIES, 'more series', 'more series')}.`);
  return parts.join(' ');
}

/**
 * A chart that splits one total into named parts (pie, doughnut, bars per category).
 * Uses the first dataset. "Spending by category. 8 categories, total ₹1,20,000.
 *  Largest: Rent ₹40,000 (33%), Food ₹18,000 (15%). And 6 more."
 * opts: { format, hidden, unit: ['category', 'categories'] }
 */
export function describePartsChart(title, data, opts = {}) {
  const { format = DEFAULT_FORMAT, hidden = false, unit = ['part', 'parts'] } = opts;
  const labels = data?.labels || [];
  const values = data?.datasets?.[0]?.data || [];
  const items = labels
    .map((label, i) => ({ label: String(label), value: values[i] }))
    .filter(item => isNumber(item.value) && item.value > 0)
    .sort((a, b) => b.value - a.value);
  if (items.length === 0) return `${title}. No data.`;

  const total = items.reduce((sum, item) => sum + item.value, 0);
  const top = items.slice(0, MAX_PARTS);
  const rest = items.length - top.length;
  const parts = [`${title}.`];
  if (hidden) {
    parts.push(`${plural(items.length, unit[0], unit[1])}.`);
    parts.push(`Largest first: ${top.map(item => item.label).join(', ')}.`);
  } else {
    parts.push(`${plural(items.length, unit[0], unit[1])}, total ${format(total)}.`);
    parts.push(`Largest: ${top.map(item => `${item.label} ${format(item.value)} (${Math.round((item.value / total) * 100)}%)`).join(', ')}.`);
  }
  if (rest > 0) parts.push(`And ${rest} more.`);
  return parts.join(' ');
}
