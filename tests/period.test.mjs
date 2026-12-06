import test from 'node:test';
import assert from 'node:assert/strict';
import { financialYearOf, fyFilterValue, fyLabel, parseFyFilter, financialYearOptions } from '../src/utils/period.mjs';
import { validateAnalyticsParams, validateListParams } from '../src/lib/validation.js';

test('a financial year starts in April', () => {
  assert.equal(financialYearOf('2026-04'), 2026);
  assert.equal(financialYearOf('2026-12'), 2026);
  assert.equal(financialYearOf('2027-01'), 2026);
  assert.equal(financialYearOf('2027-03'), 2026);
  assert.equal(financialYearOf('2026-03'), 2025);
  for (const bad of ['', null, undefined, '2026', '2026-13', '2026-4', 'fy2026']) assert.equal(financialYearOf(bad), null, String(bad));
});

test('labels use the two-digit end year', () => {
  assert.equal(fyLabel(2026), 'FY 2026-27');
  assert.equal(fyLabel(2099), 'FY 2099-00');
  assert.equal(fyLabel(2008), 'FY 2008-09');
  assert.equal(fyFilterValue(2026), 'fy2026');
});

test('parseFyFilter gives the first and last month', () => {
  assert.deepEqual(parseFyFilter('fy2026'), { startYear: 2026, from: '2026-04', to: '2027-03' });
  // Every month of the range belongs to that financial year, and the months either side do not
  const { from, to } = parseFyFilter('fy2026');
  assert.equal(financialYearOf(from), 2026);
  assert.equal(financialYearOf(to), 2026);
  assert.equal(financialYearOf('2026-03'), 2025);
  assert.equal(financialYearOf('2027-04'), 2027);
});

test('parseFyFilter leaves every other filter alone', () => {
  for (const other of ['all', 'last12', '2026', '2026-04', 'fy', 'fy26', 'fy20266', 'FY2026', '', null, undefined]) {
    assert.equal(parseFyFilter(other), null, String(other));
  }
});

test('financialYearOptions lists the years with entries, newest first, plus the current one', () => {
  const months = ['2026-11', '2026-04', '2026-03', '2025-01', '2024-12'];
  assert.deepEqual(financialYearOptions(months, '2026-12'), [2026, 2025, 2024]);
  // January to March belong to the financial year that started the year before
  assert.deepEqual(financialYearOptions(['2026-02'], '2027-05'), [2027, 2025]);
  assert.deepEqual(financialYearOptions([], '2026-12'), [2026]);
  assert.deepEqual(financialYearOptions(null, null), []);
});

test('the API accepts a financial-year filter and still refuses junk', () => {
  assert.equal(validateAnalyticsParams({ filter: 'fy2026' }).value.filter, 'fy2026');
  assert.equal(validateListParams({ filter: 'fy2026' }).value.filter, 'fy2026');
  for (const bad of ['fy26', 'fy20266', 'FY2026', 'fy2026-04', "fy2026'--"]) {
    assert.equal(validateAnalyticsParams({ filter: bad }).error, 'Invalid filter', bad);
  }
  for (const ok of ['all', 'last12', '2026', '2026-04']) assert.equal(validateListParams({ filter: ok }).value.filter, ok);
});
