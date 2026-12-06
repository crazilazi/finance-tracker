import test from 'node:test';
import assert from 'node:assert/strict';
import { describeSeriesChart, describePartsChart } from '../src/utils/chartSummary.mjs';

const months = ['Jan 26', 'Feb 26', 'Mar 26'];

test('a series chart names the range, the peak and the latest value', () => {
  const text = describeSeriesChart('Monthly overview', {
    labels: months,
    datasets: [{ label: 'Expenses', data: [50000, 90000, 70000] }, { label: 'EMIs', data: [20000, 20000, 25000] }],
  }, { unit: ['month', 'months'] });
  assert.equal(text, 'Monthly overview. 3 months, Jan 26 to Mar 26. '
    + 'Expenses: highest ₹90,000 in Feb 26, latest ₹70,000 in Mar 26. '
    + 'EMIs: highest and latest ₹25,000 in Mar 26.');
});

test('a series chart with amounts hidden gives no number', () => {
  const text = describeSeriesChart('Monthly overview', {
    labels: months, datasets: [{ label: 'Expenses', data: [50, 90, 70] }],
  }, { hidden: true, unit: ['month', 'months'] });
  assert.equal(text, 'Monthly overview. 3 months, Jan 26 to Mar 26. Expenses: highest in Feb 26.');
  assert.ok(!text.includes('₹') && !text.includes('90'));
});

test('a series chart skips gaps and empty series, and says when there is nothing', () => {
  const text = describeSeriesChart('Trend', {
    labels: months,
    datasets: [{ label: 'Rent', data: [null, 30000, undefined] }, { label: 'Empty', data: [null, null, null] }],
  });
  assert.equal(text, 'Trend. 3 points, Jan 26 to Mar 26. Rent: highest and latest ₹30,000 in Feb 26.');
  assert.equal(describeSeriesChart('Trend', { labels: [], datasets: [] }), 'Trend. No data.');
  assert.equal(describeSeriesChart('Trend', null), 'Trend. No data.');
  assert.equal(describeSeriesChart('Trend', { labels: ['Jan 26'], datasets: [{ label: 'A', data: [5] }] }),
    'Trend. 1 point, Jan 26. A: highest and latest ₹5 in Jan 26.');
});

test('a series chart lists at most six series and counts the rest', () => {
  const datasets = Array.from({ length: 8 }, (_, i) => ({ label: `S${i + 1}`, data: [i, i + 1] }));
  const text = describeSeriesChart('Many', { labels: ['a', 'b'], datasets });
  assert.ok(text.includes('S6:'));
  assert.ok(!text.includes('S7:'));
  assert.ok(text.endsWith('And 2 more series.'));
});

test('a series chart accepts a custom formatter', () => {
  const text = describeSeriesChart('Loan', { labels: ['a', 'b'], datasets: [{ label: 'Outstanding', data: [200, 100] }] }, { format: (n) => `Rs ${n}` });
  assert.equal(text, 'Loan. 2 points, a to b. Outstanding: highest Rs 200 in a, latest Rs 100 in b.');
});

test('a parts chart sorts by size and gives shares of the total', () => {
  const text = describePartsChart('Spending by category', {
    labels: ['Food', 'Rent', 'Fuel', 'Nothing'], datasets: [{ data: [20000, 60000, 20000, 0] }],
  }, { unit: ['category', 'categories'] });
  assert.equal(text, 'Spending by category. 3 categories, total ₹1,00,000. Largest: Rent ₹60,000 (60%), Food ₹20,000 (20%), Fuel ₹20,000 (20%).');
});

test('a parts chart names five parts and counts the rest', () => {
  const labels = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  const text = describePartsChart('Split', { labels, datasets: [{ data: [7, 6, 5, 4, 3, 2, 1] }] });
  assert.ok(text.includes('Largest: A ₹7 (25%), B ₹6 (21%), C ₹5 (18%), D ₹4 (14%), E ₹3 (11%).'));
  assert.ok(text.endsWith('And 2 more.'));
});

test('a parts chart with amounts hidden gives the order only', () => {
  const text = describePartsChart('Split', { labels: ['Food', 'Rent'], datasets: [{ data: [20, 60] }] }, { hidden: true, unit: ['category', 'categories'] });
  assert.equal(text, 'Split. 2 categories. Largest first: Rent, Food.');
});

test('a parts chart with nothing to show says so', () => {
  assert.equal(describePartsChart('Split', { labels: ['A'], datasets: [{ data: [0] }] }), 'Split. No data.');
  assert.equal(describePartsChart('Split', undefined), 'Split. No data.');
});
