import mssql from 'mssql';
import crypto from 'crypto';
import { normalizeType } from '../validation';
import { parseSmartQuery, isEmptySmartQuery } from '../../utils/smartQuery';
import { demoAmount, demoFactor } from '../privacy';
import { hideRows, hideSummary, demoSummaryConfig, shapeCategoriesForPrivacy } from './privacyTransforms';
import { loanSnapshot, currentMonth as currentMonthStr, addMonths } from '../../utils/loanMath';
import { monthsEndingAt } from '../../utils/budgetHistory.mjs';
import { loanBalanceAt, isValidGroup } from '../../utils/netWorth.mjs';
import { projectedCompletion, monthlyNeeded } from '../../utils/goalMath';
import { detectYearlyItems, nextDueDate, daysUntil } from '../../utils/cadence';
import { parseFyFilter } from '../../utils/period.mjs';
import { restoreBackup, accountCounts, hasData } from './restoreBackup.mjs';

let poolPromise = null;

const POOL_OPTIONS = {
  max: 10,
  min: 1, // Keep a minimum of 1 connection alive to prevent cold starts
  idleTimeoutMillis: 30000,
};
const DEFAULT_CONNECT_TIMEOUT_MS = 15000; // the driver's own default

/**
 * The pool waits 30 s for a connection by default. With a 30 s connect timeout
 * (the usual Azure connection string) the pool gave up a moment before the
 * driver did, and failed with "operation timed out for an unknown reason"
 * instead of the driver's error. Letting the pool wait a little longer than the
 * driver means the driver's error is the one that surfaces.
 */
function poolOptions(connectTimeoutMs) {
  const connectMs = Number(connectTimeoutMs) > 0 ? Number(connectTimeoutMs) : DEFAULT_CONNECT_TIMEOUT_MS;
  return { ...POOL_OPTIONS, acquireTimeoutMillis: connectMs + 5000, createTimeoutMillis: connectMs + 5000 };
}

async function initPool(config) {
  let pool;
  if (config.connectionString) {
    // Parse the ADO-style string ourselves so the pool options are applied;
    // mssql.connect(string) would otherwise fall back to the driver defaults.
    const parsed = mssql.ConnectionPool.parseConnectionString(config.connectionString);
    pool = await mssql.connect({ ...parsed, pool: { ...(parsed.pool || {}), ...poolOptions(parsed.connectionTimeout) } });
  } else {
    let srv = config.server || 'localhost';
    let port = 1433;

    // Clean up Azure connection strings like "tcp:server.database.windows.net,1433"
    if (srv.startsWith('tcp:')) srv = srv.replace('tcp:', '');
    if (srv.includes(',')) {
      const parts = srv.split(',');
      srv = parts[0];
      port = parseInt(parts[1], 10);
    }

    if (!config.user || !config.password) {
      throw new Error('Database credentials are not configured (set DATABASE_URL).');
    }

    const sqlConfig = {
      server: srv,
      port: port,
      database: config.database || 'GaddiTracker',
      user: config.user,
      password: config.password,
      options: {
        encrypt: srv.includes('database.windows.net'),
        trustServerCertificate: String(config.trustServerCertificate) === 'true',
      },
      pool: poolOptions(),
    };

    pool = await mssql.connect(sqlConfig);
  }

  return pool;
}

function getPool(config) {
  if (poolPromise) return poolPromise;
  // Reset on failure so the retry wrapper can establish a fresh connection
  poolPromise = initPool(config).catch(err => {
    poolPromise = null;
    throw err;
  });
  return poolPromise;
}

/** Error carrying an HTTP status so routes can answer 404/409 instead of 500. */
function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const REAL = { mode: 'real', demoKey: '', maskCategoryNames: false };
const num = (v) => (v === null || v === undefined ? null : parseFloat(v));
const shiftMonth = (month, delta) => addMonths(month, delta);

// ---- Paid state ---------------------------------------------------------------
//
// Expenses.paid_at: NULL = pending, a timestamp = paid (received / transferred).
// @paidMode on writes: 0 = no explicit choice, 1 = paid, 2 = pending.

const paidModeOf = (item) => (item.paid === true ? 1 : item.paid === false ? 2 : 0);

/** paid_at for a new row: explicit choice, else past months paid (at month end) and others pending. */
const INSERT_PAID_AT = `CASE @paidMode
    WHEN 1 THEN SYSUTCDATETIME()
    WHEN 2 THEN NULL
    ELSE CASE WHEN @month < @currentMonth THEN CAST(EOMONTH(CAST(@month + '-01' AS DATE)) AS DATETIME2) END
  END`;

/** paid_at for an existing row: only an explicit choice changes it. */
const UPDATE_PAID_AT = `CASE @paidMode
    WHEN 1 THEN COALESCE(paid_at, SYSUTCDATETIME())
    WHEN 2 THEN NULL
    ELSE paid_at
  END`;

function bindPaid(req, item) {
  req.input('paidMode', mssql.TinyInt, paidModeOf(item));
  req.input('currentMonth', mssql.VarChar(7), currentMonthStr());
}

/** paidAt (ISO string or null) and paid (boolean) on a row read with `e.paid_at AS paidAt`. */
const withPaid = (r) => {
  const paidAt = r.paidAt ? new Date(r.paidAt).toISOString() : null;
  return { ...r, paidAt, paid: paidAt !== null };
};

// ---- Privacy-aware amount expression --------------------------------------------

/**
 * SQL expression for an expense amount under the given privacy mode.
 * In demo mode every row is scaled by a factor in [0.55, 1.55) taken from
 * SHA-256(row id + demoKey). demoKey is an HMAC of the user id and seed under a
 * server secret, so the factor cannot be recomputed from anything the client
 * sees; table rows, aggregates and summaries still agree with each other.
 * Binds @demoKey on `req` when needed (once per request object).
 */
function amountExpr(req, privacy = REAL, alias = 'e') {
  if (privacy.mode !== 'demo') return `${alias}.amount`;
  if (!req.parameters || !req.parameters.demoKey) req.input('demoKey', mssql.NVarChar(64), String(privacy.demoKey || ''));
  const factor = `(0.55 + (CAST(SUBSTRING(HASHBYTES('SHA2_256', CONCAT(CAST(${alias}.id AS NVARCHAR(36)), @demoKey)), 1, 4) AS BIGINT) % 1000) / 1000.0)`;
  return `ROUND(${alias}.amount * ${factor}, CASE WHEN ${alias}.amount < 5000 THEN -1 ELSE -2 END)`;
}

// ---- WHERE clause builder ---------------------------------------------------

/**
 * Binds inputs on `req` and returns the WHERE clause (without the keyword)
 * for the standard expense query shape: FROM Expenses e JOIN Categories c JOIN Types t.
 * opts: { filter, userId, type, category, search, query, monthNum }
 */
function buildWhere(req, opts, privacy = REAL) {
  const { filter = 'all', userId, type, category, search, query, monthNum } = opts;
  const conditions = ['e.user_id = @userId'];
  req.input('userId', mssql.UniqueIdentifier, userId);
  const AMT = amountExpr(req, privacy);
  const real = privacy.mode === 'real';

  if (filter && filter !== 'all') {
    if (filter.startsWith('last')) {
      const n = parseInt(filter.replace('last', ''), 10);
      const current = currentMonthStr();
      req.input('monthCutoff', mssql.VarChar(7), shiftMonth(current, -(n - 1)));
      req.input('monthCurrent', mssql.VarChar(7), current);
      conditions.push('e.month >= @monthCutoff AND e.month <= @monthCurrent');
    } else if (parseFyFilter(filter)) {
      // A financial year, April to March
      const fy = parseFyFilter(filter);
      req.input('fyFrom', mssql.VarChar(7), fy.from);
      req.input('fyTo', mssql.VarChar(7), fy.to);
      conditions.push('e.month >= @fyFrom AND e.month <= @fyTo');
    } else if (filter.length === 4) {
      req.input('yearFilter', mssql.VarChar(4), filter);
      conditions.push('e.month LIKE @yearFilter + N\'-%\'');
    } else {
      req.input('monthFilter', mssql.VarChar(7), filter);
      conditions.push('e.month = @monthFilter');
    }
  }

  if (monthNum) {
    req.input('monthNum', mssql.VarChar(2), monthNum);
    conditions.push('RIGHT(e.month, 2) = @monthNum');
  }

  if (type && type !== 'all') {
    req.input('typeFilter', mssql.VarChar(20), type);
    conditions.push('t.name = @typeFilter');
  }
  if (category && category !== 'all') {
    req.input('categoryFilter', mssql.NVarChar(100), category);
    conditions.push('c.name = @categoryFilter');
  }
  if (search) {
    req.input('searchFilter', mssql.NVarChar(100), `%${search}%`);
    conditions.push(real
      ? '(c.name LIKE @searchFilter OR e.month LIKE @searchFilter OR e.notes LIKE @searchFilter)'
      : '(c.name LIKE @searchFilter OR e.month LIKE @searchFilter)');
  }

  const sq = parseSmartQuery(query);
  if (!isEmptySmartQuery(sq)) {
    // While amounts are hidden the amount expression is the real amount, so an
    // amount filter would let a locked tab bisect any row's value. Refuse it.
    const filtersAmount = sq.amountEq !== null || sq.amountMin !== null || sq.amountMax !== null;
    if (filtersAmount && privacy.mode === 'hidden') {
      throw httpError(423, 'Amounts are hidden. Unlock to filter by amount.');
    }
    if (sq.amountEq !== null) { req.input('sqEq', mssql.Decimal(18, 2), sq.amountEq); conditions.push(`${AMT} = @sqEq`); }
    if (sq.amountMin !== null) { req.input('sqMin', mssql.Decimal(18, 2), sq.amountMin); conditions.push(`${AMT} >= @sqMin`); }
    if (sq.amountMax !== null) { req.input('sqMax', mssql.Decimal(18, 2), sq.amountMax); conditions.push(`${AMT} <= @sqMax`); }
    if (sq.type) {
      const t = normalizeType(sq.type);
      if (t) { req.input('sqType', mssql.VarChar(20), t); conditions.push('t.name = @sqType'); }
      else conditions.push('1 = 0');
    }
    if (sq.category) { req.input('sqCat', mssql.NVarChar(120), `%${sq.category}%`); conditions.push('c.name LIKE @sqCat'); }
    if (real) {
      if (sq.notes) { req.input('sqNotes', mssql.NVarChar(220), `%${sq.notes}%`); conditions.push('e.notes LIKE @sqNotes'); }
      if (sq.sheet) { req.input('sqSheet', mssql.NVarChar(120), `%${sq.sheet}%`); conditions.push('e.sheet LIKE @sqSheet'); }
    } else if (sq.notes || sq.sheet) {
      conditions.push('1 = 0');
    }
    // Paid state reveals no amount, so it filters in every privacy mode
    if (sq.status === 'paid') conditions.push('e.paid_at IS NOT NULL');
    else if (sq.status === 'pending') conditions.push('e.paid_at IS NULL');
    if (sq.text) {
      req.input('sqText', mssql.NVarChar(220), `%${sq.text}%`);
      conditions.push(real
        ? '(c.name LIKE @sqText OR t.name LIKE @sqText OR e.notes LIKE @sqText OR e.sheet LIKE @sqText)'
        : '(c.name LIKE @sqText OR t.name LIKE @sqText)');
    }
  }

  return conditions.join(' AND ');
}

const EXPENSE_FROM = `
    FROM Expenses e
    JOIN Categories c ON e.category_id = c.id
    JOIN Types t ON e.type_id = t.id`;

// ---- Reads ------------------------------------------------------------------

/**
 * Paginated expense fetch with server-side filtering, sorting, and pagination.
 * `params` is expected to be pre-validated by validateListParams.
 */
export async function getExpensesPaginated(config, params, userId, privacy = REAL) {
  const pool = await getPool(config);

  const {
    filter = 'all', page = 1, pageSize = 50, sortCol = 'month', sortDir = 'desc',
    type = 'all', category = 'all', search = '', query = '', monthNum = null, isExport = false,
  } = params;

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safePageSize = Math.min(500, Math.max(1, parseInt(pageSize, 10) || 50));
  const offset = (safePage - 1) * safePageSize;
  const whereOpts = { filter, userId, type, category, search, query, monthNum };

  const req = pool.request();
  req.input('offset', mssql.Int, offset);
  req.input('pageSize', mssql.Int, safePageSize);
  const whereClause = buildWhere(req, whereOpts, privacy);
  const AMT = amountExpr(req, privacy);

  const allowedCols = ['month', 'category', 'amount', 'type'];
  // Sorting by the real amount would rank hidden rows by value; fall back to month.
  const effectiveSortCol = privacy.mode === 'hidden' && sortCol === 'amount' ? 'month' : sortCol;
  const safeCol = allowedCols.includes(effectiveSortCol)
    ? (effectiveSortCol === 'category' ? 'c.name' : effectiveSortCol === 'type' ? 't.name' : effectiveSortCol === 'amount' ? AMT : 'e.month')
    : 'e.month';
  const safeDir = sortDir === 'asc' ? 'ASC' : 'DESC';

  const dataResult = await req.query(`
    SELECT e.id as uuid, e.month, c.name as category, ${AMT} as amount, t.name as type, e.notes as tags, e.sheet, e.paid_at AS paidAt
    ${EXPENSE_FROM}
    WHERE ${whereClause}
    ORDER BY ${safeCol} ${safeDir}, e.id
    ${(isExport === 'true' || isExport === true) ? '' : 'OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY'}
  `);

  const countReq = pool.request();
  const countWhere = buildWhere(countReq, whereOpts, privacy);
  const countResult = await countReq.query(`SELECT COUNT(*) AS total ${EXPENSE_FROM} WHERE ${countWhere}`);

  let data = dataResult.recordset.map(withPaid);
  if (privacy.mode === 'hidden') data = hideRows(data);
  else if (privacy.mode === 'demo') data = data.map(r => ({ ...r, tags: null, sheet: null }));

  return { data, total: countResult.recordset[0]?.total || 0 };
}

export async function getAnalytics(config, params, userId, privacy = REAL) {
  const pool = await getPool(config);
  const { filter = 'all', query = '' } = params;
  const whereOpts = { filter, userId, query };

  const scoped = (sql) => {
    const r = pool.request();
    const where = buildWhere(r, whereOpts, privacy);
    const AMT = amountExpr(r, privacy);
    return r.query(sql.replace(/\{\{WHERE\}\}/g, where).replace(/\{\{AMT\}\}/g, AMT));
  };
  const byUser = (sql) => {
    const r = pool.request();
    r.input('userId', mssql.UniqueIdentifier, userId);
    return r.query(sql);
  };

  const [monthlyResult, catResult, matrixResult, allCatResult, allYearsResult, allMonthsResult, anomalyRaw] = await Promise.all([
    scoped(`SELECT e.month, t.name as type, SUM({{AMT}}) AS total ${EXPENSE_FROM} WHERE {{WHERE}} GROUP BY e.month, t.name ORDER BY e.month ASC`),
    scoped(`SELECT c.name as category, t.name as type, SUM({{AMT}}) AS total ${EXPENSE_FROM} WHERE {{WHERE}} GROUP BY c.name, t.name ORDER BY total DESC`),
    scoped(`SELECT e.month, c.name as category, SUM({{AMT}}) AS total ${EXPENSE_FROM} WHERE {{WHERE}} GROUP BY e.month, c.name`),
    byUser(`SELECT DISTINCT c.name as category FROM Expenses e JOIN Categories c ON e.category_id = c.id WHERE e.user_id = @userId ORDER BY c.name ASC`),
    byUser(`SELECT DISTINCT LEFT(e.month, 4) AS year FROM Expenses e WHERE e.user_id = @userId ORDER BY year DESC`),
    byUser(`SELECT DISTINCT e.month FROM Expenses e WHERE e.user_id = @userId ORDER BY e.month DESC`),
    scoped(`SELECT e.id as uuid, e.month, c.name as category, {{AMT}} as amount, t.name as type ${EXPENSE_FROM} WHERE {{WHERE}} ORDER BY e.month ASC`),
  ]);

  const monthlyTotals = {};
  for (const row of monthlyResult.recordset) {
    if (!monthlyTotals[row.month]) monthlyTotals[row.month] = { Expense: 0, EMI: 0, Saving: 0, Income: 0, total: 0 };
    monthlyTotals[row.month][row.type] = parseFloat(row.total);
    if (row.type !== 'Income') monthlyTotals[row.month].total += parseFloat(row.total);
  }

  const matrixValues = {};
  const catGrand = {};
  for (const row of matrixResult.recordset) {
    const amt = parseFloat(row.total);
    if (!matrixValues[row.month]) matrixValues[row.month] = {};
    matrixValues[row.month][row.category] = amt;
    catGrand[row.category] = (catGrand[row.category] || 0) + amt;
  }
  const categoryMatrix = {
    months: Object.keys(matrixValues).sort(),
    categories: Object.entries(catGrand).sort((a, b) => b[1] - a[1]).map(([name]) => name),
    values: matrixValues,
  };

  const months = Object.keys(monthlyTotals).sort();
  const categoryTotals = catResult.recordset.map(r => [r.category, parseFloat(r.total), r.type]);
  const allCategories = allCatResult.recordset.map(r => r.category);
  const allYears = allYearsResult.recordset.map(r => r.year);
  const allMonths = allMonthsResult.recordset.map(r => r.month);

  let openingBalance = 0;
  if (filter && filter !== 'all') {
    let cutoffStr;
    if (filter.startsWith('last')) cutoffStr = shiftMonth(currentMonthStr(), -(parseInt(filter.replace('last', ''), 10) - 1));
    else if (parseFyFilter(filter)) cutoffStr = parseFyFilter(filter).from;
    else if (filter.length === 4) cutoffStr = `${filter}-01`;
    else cutoffStr = filter;
    const obReq = pool.request();
    obReq.input('userId', mssql.UniqueIdentifier, userId);
    obReq.input('cutoffStr', mssql.VarChar(7), cutoffStr);
    const AMT = amountExpr(obReq, privacy);
    const obResult = await obReq.query(`
      SELECT SUM(CASE WHEN t.name = 'Income' THEN ${AMT} ELSE -${AMT} END) as bal
      FROM Expenses e
      JOIN Types t ON e.type_id = t.id
      WHERE e.user_id = @userId AND e.month < @cutoffStr
    `);
    openingBalance = obResult.recordset[0]?.bal || 0;
  }

  const [usual, budgetStatus, cardCategories] = await Promise.all([
    getUsualCategories(pool, userId, currentMonthStr()),
    getBudgetStatus(pool, userId, currentMonthStr(), privacy),
    getCardCategoryNames(pool, userId),
  ]);

  return {
    monthlyTotals, months, categoryTotals, categoryMatrix, allCategories, allYears, allMonths, openingBalance,
    usualCategories: usual.map(c => c.name),
    budgetStatus,
    cardCategories,
    rawForAnomalies: anomalyRaw.recordset,
  };
}

/**
 * Names of the categories set up as credit cards (a statement day or a due day).
 * Archived ones are included: their past rows are still card spending.
 */
async function getCardCategoryNames(pool, userId) {
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query(`
    SELECT name FROM Categories
    WHERE user_id = @userId AND (card_due_day IS NOT NULL OR card_statement_day IS NOT NULL)
  `);
  return res.recordset.map(r => r.name);
}

/** Spent vs budget for every category that has a budget, for one month. */
async function getBudgetStatus(pool, userId, month, privacy = REAL) {
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('month', mssql.VarChar(7), month);
  const AMT = amountExpr(req, privacy);
  const res = await req.query(`
    SELECT c.id AS category_id, c.name AS category, c.icon, c.budget_amount,
           ISNULL((SELECT SUM(${AMT}) FROM Expenses e WHERE e.category_id = c.id AND e.user_id = c.user_id AND e.month = @month), 0) AS spent
    FROM Categories c
    WHERE c.user_id = @userId AND c.archived = 0 AND c.budget_amount IS NOT NULL AND c.budget_amount > 0
    ORDER BY c.name
  `);
  return res.recordset.map(r => {
    const budget = privacy.mode === 'demo' ? demoAmount(num(r.budget_amount), privacy.demoKey, `cat-budget:${r.category_id}`) : num(r.budget_amount);
    const spent = num(r.spent) || 0;
    return { categoryId: r.category_id, category: r.category, icon: r.icon, month, budget, spent, pct: budget ? Math.round((spent / budget) * 100) : 0 };
  });
}

// ---- Month summary ("This month" card) --------------------------------------

/**
 * Categories the user records every month: flagged recurring, or present in
 * at least 4 of the 6 months before `refMonth`. Archived categories are excluded.
 */
async function getUsualCategories(pool, userId, refMonth) {
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('fromMonth', mssql.VarChar(7), shiftMonth(refMonth, -6));
  req.input('refMonth', mssql.VarChar(7), refMonth);
  const res = await req.query(`
    SELECT c.id, c.name, t.name AS type, c.icon, c.color, c.is_recurring, c.default_amount, c.budget_amount,
           COUNT(DISTINCT CASE WHEN e.month >= @fromMonth AND e.month < @refMonth THEN e.month END) AS recent_months
    FROM Categories c
    JOIN Types t ON c.type_id = t.id
    LEFT JOIN Expenses e ON e.category_id = c.id AND e.user_id = c.user_id
    WHERE c.user_id = @userId AND c.archived = 0
    GROUP BY c.id, c.name, t.name, c.icon, c.color, c.is_recurring, c.default_amount, c.budget_amount
    HAVING c.is_recurring = 1
        OR COUNT(DISTINCT CASE WHEN e.month >= @fromMonth AND e.month < @refMonth THEN e.month END) >= 4
    ORDER BY c.name ASC
  `);
  return res.recordset;
}

export async function getMonthSummary(config, month, userId, privacy = REAL) {
  const pool = await getPool(config);
  const usual = await getUsualCategories(pool, userId, month);

  const recordedReq = pool.request();
  recordedReq.input('userId', mssql.UniqueIdentifier, userId);
  recordedReq.input('month', mssql.VarChar(7), month);
  const AMT1 = amountExpr(recordedReq, privacy);
  const recorded = (await recordedReq.query(`
    SELECT e.id AS uuid, c.id AS category_id, c.name AS category, t.name AS type, ${AMT1} AS amount, e.notes, e.paid_at AS paidAt
    ${EXPENSE_FROM}
    WHERE e.user_id = @userId AND e.month = @month
  `)).recordset.map(withPaid);

  const lastReq = pool.request();
  lastReq.input('userId', mssql.UniqueIdentifier, userId);
  lastReq.input('month', mssql.VarChar(7), month);
  lastReq.input('fromMonth', mssql.VarChar(7), shiftMonth(month, -12));
  const AMT2 = amountExpr(lastReq, privacy);
  const history = (await lastReq.query(`
    SELECT c.id AS category_id, e.month, ${AMT2} AS amount
    ${EXPENSE_FROM}
    WHERE e.user_id = @userId AND e.month < @month AND e.month >= @fromMonth
    ORDER BY e.month DESC
  `)).recordset;

  const lastByCategory = {};
  for (const row of history) {
    const key = String(row.category_id).toLowerCase();
    if (!lastByCategory[key]) lastByCategory[key] = { amount: parseFloat(row.amount), month: row.month };
  }
  const recordedByCategory = {};
  for (const row of recorded) {
    const key = String(row.category_id).toLowerCase();
    if (!recordedByCategory[key]) recordedByCategory[key] = { uuid: row.uuid, amount: parseFloat(row.amount), notes: row.notes, paid: row.paid, paidAt: row.paidAt };
  }

  const items = usual.map(c => {
    const key = String(c.id).toLowerCase();
    const rec = recordedByCategory[key] || null;
    const last = lastByCategory[key] || null;
    const defaultAmount = num(c.default_amount);
    return {
      categoryId: c.id, category: c.name, type: c.type, icon: c.icon, color: c.color,
      isRecurring: !!c.is_recurring, budget: num(c.budget_amount),
      recorded: !!rec, uuid: rec?.uuid || null, amount: rec ? rec.amount : null,
      paid: rec ? rec.paid : false, paidAt: rec ? rec.paidAt : null,
      lastAmount: last ? last.amount : null, lastMonth: last ? last.month : null,
      suggestedAmount: defaultAmount ?? (last ? last.amount : null),
    };
  });

  const monthTotal = recorded.filter(r => r.type !== 'Income').reduce((s, r) => s + parseFloat(r.amount), 0);
  const monthIncome = recorded.filter(r => r.type === 'Income').reduce((s, r) => s + parseFloat(r.amount), 0);
  const missing = items.filter(i => !i.recorded);
  const extras = recorded
    .filter(r => !usual.some(c => String(c.id).toLowerCase() === String(r.category_id).toLowerCase()))
    .map(r => ({ category: r.category, type: r.type, amount: parseFloat(r.amount), uuid: r.uuid, paid: r.paid, paidAt: r.paidAt }));

  const pendingRows = recorded.filter(r => !r.paid);
  const sumOf = (rows) => rows.reduce((s, r) => s + parseFloat(r.amount), 0);

  let summary = {
    month, items, extras,
    usualCount: items.length,
    recordedCount: items.length - missing.length,
    missingCount: missing.length,
    missingSuggestedTotal: missing.reduce((s, i) => s + (i.suggestedAmount || 0), 0),
    monthTotal, monthIncome,
    recordedRows: recorded.length,
    paidCount: recorded.length - pendingRows.length,
    pendingCount: pendingRows.length,
    pendingOutflow: sumOf(pendingRows.filter(r => r.type !== 'Income')),
    pendingIncome: sumOf(pendingRows.filter(r => r.type === 'Income')),
  };
  if (privacy.mode === 'hidden') summary = hideSummary(summary);
  else if (privacy.mode === 'demo') summary = demoSummaryConfig(summary, privacy.demoKey);
  return summary;
}

// ---- Reference data resolution ---------------------------------------------

const UNIQUE_VIOLATION = new Set([2601, 2627]);

const isUniqueViolation = (err) => UNIQUE_VIOLATION.has(err?.number ?? err?.originalError?.info?.number);

/** 409 for an edit that would give one (month, category) two rows. */
function duplicateEntryError(item) {
  return httpError(409, `There is already an entry for ${item.category} in ${item.month}. Edit that entry instead, or delete it first.`);
}

/**
 * Resolve (and lazily create) the Types / Categories rows for an expense.
 * `executor` is either a ConnectionPool or a Transaction so that the lookups
 * participate in the caller's transaction and roll back with it.
 * Category names match case- and accent-insensitively.
 */
async function resolveRelations(executor, categoryName, typeName, userId) {
  const type = normalizeType(typeName || 'Expense');
  if (!type) throw new Error(`Unsupported expense type "${typeName}"`);

  const name = String(categoryName || '').trim().slice(0, 100);
  if (!name) throw new Error('Category name is required');

  const typeReq = new mssql.Request(executor);
  typeReq.input('tname', mssql.VarChar(50), type);
  let typeId = (await typeReq.query('SELECT id FROM Types WHERE name = @tname')).recordset[0]?.id;
  if (!typeId) {
    typeId = crypto.randomUUID();
    const insertType = new mssql.Request(executor);
    insertType.input('tid', mssql.UniqueIdentifier, typeId);
    insertType.input('tname', mssql.VarChar(50), type);
    await insertType.query('INSERT INTO Types (id, name) VALUES (@tid, @tname)');
  }

  const findCategory = async () => {
    const r = new mssql.Request(executor);
    r.input('cname', mssql.NVarChar(100), name);
    r.input('tid', mssql.UniqueIdentifier, typeId);
    r.input('uid', mssql.UniqueIdentifier, userId);
    const res = await r.query(`
      SELECT TOP 1 id FROM Categories
      WHERE name COLLATE Latin1_General_CI_AI = @cname COLLATE Latin1_General_CI_AI
        AND type_id = @tid AND user_id = @uid
      ORDER BY CASE WHEN name = @cname THEN 0 ELSE 1 END
    `);
    return res.recordset[0]?.id;
  };

  let catId = await findCategory();
  if (!catId) {
    const newCatId = crypto.randomUUID();
    const insertCat = new mssql.Request(executor);
    insertCat.input('cid', mssql.UniqueIdentifier, newCatId);
    insertCat.input('cname', mssql.NVarChar(100), name);
    insertCat.input('tid', mssql.UniqueIdentifier, typeId);
    insertCat.input('uid', mssql.UniqueIdentifier, userId);
    try {
      await insertCat.query('INSERT INTO Categories (id, name, type_id, user_id) VALUES (@cid, @cname, @tid, @uid)');
      catId = newCatId;
    } catch (err) {
      if (!UNIQUE_VIOLATION.has(err.number)) throw err;
      catId = await findCategory();
      if (!catId) throw err;
    }
  }

  return { typeId, catId };
}

/**
 * Insert or overwrite the single expense row for (month, category, user).
 * With insertOnly, an existing row is left untouched and null is returned so
 * a locked (hidden-mode) tab can add entries without ever changing stored amounts.
 */
async function upsertByMonthCategory(executor, item, typeId, catId, userId, { insertOnly = false } = {}) {
  const id = item.uuid || crypto.randomUUID();
  const req = new mssql.Request(executor);
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('month', mssql.VarChar(7), item.month);
  req.input('cid', mssql.UniqueIdentifier, catId);
  req.input('amount', mssql.Decimal(18, 2), item.amount);
  req.input('tid', mssql.UniqueIdentifier, typeId);
  req.input('notes', mssql.NVarChar(500), item.tags || null);
  req.input('sheet', mssql.NVarChar(100), item.sheet || null);
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('insertOnly', mssql.Bit, insertOnly ? 1 : 0);
  bindPaid(req, item);

  const res = await req.query(`
    DECLARE @existingId UNIQUEIDENTIFIER;
    -- UPDLOCK + HOLDLOCK: concurrent upserts of the same (user, month, category)
    -- serialise here instead of both inserting (see migration 006).
    SELECT TOP 1 @existingId = id FROM Expenses WITH (UPDLOCK, HOLDLOCK)
    WHERE month = @month AND category_id = @cid AND user_id = @userId;

    IF @existingId IS NOT NULL
    BEGIN
      IF @insertOnly = 0
        UPDATE Expenses
        SET amount = @amount, type_id = @tid, notes = @notes, sheet = @sheet, paid_at = ${UPDATE_PAID_AT}
        WHERE id = @existingId;
      SELECT @existingId AS finalUuid, CAST(1 AS BIT) AS existed;
    END
    ELSE
    BEGIN
      INSERT INTO Expenses (id, month, category_id, amount, type_id, notes, sheet, user_id, paid_at)
      VALUES (@id, @month, @cid, @amount, @tid, @notes, @sheet, @userId, ${INSERT_PAID_AT});
      SELECT @id AS finalUuid, CAST(0 AS BIT) AS existed;
    END
  `);

  const row = res.recordset[0];
  if (insertOnly && row?.existed) return null;
  return row?.finalUuid || id;
}

async function updateOwnedExpense(executor, uuid, item, typeId, catId, userId) {
  const req = new mssql.Request(executor);
  req.input('id', mssql.UniqueIdentifier, uuid);
  req.input('month', mssql.VarChar(7), item.month);
  req.input('cid', mssql.UniqueIdentifier, catId);
  req.input('amount', mssql.Decimal(18, 2), item.amount);
  req.input('tid', mssql.UniqueIdentifier, typeId);
  req.input('notes', mssql.NVarChar(500), item.tags || null);
  req.input('sheet', mssql.NVarChar(100), item.sheet || null);
  req.input('userId', mssql.UniqueIdentifier, userId);

  bindPaid(req, item);

  const res = await req.query(`
    UPDATE Expenses
    SET month = @month, category_id = @cid, amount = @amount, type_id = @tid, notes = @notes, sheet = @sheet,
        paid_at = ${UPDATE_PAID_AT}
    WHERE id = @id AND user_id = @userId
  `);
  return (res.rowsAffected[0] || 0) > 0;
}

async function withTransaction(pool, work) {
  const transaction = new mssql.Transaction(pool);
  await transaction.begin();
  try {
    const result = await work(transaction);
    await transaction.commit();
    return result;
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* already rolled back */ }
    throw err;
  }
}

// ---- Expense mutations -----------------------------------------------------

/**
 * opts.insertOnly: refuse (409) instead of overwriting when (month, category)
 * already has a row. Used while the tab is locked.
 */
export async function createExpense(config, item, userId, { insertOnly = false } = {}) {
  const pool = await getPool(config);
  const finalUuid = await withTransaction(pool, async (tx) => {
    const { typeId, catId } = await resolveRelations(tx, item.category, item.type, userId);
    return upsertByMonthCategory(tx, item, typeId, catId, userId, { insertOnly });
  });
  if (finalUuid === null) {
    throw httpError(409, `${item.category} is already recorded for ${item.month}. Unlock to change the existing entry.`);
  }
  return { success: true, data: { ...item, uuid: finalUuid } };
}

export async function updateExpense(config, uuid, item, userId) {
  const pool = await getPool(config);
  try {
    const updated = await withTransaction(pool, async (tx) => {
      const { typeId, catId } = await resolveRelations(tx, item.category, item.type, userId);
      return updateOwnedExpense(tx, uuid, item, typeId, catId, userId);
    });
    return { success: updated, updated };
  } catch (err) {
    // Moving a row onto a month and category that already has one
    if (isUniqueViolation(err)) throw duplicateEntryError(item);
    throw err;
  }
}

export async function deleteExpense(config, uuid, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, uuid);
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('DELETE FROM Expenses WHERE id = @id AND user_id = @userId');
  const deleted = (res.rowsAffected[0] || 0) > 0;
  return { success: deleted, deleted };
}

/**
 * Marks rows paid or pending. items: [{ uuid, paid, paidAt? }] (validated).
 * Marking an already-paid row paid keeps its date unless paidAt is given
 * (undo restores the original date that way). Rows that would not change,
 * and rows owned by someone else, are left alone.
 * Returns { updated, changes: [{ uuid, previous, current }] } with ISO dates or null.
 */
export async function setExpensesPaid(config, items, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('items', mssql.NVarChar(mssql.MAX), JSON.stringify(items.map(i => ({ id: i.uuid, paid: i.paid ? 1 : 0, paidAt: i.paidAt || null }))));
  const res = await req.query(`
    DECLARE @changes TABLE (id UNIQUEIDENTIFIER, previous DATETIME2 NULL, current_ DATETIME2 NULL);

    UPDATE e
    SET e.paid_at = CASE WHEN j.paid = 1 THEN COALESCE(j.paidAt, e.paid_at, SYSUTCDATETIME()) END
    OUTPUT inserted.id, deleted.paid_at, inserted.paid_at INTO @changes
    FROM Expenses e
    JOIN OPENJSON(@items) WITH (id UNIQUEIDENTIFIER '$.id', paid BIT '$.paid', paidAt DATETIME2 '$.paidAt') j ON j.id = e.id
    WHERE e.user_id = @userId
      AND NOT (j.paid = 1 AND j.paidAt IS NULL AND e.paid_at IS NOT NULL)
      AND NOT (j.paid = 0 AND e.paid_at IS NULL);

    SELECT id, previous, current_ FROM @changes;
  `);
  const iso = (d) => (d ? new Date(d).toISOString() : null);
  const changes = res.recordset.map(r => ({ uuid: r.id, previous: iso(r.previous), current: iso(r.current_) }));
  return { updated: changes.length, changes };
}

/**
 * Bulk upsert used by the statement reconciler and fill-month.
 * Items carrying a uuid update that row when the caller owns it; everything
 * else is merged by (month, category) exactly like createExpense.
 * opts.insertOnly: never touch existing rows; they are counted in `skipped`.
 */
export async function bulkSyncExpenses(config, items, userId, { insertOnly = false } = {}) {
  const pool = await getPool(config);
  let updated = 0;
  let merged = 0;
  let skipped = 0;

  let current = null;
  try {
    await withTransaction(pool, async (tx) => {
      for (const item of items) {
        current = item;
        const { typeId, catId } = await resolveRelations(tx, item.category, item.type, userId);
        if (item.uuid && !insertOnly) {
          const ok = await updateOwnedExpense(tx, item.uuid, item, typeId, catId, userId);
          if (ok) { updated++; continue; }
        }
        const result = await upsertByMonthCategory(tx, { ...item, uuid: undefined }, typeId, catId, userId, { insertOnly });
        if (result === null) skipped++;
        else merged++;
      }
    });
  } catch (err) {
    if (isUniqueViolation(err) && current) throw duplicateEntryError(current);
    throw err;
  }

  return { success: true, updated, merged, skipped };
}

// ---- Entry history (Expenses_Audit, written by trg_Expenses_Audit) -------------
//
// The trigger stores the row as it was after each insert and update, and as it
// was when deleted. audit_timestamp is GETDATE(), which is UTC on Azure SQL
// Database; the driver reads it as UTC (useUTC, on by default).

const HISTORY_LIMIT = 200;
const DELETED_LIMIT = 200;

const AUDIT_COLUMNS = `
    a.audit_id AS auditId, a.audit_action AS action, a.audit_timestamp AS at, a.id AS uuid,
    a.month, a.category_id AS categoryId, c.name AS category, t.name AS type,
    a.amount, a.notes AS tags, a.sheet, a.paid_at AS paidAt`;

const shapeVersion = (r) => ({
  ...r,
  amount: num(r.amount),
  at: r.at ? new Date(r.at).toISOString() : null,
  paidAt: r.paidAt ? new Date(r.paidAt).toISOString() : null,
});

/** Expenses_Archive exists only after scripts/archive-old-expenses.js has been used. */
async function hasArchiveTable(pool) {
  const res = await pool.request().query(`SELECT OBJECT_ID('Expenses_Archive', 'U') AS id`);
  return !!res.recordset[0]?.id;
}

/**
 * Every recorded version of one entry, newest first (at most HISTORY_LIMIT):
 * { exists, total, versions }. `exists` says whether the entry is still there;
 * `total` counts all versions, so the caller can tell when the list is cut off.
 * The audit table has no foreign keys, so a version's category may be gone
 * (category: null). Real amounts and notes: serve to an unlocked tab only.
 */
export async function getExpenseHistory(config, uuid, userId) {
  const pool = await getPool(config);
  const bind = (req) => {
    req.input('id', mssql.UniqueIdentifier, uuid);
    req.input('userId', mssql.UniqueIdentifier, userId);
    return req;
  };

  const list = bind(pool.request());
  list.input('limit', mssql.Int, HISTORY_LIMIT);
  const versions = (await list.query(`
    SELECT TOP (@limit) ${AUDIT_COLUMNS}
    FROM Expenses_Audit a
    LEFT JOIN Categories c ON c.id = a.category_id AND c.user_id = a.user_id
    LEFT JOIN Types t ON t.id = a.type_id
    WHERE a.id = @id AND a.user_id = @userId
    ORDER BY a.audit_timestamp DESC
  `)).recordset.map(shapeVersion);

  const state = (await bind(pool.request()).query(`
    SELECT (SELECT COUNT(*) FROM Expenses_Audit WHERE id = @id AND user_id = @userId) AS total,
           (SELECT COUNT(*) FROM Expenses WHERE id = @id AND user_id = @userId) AS present
  `)).recordset[0];

  return { exists: state.present > 0, total: state.total, versions };
}

/**
 * Deleted entries that can be looked at and restored, newest first (at most
 * DELETED_LIMIT): the last recorded state of every row that is no longer in
 * Expenses. Left out: rows moved to Expenses_Archive (the archive script
 * brings those back) and rows whose category no longer exists (there is
 * nothing to restore them into). `occupied` is true when the month and
 * category have an entry again, so a restore would be refused.
 */
export async function getDeletedExpenses(config, userId) {
  const pool = await getPool(config);
  const archive = await hasArchiveTable(pool);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('limit', mssql.Int, DELETED_LIMIT);
  const res = await req.query(`
    SELECT TOP (@limit) ${AUDIT_COLUMNS},
      (SELECT COUNT(*) FROM Expenses o
       WHERE o.user_id = a.user_id AND o.month = a.month AND o.category_id = a.category_id) AS occupied
    FROM Expenses_Audit a
    JOIN Categories c ON c.id = a.category_id AND c.user_id = a.user_id
    JOIN Types t ON t.id = c.type_id
    WHERE a.user_id = @userId AND a.audit_action = 'DELETE'
      AND NOT EXISTS (SELECT 1 FROM Expenses e WHERE e.id = a.id)
      AND NOT EXISTS (
        SELECT 1 FROM Expenses_Audit n
        WHERE n.id = a.id AND n.audit_action = 'DELETE' AND n.audit_timestamp > a.audit_timestamp)
      ${archive ? 'AND NOT EXISTS (SELECT 1 FROM Expenses_Archive x WHERE x.id = a.id)' : ''}
    ORDER BY a.audit_timestamp DESC
  `);
  return res.recordset.map(r => ({ ...shapeVersion(r), occupied: r.occupied > 0 }));
}

/**
 * Puts a deleted entry back as it was when deleted, with its old id, from the
 * DELETE row `auditId` of the audit table. The type is the category's current
 * type. Refused with 409 when the entry is already back, was archived, its
 * category is gone, or the month and category have another entry by now.
 * The insert is itself recorded by the trigger, so history shows the restore.
 */
export async function restoreDeletedExpense(config, auditId, userId) {
  const pool = await getPool(config);
  const archive = await hasArchiveTable(pool);
  let found = null;
  try {
    return await withTransaction(pool, async (tx) => {
      const read = new mssql.Request(tx);
      read.input('auditId', mssql.UniqueIdentifier, auditId);
      read.input('userId', mssql.UniqueIdentifier, userId);
      found = (await read.query(`
        SELECT ${AUDIT_COLUMNS}
        FROM Expenses_Audit a
        LEFT JOIN Categories c ON c.id = a.category_id AND c.user_id = a.user_id
        LEFT JOIN Types t ON t.id = c.type_id
        WHERE a.audit_id = @auditId AND a.user_id = @userId AND a.audit_action = 'DELETE'
      `)).recordset[0];
      if (!found) throw httpError(404, 'Deleted entry not found');
      if (!found.category) throw httpError(409, 'The category this entry belonged to no longer exists, so it cannot be restored.');

      const req = new mssql.Request(tx);
      req.input('auditId', mssql.UniqueIdentifier, auditId);
      req.input('userId', mssql.UniqueIdentifier, userId);
      const res = await req.query(`
        DECLARE @id UNIQUEIDENTIFIER, @month VARCHAR(7), @categoryId UNIQUEIDENTIFIER;
        SELECT @id = id, @month = month, @categoryId = category_id
        FROM Expenses_Audit WHERE audit_id = @auditId AND user_id = @userId;

        DECLARE @outcome VARCHAR(10) = 'restored';
        -- UPDLOCK + HOLDLOCK: two restores of the same entry serialise here
        IF EXISTS (SELECT 1 FROM Expenses WITH (UPDLOCK, HOLDLOCK) WHERE id = @id)
        BEGIN
          SET @outcome = 'present';
        END
        ${archive ? `ELSE IF EXISTS (SELECT 1 FROM Expenses_Archive WHERE id = @id)
        BEGIN
          SET @outcome = 'archived';
        END` : ''}
        ELSE IF EXISTS (SELECT 1 FROM Expenses WITH (UPDLOCK, HOLDLOCK)
                        WHERE user_id = @userId AND month = @month AND category_id = @categoryId)
        BEGIN
          SET @outcome = 'occupied';
        END
        ELSE
        BEGIN
          INSERT INTO Expenses (id, user_id, category_id, type_id, month, amount, notes, sheet, paid_at)
          SELECT a.id, a.user_id, a.category_id, c.type_id, a.month, a.amount, a.notes, a.sheet, a.paid_at
          FROM Expenses_Audit a
          JOIN Categories c ON c.id = a.category_id AND c.user_id = a.user_id
          WHERE a.audit_id = @auditId AND a.user_id = @userId;
        END

        SELECT @outcome AS outcome;
      `);

      const outcome = res.recordset[0]?.outcome;
      if (outcome === 'present') throw httpError(409, 'This entry is already back in your entries.');
      if (outcome === 'archived') throw httpError(409, 'This entry was moved to the archive. Bring archived rows back with scripts/archive-old-expenses.js.');
      if (outcome === 'occupied') throw duplicateEntryError(found);

      const v = shapeVersion(found);
      return {
        success: true,
        restored: withPaid({ uuid: v.uuid, month: v.month, category: v.category, type: v.type, amount: v.amount, tags: v.tags, sheet: v.sheet, paidAt: v.paidAt }),
      };
    });
  } catch (err) {
    // Lost a race with a new entry for the same month and category
    if (isUniqueViolation(err) && found) throw duplicateEntryError(found);
    throw err;
  }
}

// ---- Users -----------------------------------------------------------------

/**
 * Find the user for an OAuth identity, or create one. Matching is by
 * (provider, provider id) only. Rows created before OAuth (legacy migration,
 * --seed imports) are never linked automatically, because a matching username
 * proves nothing about who owns the data; link them explicitly with
 * scripts/link-legacy-user.js.
 */
export async function verifyOrCreateUser(config, profile) {
  const pool = await getPool(config);
  const { oauth_provider, oauth_id, username, email } = profile;

  if (!oauth_provider || !oauth_id || !username) {
    throw new Error('Incomplete OAuth profile');
  }

  const byIdentity = pool.request();
  byIdentity.input('oauth_provider', mssql.VarChar(50), oauth_provider);
  byIdentity.input('oauth_id', mssql.VarChar(100), oauth_id);
  const existing = await byIdentity.query(`
    SELECT TOP 1 id, username, email FROM Users
    WHERE oauth_provider = @oauth_provider AND oauth_id = @oauth_id
  `);
  if (existing.recordset.length > 0) return existing.recordset[0];

  const newUserId = crypto.randomUUID();
  const insertReq = pool.request();
  insertReq.input('id', mssql.UniqueIdentifier, newUserId);
  insertReq.input('oauth_provider', mssql.VarChar(50), oauth_provider);
  insertReq.input('oauth_id', mssql.VarChar(100), oauth_id);
  insertReq.input('username', mssql.NVarChar(100), username);
  insertReq.input('email', mssql.VarChar(255), email || null);
  const insertRes = await insertReq.query(`
    INSERT INTO Users (id, oauth_provider, oauth_id, username, email)
    OUTPUT INSERTED.id, INSERTED.username, INSERTED.email
    VALUES (@id, @oauth_provider, @oauth_id, @username, @email)
  `);
  return insertRes.recordset[0];
}

// ---- User settings ---------------------------------------------------------

export async function getUserSettings(config, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('SELECT settings FROM UserSettings WHERE user_id = @userId');
  if (!res.recordset[0]) return null;
  try { return JSON.parse(res.recordset[0].settings); } catch { return null; }
}

// ---- Sessions (see src/lib/session.js, migration 008) --------------------------

/**
 * Everything a request needs to trust its session cookie, in one round trip:
 * the user's identity and session version, whether this session id was
 * revoked by Log out, and the user's settings. null when the user no longer
 * exists. Needs migration 008; without it the query fails and so does the
 * request, rather than serving a session that cannot be revoked.
 */
export async function getSessionState(config, userId, jti) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('jti', mssql.UniqueIdentifier, jti || null);
  const res = await req.query(`
    SELECT u.oauth_provider, u.oauth_id, u.session_version,
           CASE WHEN @jti IS NOT NULL AND EXISTS (SELECT 1 FROM RevokedSessions r WHERE r.jti = @jti) THEN 1 ELSE 0 END AS revoked,
           s.settings
    FROM Users u LEFT JOIN UserSettings s ON s.user_id = u.id
    WHERE u.id = @userId`);
  const row = res.recordset[0];
  if (!row) return null;
  let settings = null;
  try { settings = row.settings ? JSON.parse(row.settings) : null; } catch { settings = null; }
  return {
    oauthProvider: row.oauth_provider || null,
    oauthId: row.oauth_id || null,
    sessionVersion: Number(row.session_version) || 0,
    revoked: row.revoked === 1 || row.revoked === true,
    settings,
  };
}

/** Current session version for signing a new cookie. */
export async function getSessionVersion(config, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('SELECT session_version FROM Users WHERE id = @userId');
  return Number(res.recordset[0]?.session_version || 0);
}

/** Ends every session of the user at once. Returns the new version. */
export async function bumpSessionVersion(config, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query(`
    UPDATE Users SET session_version = session_version + 1
    OUTPUT inserted.session_version
    WHERE id = @userId`);
  if (!res.recordset[0]) throw httpError(404, 'User not found');
  return Number(res.recordset[0].session_version);
}

/** Ends one session (Log out). Idempotent; expired entries are pruned. */
export async function revokeSession(config, { jti, userId, expiresAt }) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('jti', mssql.UniqueIdentifier, jti);
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('expiresAt', mssql.DateTime2, expiresAt);
  await req.query(`
    IF NOT EXISTS (SELECT 1 FROM RevokedSessions WHERE jti = @jti)
      INSERT INTO RevokedSessions (jti, user_id, expires_at) VALUES (@jti, @userId, @expiresAt);
    DELETE FROM RevokedSessions WHERE expires_at < SYSUTCDATETIME();
  `);
}

// ---- Unlock PIN attempts (see src/pages/api/privacy/unlock.js) -----------------

/**
 * Reserves one PIN attempt for the user before the PIN is checked.
 * Returns { attempt, lockedUntil }: attempt is the 1-based attempt number since
 * the last correct PIN, or null when unlocking is currently locked out.
 */
export async function reservePinAttempt(config, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query(`
    MERGE UnlockAttempts WITH (HOLDLOCK) AS t
    USING (SELECT @userId AS user_id) AS s ON t.user_id = s.user_id
    WHEN MATCHED AND (t.locked_until IS NULL OR t.locked_until <= SYSUTCDATETIME()) THEN
      UPDATE SET attempt_count = t.attempt_count + 1, locked_until = NULL, updated_at = SYSUTCDATETIME()
    WHEN NOT MATCHED THEN
      INSERT (user_id, attempt_count, lockout_count, locked_until, updated_at)
      VALUES (@userId, 1, 0, NULL, SYSUTCDATETIME())
    OUTPUT inserted.attempt_count AS attempt;
    SELECT locked_until FROM UnlockAttempts WHERE user_id = @userId;
  `);
  const attempt = res.recordsets[0]?.[0]?.attempt ?? null;
  const lockedUntil = res.recordsets[1]?.[0]?.locked_until || null;
  return { attempt, lockedUntil: attempt === null ? lockedUntil : null };
}

/**
 * Starts a lockout: 15 min, doubling with each consecutive lockout, capped at
 * 24 h. A no-op while a lockout is already running. Returns the lockout end.
 */
export async function lockPinAttempts(config, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query(`
    UPDATE UnlockAttempts
    SET locked_until = DATEADD(MINUTE, CASE WHEN lockout_count >= 7 THEN 1440 ELSE 15 * POWER(2, lockout_count) END, SYSUTCDATETIME()),
        lockout_count = lockout_count + 1,
        attempt_count = 0,
        updated_at = SYSUTCDATETIME()
    WHERE user_id = @userId AND (locked_until IS NULL OR locked_until <= SYSUTCDATETIME());
    SELECT locked_until FROM UnlockAttempts WHERE user_id = @userId;
  `);
  return res.recordsets[res.recordsets.length - 1]?.[0]?.locked_until || null;
}

export async function resetPinAttempts(config, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  await req.query(`
    UPDATE UnlockAttempts
    SET attempt_count = 0, lockout_count = 0, locked_until = NULL, updated_at = SYSUTCDATETIME()
    WHERE user_id = @userId
  `);
}

// ---- Unlock passkeys (see src/lib/passkeys.js, migration 013) -------------------
//
// Devices registered to unlock with a fingerprint, a face or the screen lock,
// and the one-time challenges they sign. Without the tables (the app deployed
// before the migration ran) nothing is registered and nothing can be added.

let passkeyTablesSeen = false;
async function hasPasskeyTables(pool) {
  if (passkeyTablesSeen) return true;
  const res = await pool.request().query(`SELECT OBJECT_ID('UnlockPasskeys', 'U') AS passkeys, OBJECT_ID('UnlockChallenges', 'U') AS challenges`);
  passkeyTablesSeen = !!res.recordset[0]?.passkeys && !!res.recordset[0]?.challenges;
  return passkeyTablesSeen;
}
const PASSKEYS_MISSING = 'Fingerprint and face unlock needs a database update that has not been applied yet (migration 013). Run node scripts/migrate-to-sql.js.';

/** What the Settings tab lists: { available, passkeys: [{ id, name, synced, created_at, last_used_at }] }. Never the keys. */
export async function listPasskeys(config, userId) {
  const pool = await getPool(config);
  if (!(await hasPasskeyTables(pool))) return { available: false, passkeys: [] };
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('SELECT id, name, synced, created_at, last_used_at FROM UnlockPasskeys WHERE user_id = @userId ORDER BY created_at');
  return { available: true, passkeys: res.recordset };
}

/** The credentials to offer and verify against: [{ id, credentialId, publicKey (Buffer), counter, transports: [] }]. */
export async function getPasskeyCredentials(config, userId) {
  const pool = await getPool(config);
  if (!(await hasPasskeyTables(pool))) return [];
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('SELECT id, credential_id, public_key, counter, transports FROM UnlockPasskeys WHERE user_id = @userId ORDER BY created_at');
  return res.recordset.map(r => ({
    id: r.id,
    credentialId: r.credential_id,
    publicKey: r.public_key,
    counter: Number(r.counter) || 0,
    transports: r.transports ? r.transports.split(',') : [],
  }));
}

/** Remembers a challenge for `ttlSeconds`, and clears the user's expired ones. */
export async function savePasskeyChallenge(config, userId, purpose, challenge, ttlSeconds = 300) {
  const pool = await getPool(config);
  if (!(await hasPasskeyTables(pool))) throw httpError(409, PASSKEYS_MISSING);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('purpose', mssql.VarChar(10), purpose);
  req.input('challenge', mssql.VarChar(200), challenge);
  req.input('ttl', mssql.Int, ttlSeconds);
  await req.query(`
    DELETE FROM UnlockChallenges WHERE user_id = @userId AND expires_at <= SYSUTCDATETIME();
    INSERT INTO UnlockChallenges (user_id, purpose, challenge, expires_at)
    VALUES (@userId, @purpose, @challenge, DATEADD(SECOND, @ttl, SYSUTCDATETIME()));
  `);
}

/**
 * True when this exact challenge was issued to this user for this purpose and
 * has not expired. The row is deleted in the same statement, so a challenge
 * (and the answer signed over it) is accepted once, also under parallel requests.
 */
export async function consumePasskeyChallenge(config, userId, purpose, challenge) {
  const pool = await getPool(config);
  if (!(await hasPasskeyTables(pool))) return false;
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('purpose', mssql.VarChar(10), purpose);
  req.input('challenge', mssql.VarChar(200), String(challenge).slice(0, 200));
  // Expiry is compared in SQL so the server's time zone setting cannot shift it
  const res = await req.query(`
    DELETE FROM UnlockChallenges
    OUTPUT CASE WHEN deleted.expires_at > SYSUTCDATETIME() THEN 1 ELSE 0 END AS live
    WHERE user_id = @userId AND purpose = @purpose AND challenge = @challenge COLLATE Latin1_General_BIN2;
  `);
  return res.recordset.length === 1 && res.recordset[0].live === 1;
}

export async function addPasskey(config, userId, { credentialId, publicKey, counter, transports, synced, name }, maxPerUser = 10) {
  const pool = await getPool(config);
  if (!(await hasPasskeyTables(pool))) throw httpError(409, PASSKEYS_MISSING);
  return withTransaction(pool, async (tx) => {
    const count = new mssql.Request(tx);
    count.input('userId', mssql.UniqueIdentifier, userId);
    count.input('credentialId', mssql.VarChar(1400), credentialId);
    const existing = await count.query(`
      SELECT (SELECT COUNT(*) FROM UnlockPasskeys WITH (UPDLOCK, HOLDLOCK) WHERE user_id = @userId) AS mine,
             (SELECT COUNT(*) FROM UnlockPasskeys WHERE credential_id = @credentialId) AS same
    `);
    if (existing.recordset[0].same > 0) throw httpError(409, 'This device is already registered.');
    if (existing.recordset[0].mine >= maxPerUser) throw httpError(409, `At most ${maxPerUser} devices can be registered. Remove one first.`);
    const id = crypto.randomUUID();
    const req = new mssql.Request(tx);
    req.input('id', mssql.UniqueIdentifier, id);
    req.input('userId', mssql.UniqueIdentifier, userId);
    req.input('credentialId', mssql.VarChar(1400), credentialId);
    req.input('publicKey', mssql.VarBinary(mssql.MAX), publicKey);
    req.input('counter', mssql.BigInt, counter || 0);
    req.input('transports', mssql.VarChar(255), transports || null);
    req.input('synced', mssql.Bit, synced ? 1 : 0);
    req.input('name', mssql.NVarChar(100), name);
    await req.query(`
      INSERT INTO UnlockPasskeys (id, user_id, credential_id, public_key, counter, transports, synced, name)
      VALUES (@id, @userId, @credentialId, @publicKey, @counter, @transports, @synced, @name)
    `);
    return { id, name, synced: !!synced };
  });
}

/** After a successful unlock: the counter the device reported, and when. */
export async function touchPasskey(config, id, userId, counter) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('counter', mssql.BigInt, counter || 0);
  await req.query('UPDATE UnlockPasskeys SET counter = @counter, last_used_at = SYSUTCDATETIME() WHERE id = @id AND user_id = @userId');
}

export async function deletePasskey(config, id, userId) {
  const pool = await getPool(config);
  if (!(await hasPasskeyTables(pool))) throw httpError(409, PASSKEYS_MISSING);
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('DELETE FROM UnlockPasskeys WHERE id = @id AND user_id = @userId');
  if (res.rowsAffected[0] === 0) throw httpError(404, 'That device is not registered.');
  return { deleted: true };
}

// ---- Push reminders (migration 014) --------------------------------------------
//
// PushSubscriptions: the devices that asked for notifications.
// PushSent: which reminders were announced already (see utils/reminderDigest.mjs).

let pushTablesSeen = false;
async function hasPushTables(pool) {
  if (pushTablesSeen) return true;
  const res = await pool.request().query(`SELECT OBJECT_ID('PushSubscriptions', 'U') AS subscriptions, OBJECT_ID('PushSent', 'U') AS sent`);
  pushTablesSeen = !!res.recordset[0]?.subscriptions && !!res.recordset[0]?.sent;
  return pushTablesSeen;
}
const PUSH_MISSING = 'Push reminders need a database update that has not been applied yet (migration 014). Run node scripts/migrate-to-sql.js.';
const endpointHash = (endpoint) => crypto.createHash('sha256').update(String(endpoint)).digest();
/** Lets a browser recognise its own row without the endpoint being sent back to it. */
export const pushFingerprint = (endpoint) => endpointHash(endpoint).toString('hex').slice(0, 16);

/** What the Settings tab lists: { available, subscriptions: [{ id, name, created_at, last_sent_at, fingerprint }] }. Never endpoints or keys. */
export async function listPushSubscriptions(config, userId) {
  const pool = await getPool(config);
  if (!(await hasPushTables(pool))) return { available: false, subscriptions: [] };
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('SELECT id, name, created_at, last_sent_at, endpoint_hash FROM PushSubscriptions WHERE user_id = @userId ORDER BY created_at');
  return {
    available: true,
    subscriptions: res.recordset.map(r => ({
      id: r.id, name: r.name, created_at: r.created_at, last_sent_at: r.last_sent_at,
      fingerprint: Buffer.from(r.endpoint_hash).toString('hex').slice(0, 16),
    })),
  };
}

/**
 * Stores a device's subscription. A device that subscribes again (the browser
 * renewed its keys, or another account signed in on it) replaces its row, so
 * one device is never notified twice or for two accounts.
 */
export async function savePushSubscription(config, userId, { endpoint, p256dh, auth, name }, maxPerUser = 10) {
  const pool = await getPool(config);
  if (!(await hasPushTables(pool))) throw httpError(409, PUSH_MISSING);
  const hash = endpointHash(endpoint);
  return withTransaction(pool, async (tx) => {
    const look = new mssql.Request(tx);
    look.input('userId', mssql.UniqueIdentifier, userId);
    look.input('hash', mssql.Binary(32), hash);
    const found = (await look.query(`
      SELECT (SELECT COUNT(*) FROM PushSubscriptions WITH (UPDLOCK, HOLDLOCK) WHERE user_id = @userId) AS mine,
             (SELECT TOP 1 id FROM PushSubscriptions WITH (UPDLOCK, HOLDLOCK) WHERE endpoint_hash = @hash) AS existing
    `)).recordset[0];

    const req = new mssql.Request(tx);
    req.input('userId', mssql.UniqueIdentifier, userId);
    req.input('endpoint', mssql.NVarChar(2000), endpoint);
    req.input('hash', mssql.Binary(32), hash);
    req.input('p256dh', mssql.VarChar(200), p256dh);
    req.input('auth', mssql.VarChar(100), auth);
    req.input('name', mssql.NVarChar(100), name);
    if (found.existing) {
      req.input('id', mssql.UniqueIdentifier, found.existing);
      await req.query('UPDATE PushSubscriptions SET user_id = @userId, endpoint = @endpoint, p256dh = @p256dh, auth = @auth, name = @name WHERE id = @id');
      return { id: found.existing, name, replaced: true };
    }
    if (found.mine >= maxPerUser) throw httpError(409, `At most ${maxPerUser} devices can get reminders. Remove one first.`);
    const id = crypto.randomUUID();
    req.input('id', mssql.UniqueIdentifier, id);
    await req.query(`
      INSERT INTO PushSubscriptions (id, user_id, endpoint, endpoint_hash, p256dh, auth, name)
      VALUES (@id, @userId, @endpoint, @hash, @p256dh, @auth, @name)
    `);
    return { id, name, replaced: false };
  });
}

export async function deletePushSubscription(config, id, userId) {
  const pool = await getPool(config);
  if (!(await hasPushTables(pool))) throw httpError(409, PUSH_MISSING);
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('DELETE FROM PushSubscriptions WHERE id = @id AND user_id = @userId');
  if (res.rowsAffected[0] === 0) throw httpError(404, 'That device is not in the list.');
  return { deleted: true };
}

/** What sending needs, for one user: [{ id, name, endpoint, p256dh, auth }]. Server side only. */
export async function getPushTargets(config, userId) {
  const pool = await getPool(config);
  if (!(await hasPushTables(pool))) return [];
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('SELECT id, name, endpoint, p256dh, auth FROM PushSubscriptions WHERE user_id = @userId ORDER BY created_at');
  return res.recordset;
}

/** Everyone with at least one device to notify: [{ userId, oauthProvider, oauthId }]. null when migration 014 has not run. */
export async function getPushUsers(config) {
  const pool = await getPool(config);
  if (!(await hasPushTables(pool))) return null;
  const res = await pool.request().query(`
    SELECT u.id AS userId, u.oauth_provider AS oauthProvider, u.oauth_id AS oauthId
    FROM Users u WHERE EXISTS (SELECT 1 FROM PushSubscriptions p WHERE p.user_id = u.id)
  `);
  return res.recordset;
}

/** After a send: note the devices a push service accepted a message for, and drop the ones it says are gone. */
export async function recordPushResults(config, userId, { deliveredIds = [], goneIds = [] }) {
  if (deliveredIds.length === 0 && goneIds.length === 0) return;
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('delivered', mssql.NVarChar(mssql.MAX), JSON.stringify(deliveredIds));
  req.input('gone', mssql.NVarChar(mssql.MAX), JSON.stringify(goneIds));
  await req.query(`
    UPDATE PushSubscriptions SET last_sent_at = SYSUTCDATETIME()
    WHERE user_id = @userId AND id IN (SELECT TRY_CAST(value AS UNIQUEIDENTIFIER) FROM OPENJSON(@delivered));
    DELETE FROM PushSubscriptions
    WHERE user_id = @userId AND id IN (SELECT TRY_CAST(value AS UNIQUEIDENTIFIER) FROM OPENJSON(@gone));
  `);
}

/** Of these reminder keys, the ones already announced to this user, as a Set. */
export async function getPushSentKeys(config, userId, keys) {
  if (keys.length === 0) return new Set();
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('keys', mssql.NVarChar(mssql.MAX), JSON.stringify(keys));
  const res = await req.query('SELECT event_key FROM PushSent WHERE user_id = @userId AND event_key IN (SELECT value FROM OPENJSON(@keys))');
  return new Set(res.recordset.map(r => r.event_key));
}

/** Records reminders as announced, and forgets the ones announced more than 400 days ago. */
export async function addPushSentKeys(config, userId, keys) {
  if (keys.length === 0) return;
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('keys', mssql.NVarChar(mssql.MAX), JSON.stringify(keys));
  await req.query(`
    INSERT INTO PushSent (user_id, event_key)
    SELECT DISTINCT @userId, k.value FROM OPENJSON(@keys) k
    WHERE NOT EXISTS (SELECT 1 FROM PushSent s WITH (UPDLOCK, HOLDLOCK) WHERE s.user_id = @userId AND s.event_key = k.value);
    DELETE FROM PushSent WHERE user_id = @userId AND sent_at < DATEADD(DAY, -400, SYSUTCDATETIME());
  `);
}

// ---- Unlock-grant revocation (see src/lib/unlockGrants.js) --------------------

export async function isUnlockGrantRevoked(config, jti) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('jti', mssql.UniqueIdentifier, jti);
  const res = await req.query('SELECT 1 AS revoked FROM RevokedUnlockGrants WHERE jti = @jti AND expires_at > GETUTCDATE()');
  return res.recordset.length > 0;
}

export async function revokeUnlockGrant(config, { jti, userId, expiresAt }) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('jti', mssql.UniqueIdentifier, jti);
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('expiresAt', mssql.DateTime, expiresAt);
  await req.query(`
    IF NOT EXISTS (SELECT 1 FROM RevokedUnlockGrants WHERE jti = @jti)
      INSERT INTO RevokedUnlockGrants (jti, user_id, expires_at) VALUES (@jti, @userId, @expiresAt);
    DELETE FROM RevokedUnlockGrants WHERE expires_at < GETUTCDATE();
  `);
}

export async function saveUserSettings(config, userId, settings) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('settings', mssql.NVarChar(mssql.MAX), JSON.stringify(settings));
  await req.query(`
    MERGE UserSettings AS target
    USING (SELECT @userId AS user_id) AS src ON target.user_id = src.user_id
    WHEN MATCHED THEN UPDATE SET settings = @settings, updated_at = GETDATE()
    WHEN NOT MATCHED THEN INSERT (user_id, settings) VALUES (@userId, @settings);
  `);
  return settings;
}

// ---- Master data -----------------------------------------------------------

export async function getTypes(config) {
  const pool = await getPool(config);
  const result = await pool.request().query('SELECT id, name FROM Types ORDER BY name ASC');
  return result.recordset;
}

/** id + name for every category; used to build the name masker. */
export async function getCategoryNameList(config, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  return (await req.query('SELECT id, name FROM Categories WHERE user_id = @userId')).recordset;
}

function categorySelect(AMT) {
  return `
  SELECT c.id, c.name, c.type_id, t.name AS type, c.icon, c.color, c.is_recurring, c.default_amount,
         c.budget_amount, c.cadence, c.archived, c.card_statement_day, c.card_due_day,
         ISNULL(s.usage_count, 0) AS usage_count, s.last_month, la.amount AS last_amount
  FROM Categories c
  JOIN Types t ON c.type_id = t.id
  OUTER APPLY (SELECT COUNT(*) AS usage_count, MAX(e.month) AS last_month FROM Expenses e WHERE e.category_id = c.id) s
  OUTER APPLY (SELECT TOP 1 ${AMT} AS amount FROM Expenses e WHERE e.category_id = c.id ORDER BY e.month DESC) la`;
}

function shapeCategory(row) {
  return {
    id: row.id,
    name: row.name,
    type_id: row.type_id,
    type: row.type,
    icon: row.icon || null,
    color: row.color || null,
    is_recurring: !!row.is_recurring,
    default_amount: num(row.default_amount),
    budget_amount: num(row.budget_amount),
    cadence: row.cadence || null,
    archived: !!row.archived,
    card_statement_day: row.card_statement_day ?? null,
    card_due_day: row.card_due_day ?? null,
    usage_count: row.usage_count || 0,
    last_month: row.last_month || null,
    last_amount: num(row.last_amount),
  };
}

export async function getCategories(config, userId, typeName, privacy = REAL) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const AMT = amountExpr(req, privacy);

  let where = 'c.user_id = @userId';
  if (typeName) {
    req.input('tname', mssql.VarChar(50), typeName);
    where += ' AND t.name = @tname';
  }

  const result = await req.query(`${categorySelect(AMT)} WHERE ${where} ORDER BY c.archived ASC, c.name ASC`);
  return shapeCategoriesForPrivacy(result.recordset.map(shapeCategory), privacy);
}

async function getCategoryById(executor, id, userId) {
  const r = new mssql.Request(executor);
  r.input('id', mssql.UniqueIdentifier, id);
  r.input('userId', mssql.UniqueIdentifier, userId);
  const res = await r.query(`${categorySelect('e.amount')} WHERE c.id = @id AND c.user_id = @userId`);
  return res.recordset[0] ? shapeCategory(res.recordset[0]) : null;
}

export async function createCategory(config, { name, type }, userId) {
  const pool = await getPool(config);
  const { catId } = await withTransaction(pool, (tx) => resolveRelations(tx, name, type, userId));
  return getCategoryById(pool, catId, userId);
}

/**
 * Partial update. Renames are checked case-insensitively against the user's
 * other categories of the same type and answer 409 on a clash.
 */
export async function updateCategory(config, id, patch, userId) {
  const pool = await getPool(config);
  const withBudgets = patch.budget_amount !== undefined && await hasBudgetsTable(pool);
  return withTransaction(pool, async (tx) => {
    const existing = await getCategoryById(tx, id, userId);
    if (!existing) throw httpError(404, 'Category not found');

    let typeId = existing.type_id;
    if (patch.type && patch.type !== existing.type) {
      const tr = new mssql.Request(tx);
      tr.input('tname', mssql.VarChar(50), patch.type);
      typeId = (await tr.query('SELECT id FROM Types WHERE name = @tname')).recordset[0]?.id;
      if (!typeId) throw httpError(400, 'Unknown type');
    }

    const newName = patch.name ?? existing.name;
    if (patch.name !== undefined || patch.type !== undefined) {
      const dup = new mssql.Request(tx);
      dup.input('id', mssql.UniqueIdentifier, id);
      dup.input('userId', mssql.UniqueIdentifier, userId);
      dup.input('tid', mssql.UniqueIdentifier, typeId);
      dup.input('cname', mssql.NVarChar(100), newName);
      const clash = await dup.query(`
        SELECT TOP 1 id FROM Categories
        WHERE user_id = @userId AND type_id = @tid AND id <> @id
          AND name COLLATE Latin1_General_CI_AI = @cname COLLATE Latin1_General_CI_AI
      `);
      if (clash.recordset.length > 0) {
        throw httpError(409, `A ${patch.type || existing.type} category named "${newName}" already exists. Use merge instead.`);
      }
    }

    const sets = [];
    const req = new mssql.Request(tx);
    req.input('id', mssql.UniqueIdentifier, id);
    req.input('userId', mssql.UniqueIdentifier, userId);
    if (patch.name !== undefined) { req.input('name', mssql.NVarChar(100), patch.name); sets.push('name = @name'); }
    if (patch.type !== undefined) { req.input('typeId', mssql.UniqueIdentifier, typeId); sets.push('type_id = @typeId'); }
    if (patch.icon !== undefined) { req.input('icon', mssql.NVarChar(16), patch.icon); sets.push('icon = @icon'); }
    if (patch.color !== undefined) { req.input('color', mssql.VarChar(16), patch.color); sets.push('color = @color'); }
    if (patch.is_recurring !== undefined) { req.input('isRecurring', mssql.Bit, patch.is_recurring); sets.push('is_recurring = @isRecurring'); }
    if (patch.default_amount !== undefined) { req.input('defaultAmount', mssql.Decimal(18, 2), patch.default_amount); sets.push('default_amount = @defaultAmount'); }
    if (patch.budget_amount !== undefined) { req.input('budgetAmount', mssql.Decimal(18, 2), patch.budget_amount); sets.push('budget_amount = @budgetAmount'); }
    if (patch.cadence !== undefined) { req.input('cadence', mssql.VarChar(10), patch.cadence); sets.push('cadence = @cadence'); }
    if (patch.archived !== undefined) { req.input('archived', mssql.Bit, patch.archived); sets.push('archived = @archived'); }
    if (patch.card_statement_day !== undefined) { req.input('csd', mssql.TinyInt, patch.card_statement_day); sets.push('card_statement_day = @csd'); }
    if (patch.card_due_day !== undefined) { req.input('cdd', mssql.TinyInt, patch.card_due_day); sets.push('card_due_day = @cdd'); }

    if (sets.length > 0) {
      await req.query(`UPDATE Categories SET ${sets.join(', ')} WHERE id = @id AND user_id = @userId`);
    }
    // A changed budget applies from this month on; earlier months keep the one they had
    if (withBudgets && patch.budget_amount !== undefined && budgetOf(patch.budget_amount) !== budgetOf(existing.budget_amount)) {
      await writeBudgetStep(tx, id, currentMonthStr(), budgetOf(patch.budget_amount));
    }
    if (patch.type !== undefined && typeId !== existing.type_id) {
      const sync = new mssql.Request(tx);
      sync.input('id', mssql.UniqueIdentifier, id);
      sync.input('typeId', mssql.UniqueIdentifier, typeId);
      sync.input('userId', mssql.UniqueIdentifier, userId);
      await sync.query('UPDATE Expenses SET type_id = @typeId WHERE category_id = @id AND user_id = @userId');
    }

    return getCategoryById(tx, id, userId);
  });
}

/** Deletes a category that has no expenses; used categories must be archived or merged. */
export async function deleteCategory(config, id, userId) {
  const pool = await getPool(config);
  return withTransaction(pool, async (tx) => {
    const existing = await getCategoryById(tx, id, userId);
    if (!existing) throw httpError(404, 'Category not found');
    if (existing.usage_count > 0) throw httpError(409, 'Category is in use. Archive it or merge it into another category.');
    const req = new mssql.Request(tx);
    req.input('id', mssql.UniqueIdentifier, id);
    req.input('userId', mssql.UniqueIdentifier, userId);
    await req.query('DELETE FROM Categories WHERE id = @id AND user_id = @userId');
    return { success: true, deleted: true };
  });
}

/**
 * Moves every expense of the source categories onto the target category
 * (adopting the target's type) and deletes the sources, all in one transaction.
 */
export async function mergeCategories(config, sourceIds, targetId, userId) {
  const pool = await getPool(config);
  return withTransaction(pool, async (tx) => {
    const target = await getCategoryById(tx, targetId, userId);
    if (!target) throw httpError(404, 'Target category not found');

    let moved = 0;
    let combined = 0;
    const removed = [];
    for (const sourceId of sourceIds) {
      const source = await getCategoryById(tx, sourceId, userId);
      if (!source) throw httpError(404, `Source category ${sourceId} not found`);

      // Months where both categories have a row are combined into the target's
      // row (amounts added, notes joined) so category totals are unchanged and no
      // month ends up with two rows for one category. Other rows simply move.
      const mv = new mssql.Request(tx);
      mv.input('source', mssql.UniqueIdentifier, sourceId);
      mv.input('target', mssql.UniqueIdentifier, targetId);
      mv.input('typeId', mssql.UniqueIdentifier, target.type_id);
      mv.input('userId', mssql.UniqueIdentifier, userId);
      const res = await mv.query(`
        -- Counted up front, so the numbers do not depend on @@ROWCOUNT after the audit trigger fires
        DECLARE @combined INT = (
          SELECT COUNT(*) FROM Expenses s
          WHERE s.category_id = @source AND s.user_id = @userId
            AND EXISTS (SELECT 1 FROM Expenses t WHERE t.category_id = @target AND t.user_id = @userId AND t.month = s.month)
        );

        UPDATE t
        SET t.amount = t.amount + s.total,
            t.notes = LEFT(CASE
              WHEN ISNULL(t.notes, N'') = N'' THEN s.notes
              WHEN ISNULL(s.notes, N'') = N'' THEN t.notes
              ELSE t.notes + N' | ' + s.notes END, 500)
        FROM Expenses t
        JOIN (
          SELECT month, SUM(amount) AS total, MAX(notes) AS notes
          FROM Expenses WHERE category_id = @source AND user_id = @userId
          GROUP BY month
        ) s ON s.month = t.month
        WHERE t.category_id = @target AND t.user_id = @userId;

        DELETE s FROM Expenses s
        WHERE s.category_id = @source AND s.user_id = @userId
          AND EXISTS (SELECT 1 FROM Expenses t WHERE t.category_id = @target AND t.user_id = @userId AND t.month = s.month);

        DECLARE @movedRows INT = (SELECT COUNT(*) FROM Expenses WHERE category_id = @source AND user_id = @userId);
        UPDATE Expenses SET category_id = @target, type_id = @typeId
        WHERE category_id = @source AND user_id = @userId;

        SELECT @combined AS combined, @movedRows AS moved;
      `);
      const counts = res.recordset?.[0] || {};
      moved += (counts.moved || 0) + (counts.combined || 0);
      combined += counts.combined || 0;

      // Goals and loans pointing at the source follow it to the target
      const relink = new mssql.Request(tx);
      relink.input('source', mssql.UniqueIdentifier, sourceId);
      relink.input('target', mssql.UniqueIdentifier, targetId);
      relink.input('userId', mssql.UniqueIdentifier, userId);
      await relink.query(`
        UPDATE SavingsGoals SET category_id = @target WHERE category_id = @source AND user_id = @userId;
        UPDATE Loans SET category_id = @target WHERE category_id = @source AND user_id = @userId;
        -- Import rules too (migration 009); left alone they would be deleted with the source
        UPDATE ImportRules SET category_id = @target WHERE category_id = @source AND user_id = @userId;
      `);

      const remove = new mssql.Request(tx);
      remove.input('source', mssql.UniqueIdentifier, sourceId);
      remove.input('userId', mssql.UniqueIdentifier, userId);
      await remove.query('DELETE FROM Categories WHERE id = @source AND user_id = @userId');
      removed.push(source.name);
    }

    return { success: true, moved, combined, removed, target: await getCategoryById(tx, targetId, userId) };
  });
}

// ---- Statement import rules (migration 009) -----------------------------------

const MAX_IMPORT_RULES = 500;

const IMPORT_RULE_SELECT = `
  SELECT r.id, r.pattern, r.category_id, c.name AS category, t.name AS type
  FROM ImportRules r
  JOIN Categories c ON c.id = r.category_id
  JOIN Types t ON t.id = c.type_id`;

/** Every rule of the user: [{ id, pattern, category_id, category, type }], by pattern. */
export async function getImportRules(config, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query(`${IMPORT_RULE_SELECT} WHERE r.user_id = @userId ORDER BY r.pattern`);
  return res.recordset;
}

/**
 * Creates the rule, or points an existing rule with the same pattern at the
 * new category. `pattern` arrives normalised from validateImportRule.
 */
export async function saveImportRule(config, { pattern, category_id }, userId) {
  const pool = await getPool(config);
  return withTransaction(pool, async (tx) => {
    const category = await getCategoryById(tx, category_id, userId);
    if (!category) throw httpError(404, 'Category not found');

    const req = new mssql.Request(tx);
    req.input('userId', mssql.UniqueIdentifier, userId);
    req.input('categoryId', mssql.UniqueIdentifier, category_id);
    req.input('pattern', mssql.NVarChar(100), pattern);
    req.input('max', mssql.Int, MAX_IMPORT_RULES);
    const res = await req.query(`
      DECLARE @id UNIQUEIDENTIFIER = (
        SELECT id FROM ImportRules WITH (UPDLOCK, HOLDLOCK) WHERE user_id = @userId AND pattern = @pattern
      );
      IF @id IS NOT NULL
      BEGIN
        UPDATE ImportRules SET category_id = @categoryId WHERE id = @id;
      END
      ELSE IF (SELECT COUNT(*) FROM ImportRules WHERE user_id = @userId) < @max
      BEGIN
        SET @id = NEWID();
        INSERT INTO ImportRules (id, user_id, category_id, pattern) VALUES (@id, @userId, @categoryId, @pattern);
      END
      SELECT @id AS id;
    `);
    const id = res.recordset[0]?.id;
    if (!id) throw httpError(409, `You already have ${MAX_IMPORT_RULES} rules. Delete some before adding more.`);

    const read = new mssql.Request(tx);
    read.input('id', mssql.UniqueIdentifier, id);
    return (await read.query(`${IMPORT_RULE_SELECT} WHERE r.id = @id`)).recordset[0];
  });
}

export async function deleteImportRule(config, id, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('DELETE FROM ImportRules WHERE id = @id AND user_id = @userId');
  if (!res.rowsAffected[0]) throw httpError(404, 'Rule not found');
  return { success: true, deleted: true };
}

// ---- Restore (POST /api/backup/restore; the work is in ./restoreBackup.mjs) -----

/** What the account holds now: { counts, occupied }, counts shaped like countBackup(). */
export async function getAccountCounts(config, userId) {
  const pool = await getPool(config);
  const { counts } = await accountCounts(() => pool.request(), userId);
  return { counts, occupied: hasData(counts) };
}

/**
 * Makes the account hold what the backup holds, in one transaction, and
 * resolves to the counts found afterwards. With `rehearse` everything is done
 * and checked, then rolled back, so a restore can be tried without changing
 * anything. Rejects with a coded error (see restoreBackup) when it cannot go
 * ahead; nothing is changed then either.
 *
 * The app's database login may not create tables, so a file with archived
 * entries is refused when the database has no Expenses_Archive table.
 */
export async function restoreUserBackup(config, userId, doc, { replace = false, rehearse = false, cleanSettings = null } = {}) {
  const pool = await getPool(config);
  const transaction = new mssql.Transaction(pool);
  await transaction.begin();
  try {
    const counts = await restoreBackup(() => new mssql.Request(transaction), doc, userId, { replace, createArchiveTable: false, cleanSettings });
    if (rehearse) await transaction.rollback();
    else await transaction.commit();
    return counts;
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* already rolled back */ }
    throw err;
  }
}

// ---- Backup (GET /api/backup; shaped by utils/backupFormat.mjs) ----------------

/**
 * Every row the user owns, with real amounts, as plain recordsets:
 * { username, categories, expenses, goals, loans, prepayments, rateChanges,
 *   importRules, archivedExpenses, settings }.
 * ImportRules (migration 009), LoanRateChanges (migration 010) and
 * Expenses_Archive (created by scripts/archive-old-expenses.js) are read only
 * when they exist, so a backup does not depend on any of them.
 */
export async function getBackupData(config, userId) {
  const pool = await getPool(config);
  const byUser = (sql) => {
    const r = pool.request();
    r.input('userId', mssql.UniqueIdentifier, userId);
    return r.query(sql).then(res => res.recordset);
  };

  const [tables] = await byUser(`
    SELECT OBJECT_ID('ImportRules', 'U') AS importRules, OBJECT_ID('Expenses_Archive', 'U') AS archive,
           OBJECT_ID('LoanRateChanges', 'U') AS rateChanges, OBJECT_ID('CategoryBudgets', 'U') AS budgets,
           CASE WHEN OBJECT_ID('NetWorthAccounts', 'U') IS NOT NULL AND OBJECT_ID('NetWorthBalances', 'U') IS NOT NULL THEN 1 END AS netWorth,
           (SELECT username FROM Users WHERE id = @userId) AS username
  `);

  const [categories, expenses, goals, loans, prepayments, rateChanges, importRules, archivedExpenses, settings, budgetSteps, netWorthAccounts, netWorthBalances] = await Promise.all([
    byUser(`
      SELECT c.id, c.name, t.name AS type, c.icon, c.color, c.is_recurring, c.archived,
             c.default_amount, c.budget_amount, c.cadence, c.card_statement_day, c.card_due_day
      FROM Categories c JOIN Types t ON t.id = c.type_id
      WHERE c.user_id = @userId ORDER BY c.name, t.name`),
    byUser(`
      SELECT e.id, e.month, e.category_id, t.name AS type, e.amount, e.notes, e.sheet, e.paid_at
      FROM Expenses e JOIN Types t ON t.id = e.type_id
      WHERE e.user_id = @userId ORDER BY e.month, e.id`),
    byUser(`
      SELECT id, name, category_id, target_amount, target_month, expected_annual_rate, starting_amount, created_at
      FROM SavingsGoals WHERE user_id = @userId ORDER BY created_at, id`),
    byUser(`
      SELECT id, name, category_id, principal, annual_rate, tenure_months, start_month, emi_amount, created_at
      FROM Loans WHERE user_id = @userId ORDER BY created_at, id`),
    byUser(`
      SELECT p.id, p.loan_id, p.month, p.amount, p.mode, p.created_at
      FROM LoanPrepayments p JOIN Loans l ON l.id = p.loan_id
      WHERE l.user_id = @userId ORDER BY p.month, p.id`),
    tables.rateChanges
      ? byUser(`
          SELECT c.id, c.loan_id, c.month, c.annual_rate, c.mode, c.created_at
          FROM LoanRateChanges c JOIN Loans l ON l.id = c.loan_id
          WHERE l.user_id = @userId ORDER BY c.month, c.id`)
      : [],
    tables.importRules
      ? byUser('SELECT id, pattern, category_id, created_at FROM ImportRules WHERE user_id = @userId ORDER BY pattern')
      : [],
    tables.archive
      ? byUser(`
          SELECT a.id, a.month, a.category_id, t.name AS type, a.amount, a.notes, a.sheet, a.paid_at, a.archived_at
          FROM Expenses_Archive a JOIN Types t ON t.id = a.type_id
          WHERE a.user_id = @userId ORDER BY a.month, a.id`)
      : [],
    getUserSettings(config, userId),
    // undefined (not an empty list) without the table: the backup then says nothing about budget history
    tables.budgets
      ? byUser(`
          SELECT b.id, b.category_id, b.month, b.amount, b.created_at
          FROM CategoryBudgets b JOIN Categories c ON c.id = b.category_id
          WHERE c.user_id = @userId ORDER BY b.month, b.id`)
      : undefined,
    tables.netWorth
      ? byUser('SELECT id, name, kind, group_key, created_at FROM NetWorthAccounts WHERE user_id = @userId ORDER BY created_at, id')
      : [],
    tables.netWorth
      ? byUser(`
          SELECT b.id, b.account_id, b.month, b.amount, b.created_at
          FROM NetWorthBalances b JOIN NetWorthAccounts a ON a.id = b.account_id
          WHERE a.user_id = @userId ORDER BY b.month, b.id`)
      : [],
  ]);

  return { username: tables.username, categories, budgetSteps, expenses, goals, loans, prepayments, rateChanges, importRules, archivedExpenses, netWorthAccounts, netWorthBalances, settings };
}

// ---- Savings goals ---------------------------------------------------------

function shapeGoal(row) {
  return {
    id: row.id,
    name: row.name,
    category_id: row.category_id || null,
    category: row.category || null,
    target_amount: num(row.target_amount),
    target_month: row.target_month || null,
    expected_annual_rate: num(row.expected_annual_rate),
    starting_amount: num(row.starting_amount) || 0,
    created_at: row.created_at,
  };
}

export async function getGoals(config, userId, privacy = REAL) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('sixAgo', mssql.VarChar(7), shiftMonth(currentMonthStr(), -6));
  req.input('now', mssql.VarChar(7), currentMonthStr());
  const AMT = amountExpr(req, privacy);
  const res = await req.query(`
    SELECT g.*, c.name AS category,
           ISNULL((SELECT SUM(${AMT}) FROM Expenses e WHERE e.category_id = g.category_id AND e.user_id = g.user_id), 0) AS saved_from_ledger,
           ISNULL((SELECT SUM(${AMT}) FROM Expenses e WHERE e.category_id = g.category_id AND e.user_id = g.user_id AND e.month >= @sixAgo AND e.month < @now), 0) AS last6
    FROM SavingsGoals g
    LEFT JOIN Categories c ON c.id = g.category_id
    WHERE g.user_id = @userId
    ORDER BY g.created_at ASC
  `);

  return res.recordset.map(row => {
    const g = shapeGoal(row);
    let target = g.target_amount;
    let starting = g.starting_amount;
    if (privacy.mode === 'demo') {
      target = demoAmount(target, privacy.demoKey, `goal:${g.id}`);
      starting = demoAmount(starting, privacy.demoKey, `goal-start:${g.id}`);
    }
    const saved = starting + (num(row.saved_from_ledger) || 0);
    const monthlyAvg = (num(row.last6) || 0) / 6;
    const projection = projectedCompletion({ saved, target, monthlyContribution: monthlyAvg, annualRate: g.expected_annual_rate || 0 });
    const needed = monthlyNeeded({ saved, target, annualRate: g.expected_annual_rate || 0, targetMonth: g.target_month });
    const pct = target > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0;
    const out = {
      ...g,
      target_amount: target,
      starting_amount: starting,
      saved,
      monthlyAvg,
      progressPct: pct,
      projectedMonth: projection.month,
      monthsToGo: projection.months,
      monthlyNeeded: needed,
      onTrack: g.target_month ? (projection.month !== null && projection.month <= g.target_month) : null,
    };
    if (privacy.mode === 'hidden') {
      return { ...out, target_amount: null, starting_amount: null, saved: null, monthlyAvg: null, monthlyNeeded: null };
    }
    return out;
  });
}

export async function createGoal(config, input, userId) {
  const pool = await getPool(config);
  const id = crypto.randomUUID();
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('name', mssql.NVarChar(100), input.name);
  req.input('cid', mssql.UniqueIdentifier, input.category_id || null);
  req.input('target', mssql.Decimal(18, 2), input.target_amount);
  req.input('tmonth', mssql.VarChar(7), input.target_month || null);
  req.input('rate', mssql.Decimal(5, 2), input.expected_annual_rate ?? null);
  req.input('start', mssql.Decimal(18, 2), input.starting_amount ?? 0);
  await req.query(`
    INSERT INTO SavingsGoals (id, user_id, name, category_id, target_amount, target_month, expected_annual_rate, starting_amount)
    VALUES (@id, @userId, @name, @cid, @target, @tmonth, @rate, @start)
  `);
  return { id };
}

export async function updateGoal(config, id, patch, userId) {
  const pool = await getPool(config);
  const sets = [];
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  if (patch.name !== undefined) { req.input('name', mssql.NVarChar(100), patch.name); sets.push('name = @name'); }
  if (patch.category_id !== undefined) { req.input('cid', mssql.UniqueIdentifier, patch.category_id); sets.push('category_id = @cid'); }
  if (patch.target_amount !== undefined) { req.input('target', mssql.Decimal(18, 2), patch.target_amount); sets.push('target_amount = @target'); }
  if (patch.target_month !== undefined) { req.input('tmonth', mssql.VarChar(7), patch.target_month); sets.push('target_month = @tmonth'); }
  if (patch.expected_annual_rate !== undefined) { req.input('rate', mssql.Decimal(5, 2), patch.expected_annual_rate); sets.push('expected_annual_rate = @rate'); }
  if (patch.starting_amount !== undefined) { req.input('start', mssql.Decimal(18, 2), patch.starting_amount); sets.push('starting_amount = @start'); }
  if (sets.length === 0) return { updated: false };
  const res = await req.query(`UPDATE SavingsGoals SET ${sets.join(', ')} WHERE id = @id AND user_id = @userId`);
  if ((res.rowsAffected[0] || 0) === 0) throw httpError(404, 'Goal not found');
  return { updated: true };
}

export async function deleteGoal(config, id, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('DELETE FROM SavingsGoals WHERE id = @id AND user_id = @userId');
  if ((res.rowsAffected[0] || 0) === 0) throw httpError(404, 'Goal not found');
  return { deleted: true };
}

// ---- Budget history ----------------------------------------------------------

// Budget steps live in CategoryBudgets (migration 011): "from this month on the
// budget is X". Categories.budget_amount stays the budget in force now and is
// kept equal to the amount of the latest step. Until the migration has run,
// budgets work as before and the history is reported as not available.
let budgetsTableSeen = false;
async function hasBudgetsTable(pool) {
  if (budgetsTableSeen) return true;
  const res = await pool.request().query(`SELECT OBJECT_ID('CategoryBudgets', 'U') AS id`);
  budgetsTableSeen = !!res.recordset[0]?.id;
  return budgetsTableSeen;
}

/** A budget as stored in a step: a positive number, or null for none. */
const budgetOf = (v) => {
  const n = num(v);
  return n > 0 ? n : null;
};

/** Inserts or replaces the step of one category and month. Returns its id. */
async function writeBudgetStep(tx, categoryId, month, amount) {
  const req = new mssql.Request(tx);
  req.input('categoryId', mssql.UniqueIdentifier, categoryId);
  req.input('month', mssql.VarChar(7), month);
  req.input('amount', mssql.Decimal(18, 2), amount);
  const res = await req.query(`
    -- UPDLOCK + HOLDLOCK: two saves for the same category and month serialise here
    DECLARE @id UNIQUEIDENTIFIER = (
      SELECT id FROM CategoryBudgets WITH (UPDLOCK, HOLDLOCK) WHERE category_id = @categoryId AND month = @month
    );
    IF @id IS NOT NULL
    BEGIN
      UPDATE CategoryBudgets SET amount = @amount WHERE id = @id;
    END
    ELSE
    BEGIN
      SET @id = NEWID();
      INSERT INTO CategoryBudgets (id, category_id, month, amount) VALUES (@id, @categoryId, @month, @amount);
    END
    SELECT @id AS id;
  `);
  return res.recordset[0].id;
}

/** Sets Categories.budget_amount to the amount of the category's latest step (NULL when it has none). */
async function syncCurrentBudget(tx, categoryId) {
  const req = new mssql.Request(tx);
  req.input('categoryId', mssql.UniqueIdentifier, categoryId);
  const res = await req.query(`
    UPDATE Categories
    SET budget_amount = (SELECT TOP 1 b.amount FROM CategoryBudgets b WHERE b.category_id = @categoryId ORDER BY b.month DESC)
    WHERE id = @categoryId;
    SELECT budget_amount FROM Categories WHERE id = @categoryId;
  `);
  return num(res.recordset[0]?.budget_amount);
}

/**
 * Every category that has budget steps, with the steps and what was spent in
 * each of the last `monthCount` months:
 *   { available, currentMonth, months, categories: [{ id, name, icon, type, archived, steps, spent }] }
 * Real amounts; the route serves it to an unlocked tab only.
 */
export async function getBudgetHistory(config, userId, monthCount = 12) {
  const pool = await getPool(config);
  const now = currentMonthStr();
  const months = monthsEndingAt(now, monthCount);
  if (!(await hasBudgetsTable(pool))) return { available: false, currentMonth: now, months, categories: [] };

  const byUser = () => {
    const r = pool.request();
    r.input('userId', mssql.UniqueIdentifier, userId);
    r.input('fromMonth', mssql.VarChar(7), months[0]);
    r.input('toMonth', mssql.VarChar(7), now);
    return r;
  };
  const [steps, spending] = await Promise.all([
    byUser().query(`
      SELECT b.id, b.category_id, b.month, b.amount, c.name, c.icon, c.archived, t.name AS type
      FROM CategoryBudgets b
      JOIN Categories c ON c.id = b.category_id
      JOIN Types t ON t.id = c.type_id
      WHERE c.user_id = @userId
      ORDER BY c.name, b.month`),
    byUser().query(`
      SELECT e.category_id, e.month, SUM(e.amount) AS spent
      FROM Expenses e
      WHERE e.user_id = @userId AND e.month >= @fromMonth AND e.month <= @toMonth
        AND EXISTS (SELECT 1 FROM CategoryBudgets b WHERE b.category_id = e.category_id)
      GROUP BY e.category_id, e.month`),
  ]);

  const byId = new Map();
  for (const r of steps.recordset) {
    if (!byId.has(r.category_id)) {
      byId.set(r.category_id, { id: r.category_id, name: r.name, icon: r.icon || null, type: r.type, archived: !!r.archived, steps: [], spent: {} });
    }
    byId.get(r.category_id).steps.push({ id: r.id, month: r.month, amount: num(r.amount) });
  }
  for (const r of spending.recordset) {
    const category = byId.get(r.category_id);
    if (category) category.spent[r.month] = num(r.spent) || 0;
  }
  return { available: true, currentMonth: now, months, categories: [...byId.values()] };
}

/**
 * Records that the category's budget is `amount` from `month` on (null = no
 * budget); a step already recorded for that month is replaced. The month cannot
 * be in the future, so the latest step is always the budget in force now.
 */
export async function saveBudgetStep(config, { category_id: categoryId, month, amount }, userId) {
  const pool = await getPool(config);
  if (!(await hasBudgetsTable(pool))) {
    throw httpError(409, 'Budget history needs a database update that has not been applied yet (migration 011). Run node scripts/migrate-to-sql.js.');
  }
  if (month > currentMonthStr()) throw httpError(400, 'A budget cannot be set for a month that has not started.');
  return withTransaction(pool, async (tx) => {
    const own = new mssql.Request(tx);
    own.input('id', mssql.UniqueIdentifier, categoryId);
    own.input('userId', mssql.UniqueIdentifier, userId);
    const found = (await own.query('SELECT id FROM Categories WHERE id = @id AND user_id = @userId')).recordset[0];
    if (!found) throw httpError(404, 'Category not found');

    const id = await writeBudgetStep(tx, categoryId, month, budgetOf(amount));
    return { id, budget_amount: await syncCurrentBudget(tx, categoryId) };
  });
}

/** Removes one step; the months it covered go back to the step before it. */
export async function deleteBudgetStep(config, stepId, userId) {
  const pool = await getPool(config);
  if (!(await hasBudgetsTable(pool))) throw httpError(404, 'Budget change not found');
  return withTransaction(pool, async (tx) => {
    const req = new mssql.Request(tx);
    req.input('id', mssql.UniqueIdentifier, stepId);
    req.input('userId', mssql.UniqueIdentifier, userId);
    const res = await req.query(`
      DECLARE @categoryId UNIQUEIDENTIFIER = (
        SELECT b.category_id FROM CategoryBudgets b JOIN Categories c ON c.id = b.category_id
        WHERE b.id = @id AND c.user_id = @userId
      );
      DELETE FROM CategoryBudgets WHERE id = @id AND category_id = @categoryId;
      SELECT @categoryId AS category_id;
    `);
    const categoryId = res.recordset[0]?.category_id;
    if (!categoryId) throw httpError(404, 'Budget change not found');
    return { deleted: true, category_id: categoryId, budget_amount: await syncCurrentBudget(tx, categoryId) };
  });
}

// ---- Loans ------------------------------------------------------------------

// Rate changes live in LoanRateChanges (migration 010). Until that migration
// has run, loans are read without them and adding one is refused, so a deploy
// that arrives before the migration does not break the Loans tab.
let rateChangesTableSeen = false;
async function hasRateChangesTable(pool) {
  if (rateChangesTableSeen) return true;
  const res = await pool.request().query(`SELECT OBJECT_ID('LoanRateChanges', 'U') AS id`);
  rateChangesTableSeen = !!res.recordset[0]?.id;
  return rateChangesTableSeen;
}

function shapeLoan(row, prepayments, rateChanges = []) {
  return {
    id: row.id,
    name: row.name,
    category_id: row.category_id || null,
    category: row.category || null,
    principal: num(row.principal),
    annualRate: num(row.annual_rate),
    tenureMonths: row.tenure_months,
    startMonth: row.start_month,
    emiAmount: num(row.emi_amount),
    created_at: row.created_at,
    prepayments: prepayments.map(p => ({ id: p.id, month: p.month, amount: num(p.amount), mode: p.mode })),
    rateChanges: rateChanges.map(c => ({ id: c.id, month: c.month, annualRate: num(c.annual_rate), mode: c.mode })),
  };
}

export async function getLoans(config, userId, privacy = REAL) {
  const pool = await getPool(config);
  const loansReq = pool.request();
  loansReq.input('userId', mssql.UniqueIdentifier, userId);
  const preReq = pool.request();
  preReq.input('userId', mssql.UniqueIdentifier, userId);
  const rateReq = pool.request();
  rateReq.input('userId', mssql.UniqueIdentifier, userId);
  const withRates = await hasRateChangesTable(pool);
  const [loansRes, preRes, rateRes] = await Promise.all([
    loansReq.query(`
      SELECT l.*, c.name AS category FROM Loans l
      LEFT JOIN Categories c ON c.id = l.category_id
      WHERE l.user_id = @userId ORDER BY l.created_at ASC
    `),
    preReq.query(`
      SELECT p.* FROM LoanPrepayments p JOIN Loans l ON l.id = p.loan_id WHERE l.user_id = @userId ORDER BY p.month ASC
    `),
    withRates
      ? rateReq.query(`
          SELECT c.id, c.loan_id, c.month, c.annual_rate, c.mode
          FROM LoanRateChanges c JOIN Loans l ON l.id = c.loan_id WHERE l.user_id = @userId ORDER BY c.month ASC
        `)
      : { recordset: [] },
  ]);

  const preByLoan = {};
  for (const p of preRes.recordset) {
    const k = String(p.loan_id).toLowerCase();
    (preByLoan[k] = preByLoan[k] || []).push(p);
  }
  const ratesByLoan = {};
  for (const c of rateRes.recordset) {
    const k = String(c.loan_id).toLowerCase();
    (ratesByLoan[k] = ratesByLoan[k] || []).push(c);
  }

  return loansRes.recordset.map(row => {
    const key = String(row.id).toLowerCase();
    let loan = shapeLoan(row, preByLoan[key] || [], ratesByLoan[key] || []);
    if (privacy.mode === 'demo') {
      const f = demoFactor(privacy.demoKey, `loan:${loan.id}`);
      const scale = (v) => (v === null || v === undefined ? v : Math.round(v * f / 100) * 100);
      loan = { ...loan, principal: scale(loan.principal), emiAmount: scale(loan.emiAmount), prepayments: loan.prepayments.map(p => ({ ...p, amount: scale(p.amount) })) };
    }
    const snap = loanSnapshot(loan);
    const out = { ...loan, ...snap };
    if (privacy.mode === 'hidden') {
      return {
        ...out, principal: null, emiAmount: null, emi: null, totalInterest: null, outstanding: null,
        interestPaid: null, principalPaid: null, schedule: [], prepayments: out.prepayments.map(p => ({ ...p, amount: null })),
      };
    }
    return out;
  });
}

export async function createLoan(config, input, userId) {
  const pool = await getPool(config);
  const id = crypto.randomUUID();
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('name', mssql.NVarChar(100), input.name);
  req.input('cid', mssql.UniqueIdentifier, input.category_id || null);
  req.input('principal', mssql.Decimal(18, 2), input.principal);
  req.input('rate', mssql.Decimal(6, 3), input.annual_rate);
  req.input('tenure', mssql.Int, input.tenure_months);
  req.input('start', mssql.VarChar(7), input.start_month);
  req.input('emi', mssql.Decimal(18, 2), input.emi_amount ?? null);
  await req.query(`
    INSERT INTO Loans (id, user_id, name, category_id, principal, annual_rate, tenure_months, start_month, emi_amount)
    VALUES (@id, @userId, @name, @cid, @principal, @rate, @tenure, @start, @emi)
  `);
  return { id };
}

export async function updateLoan(config, id, patch, userId) {
  const pool = await getPool(config);
  const sets = [];
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  if (patch.name !== undefined) { req.input('name', mssql.NVarChar(100), patch.name); sets.push('name = @name'); }
  if (patch.category_id !== undefined) { req.input('cid', mssql.UniqueIdentifier, patch.category_id); sets.push('category_id = @cid'); }
  if (patch.principal !== undefined) { req.input('principal', mssql.Decimal(18, 2), patch.principal); sets.push('principal = @principal'); }
  if (patch.annual_rate !== undefined) { req.input('rate', mssql.Decimal(6, 3), patch.annual_rate); sets.push('annual_rate = @rate'); }
  if (patch.tenure_months !== undefined) { req.input('tenure', mssql.Int, patch.tenure_months); sets.push('tenure_months = @tenure'); }
  if (patch.start_month !== undefined) { req.input('start', mssql.VarChar(7), patch.start_month); sets.push('start_month = @start'); }
  if (patch.emi_amount !== undefined) { req.input('emi', mssql.Decimal(18, 2), patch.emi_amount); sets.push('emi_amount = @emi'); }
  if (sets.length === 0) return { updated: false };
  const res = await req.query(`UPDATE Loans SET ${sets.join(', ')} WHERE id = @id AND user_id = @userId`);
  if ((res.rowsAffected[0] || 0) === 0) throw httpError(404, 'Loan not found');
  return { updated: true };
}

export async function deleteLoan(config, id, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('DELETE FROM Loans WHERE id = @id AND user_id = @userId');
  if ((res.rowsAffected[0] || 0) === 0) throw httpError(404, 'Loan not found');
  return { deleted: true };
}

export async function addPrepayment(config, loanId, input, userId) {
  const pool = await getPool(config);
  const own = pool.request();
  own.input('id', mssql.UniqueIdentifier, loanId);
  own.input('userId', mssql.UniqueIdentifier, userId);
  const exists = (await own.query('SELECT 1 AS ok FROM Loans WHERE id = @id AND user_id = @userId')).recordset.length > 0;
  if (!exists) throw httpError(404, 'Loan not found');
  const id = crypto.randomUUID();
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('loanId', mssql.UniqueIdentifier, loanId);
  req.input('month', mssql.VarChar(7), input.month);
  req.input('amount', mssql.Decimal(18, 2), input.amount);
  req.input('mode', mssql.VarChar(10), input.mode);
  await req.query('INSERT INTO LoanPrepayments (id, loan_id, month, amount, mode) VALUES (@id, @loanId, @month, @amount, @mode)');
  return { id };
}

export async function deletePrepayment(config, loanId, prepaymentId, userId) {
  const pool = await getPool(config);
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, prepaymentId);
  req.input('loanId', mssql.UniqueIdentifier, loanId);
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query(`
    DELETE p FROM LoanPrepayments p JOIN Loans l ON l.id = p.loan_id
    WHERE p.id = @id AND p.loan_id = @loanId AND l.user_id = @userId
  `);
  if ((res.rowsAffected[0] || 0) === 0) throw httpError(404, 'Prepayment not found');
  return { deleted: true };
}

/**
 * Records that the loan's rate is `annual_rate` from `month` on; a change
 * already recorded for that month is replaced. Refused with 400 when the month
 * is before the loan's first EMI, where it would have no effect.
 */
export async function saveRateChange(config, loanId, input, userId) {
  const pool = await getPool(config);
  if (!(await hasRateChangesTable(pool))) {
    throw httpError(409, 'Rate changes need a database update that has not been applied yet (migration 010). Run node scripts/migrate-to-sql.js.');
  }
  return withTransaction(pool, async (tx) => {
    const own = new mssql.Request(tx);
    own.input('id', mssql.UniqueIdentifier, loanId);
    own.input('userId', mssql.UniqueIdentifier, userId);
    const loan = (await own.query('SELECT start_month FROM Loans WHERE id = @id AND user_id = @userId')).recordset[0];
    if (!loan) throw httpError(404, 'Loan not found');
    if (input.month < loan.start_month) throw httpError(400, `The loan's first EMI is in ${loan.start_month}; a rate change cannot be earlier than that.`);

    const req = new mssql.Request(tx);
    req.input('loanId', mssql.UniqueIdentifier, loanId);
    req.input('month', mssql.VarChar(7), input.month);
    req.input('rate', mssql.Decimal(6, 3), input.annual_rate);
    req.input('mode', mssql.VarChar(10), input.mode);
    const res = await req.query(`
      -- UPDLOCK + HOLDLOCK: two saves for the same loan and month serialise here
      DECLARE @id UNIQUEIDENTIFIER = (
        SELECT id FROM LoanRateChanges WITH (UPDLOCK, HOLDLOCK) WHERE loan_id = @loanId AND month = @month
      );
      IF @id IS NOT NULL
      BEGIN
        UPDATE LoanRateChanges SET annual_rate = @rate, mode = @mode WHERE id = @id;
      END
      ELSE
      BEGIN
        SET @id = NEWID();
        INSERT INTO LoanRateChanges (id, loan_id, month, annual_rate, mode) VALUES (@id, @loanId, @month, @rate, @mode);
      END
      SELECT @id AS id;
    `);
    return { id: res.recordset[0].id };
  });
}

export async function deleteRateChange(config, loanId, rateChangeId, userId) {
  const pool = await getPool(config);
  if (!(await hasRateChangesTable(pool))) throw httpError(404, 'Rate change not found');
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, rateChangeId);
  req.input('loanId', mssql.UniqueIdentifier, loanId);
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query(`
    DELETE c FROM LoanRateChanges c JOIN Loans l ON l.id = c.loan_id
    WHERE c.id = @id AND c.loan_id = @loanId AND l.user_id = @userId
  `);
  if ((res.rowsAffected[0] || 0) === 0) throw httpError(404, 'Rate change not found');
  return { deleted: true };
}

// ---- Net worth ---------------------------------------------------------------

// Accounts and their monthly balances live in NetWorthAccounts and
// NetWorthBalances (migration 012). Until it has run, the tab is told the
// feature is not available and nothing can be added.
let netWorthTablesSeen = false;
async function hasNetWorthTables(pool) {
  if (netWorthTablesSeen) return true;
  const res = await pool.request().query(`SELECT OBJECT_ID('NetWorthAccounts', 'U') AS accounts, OBJECT_ID('NetWorthBalances', 'U') AS balances`);
  netWorthTablesSeen = !!res.recordset[0]?.accounts && !!res.recordset[0]?.balances;
  return netWorthTablesSeen;
}
const NET_WORTH_MISSING = 'Net worth needs a database update that has not been applied yet (migration 012). Run node scripts/migrate-to-sql.js.';

/**
 * Accounts with every balance recorded up to now, and what each loan from the
 * Loans tab owed in each of the last `monthCount` months:
 *   { available, currentMonth, months, accounts: [{ id, name, kind, group, balances }], loans: [{ id, name, balances }] }
 * hidden: every amount is null. demo: amounts are scaled per account, loans as
 * the Loans tab scales them.
 */
export async function getNetWorth(config, userId, monthCount = 12, privacy = REAL) {
  const pool = await getPool(config);
  const now = currentMonthStr();
  const months = monthsEndingAt(now, monthCount);
  if (!(await hasNetWorthTables(pool))) return { available: false, currentMonth: now, months, accounts: [], loans: [] };

  const byUser = () => {
    const r = pool.request();
    r.input('userId', mssql.UniqueIdentifier, userId);
    r.input('now', mssql.VarChar(7), now);
    return r;
  };
  const [accountsRes, balancesRes, loans] = await Promise.all([
    byUser().query('SELECT id, name, kind, group_key FROM NetWorthAccounts WHERE user_id = @userId ORDER BY name'),
    byUser().query(`
      SELECT b.id, b.account_id, b.month, b.amount
      FROM NetWorthBalances b JOIN NetWorthAccounts a ON a.id = b.account_id
      WHERE a.user_id = @userId AND b.month <= @now
      ORDER BY b.month`),
    getLoans(config, userId, privacy),
  ]);

  const hidden = privacy.mode === 'hidden';
  const byAccount = new Map();
  for (const b of balancesRes.recordset) {
    const key = String(b.account_id).toLowerCase();
    if (!byAccount.has(key)) byAccount.set(key, []);
    let amount = num(b.amount);
    if (hidden) amount = null;
    else if (privacy.mode === 'demo') amount = Math.round(amount * demoFactor(privacy.demoKey, `networth:${key}`) / 100) * 100;
    byAccount.get(key).push({ id: b.id, month: b.month, amount });
  }

  return {
    available: true,
    currentMonth: now,
    months,
    accounts: accountsRes.recordset.map(a => ({
      id: a.id, name: a.name, kind: a.kind, group: a.group_key,
      balances: byAccount.get(String(a.id).toLowerCase()) || [],
    })),
    loans: loans.map(loan => ({
      id: loan.id,
      name: loan.name,
      balances: Object.fromEntries(months.map(m => [m, hidden ? null : loanBalanceAt(loan.schedule, m)])),
    })),
  };
}

async function ownNetWorthAccount(executor, accountId, userId) {
  const req = new mssql.Request(executor);
  req.input('id', mssql.UniqueIdentifier, accountId);
  req.input('userId', mssql.UniqueIdentifier, userId);
  return (await req.query('SELECT id, name, kind, group_key FROM NetWorthAccounts WHERE id = @id AND user_id = @userId')).recordset[0] || null;
}

/** 409 when the user already has an account of that kind with the same name (case and accents ignored). */
async function assertNetWorthNameFree(executor, userId, kind, name, exceptId = null) {
  const req = new mssql.Request(executor);
  req.input('userId', mssql.UniqueIdentifier, userId);
  req.input('kind', mssql.VarChar(10), kind);
  req.input('name', mssql.NVarChar(100), name);
  req.input('exceptId', mssql.UniqueIdentifier, exceptId);
  const clash = await req.query(`
    SELECT TOP 1 id FROM NetWorthAccounts
    WHERE user_id = @userId AND kind = @kind AND (@exceptId IS NULL OR id <> @exceptId)
      AND name COLLATE Latin1_General_CI_AI = @name COLLATE Latin1_General_CI_AI
  `);
  if (clash.recordset.length > 0) throw httpError(409, `You already have ${kind === 'asset' ? 'an asset' : 'a liability'} named "${name}".`);
}

export async function createNetWorthAccount(config, input, userId) {
  const pool = await getPool(config);
  if (!(await hasNetWorthTables(pool))) throw httpError(409, NET_WORTH_MISSING);
  return withTransaction(pool, async (tx) => {
    await assertNetWorthNameFree(tx, userId, input.kind, input.name);
    const id = crypto.randomUUID();
    const req = new mssql.Request(tx);
    req.input('id', mssql.UniqueIdentifier, id);
    req.input('userId', mssql.UniqueIdentifier, userId);
    req.input('name', mssql.NVarChar(100), input.name);
    req.input('kind', mssql.VarChar(10), input.kind);
    req.input('groupKey', mssql.VarChar(20), input.group);
    await req.query('INSERT INTO NetWorthAccounts (id, user_id, name, kind, group_key) VALUES (@id, @userId, @name, @kind, @groupKey)');
    return { id };
  });
}

/** Renames an account or moves it to another group of its kind. The kind does not change. */
export async function updateNetWorthAccount(config, id, patch, userId) {
  const pool = await getPool(config);
  if (!(await hasNetWorthTables(pool))) throw httpError(404, 'Account not found');
  return withTransaction(pool, async (tx) => {
    const account = await ownNetWorthAccount(tx, id, userId);
    if (!account) throw httpError(404, 'Account not found');
    if (patch.group !== undefined && !isValidGroup(account.kind, patch.group)) throw httpError(400, `group is not one of the ${account.kind} groups`);
    if (patch.name !== undefined) await assertNetWorthNameFree(tx, userId, account.kind, patch.name, id);

    const req = new mssql.Request(tx);
    req.input('id', mssql.UniqueIdentifier, id);
    req.input('name', mssql.NVarChar(100), patch.name ?? account.name);
    req.input('groupKey', mssql.VarChar(20), patch.group ?? account.group_key);
    await req.query('UPDATE NetWorthAccounts SET name = @name, group_key = @groupKey WHERE id = @id');
    return { updated: true };
  });
}

/** Deletes an account with all its balances, so it leaves the history too. */
export async function deleteNetWorthAccount(config, id, userId) {
  const pool = await getPool(config);
  if (!(await hasNetWorthTables(pool))) throw httpError(404, 'Account not found');
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, id);
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query('DELETE FROM NetWorthAccounts WHERE id = @id AND user_id = @userId');
  if ((res.rowsAffected[0] || 0) === 0) throw httpError(404, 'Account not found');
  return { deleted: true };
}

/**
 * Records what the account was worth in `month`; a balance already recorded
 * for that month is replaced. Not for a month that has not started.
 */
export async function saveNetWorthBalance(config, accountId, { month, amount }, userId) {
  const pool = await getPool(config);
  if (!(await hasNetWorthTables(pool))) throw httpError(409, NET_WORTH_MISSING);
  if (month > currentMonthStr()) throw httpError(400, 'A balance cannot be recorded for a month that has not started.');
  return withTransaction(pool, async (tx) => {
    if (!(await ownNetWorthAccount(tx, accountId, userId))) throw httpError(404, 'Account not found');
    const req = new mssql.Request(tx);
    req.input('accountId', mssql.UniqueIdentifier, accountId);
    req.input('month', mssql.VarChar(7), month);
    req.input('amount', mssql.Decimal(18, 2), amount);
    const res = await req.query(`
      -- UPDLOCK + HOLDLOCK: two saves for the same account and month serialise here
      DECLARE @id UNIQUEIDENTIFIER = (
        SELECT id FROM NetWorthBalances WITH (UPDLOCK, HOLDLOCK) WHERE account_id = @accountId AND month = @month
      );
      IF @id IS NOT NULL
      BEGIN
        UPDATE NetWorthBalances SET amount = @amount WHERE id = @id;
      END
      ELSE
      BEGIN
        SET @id = NEWID();
        INSERT INTO NetWorthBalances (id, account_id, month, amount) VALUES (@id, @accountId, @month, @amount);
      END
      SELECT @id AS id;
    `);
    return { id: res.recordset[0].id };
  });
}

export async function deleteNetWorthBalance(config, balanceId, userId) {
  const pool = await getPool(config);
  if (!(await hasNetWorthTables(pool))) throw httpError(404, 'Balance not found');
  const req = pool.request();
  req.input('id', mssql.UniqueIdentifier, balanceId);
  req.input('userId', mssql.UniqueIdentifier, userId);
  const res = await req.query(`
    DELETE b FROM NetWorthBalances b JOIN NetWorthAccounts a ON a.id = b.account_id
    WHERE b.id = @id AND a.user_id = @userId
  `);
  if ((res.rowsAffected[0] || 0) === 0) throw httpError(404, 'Balance not found');
  return { deleted: true };
}

// ---- Reminders --------------------------------------------------------------

/** YYYY-MM-DD in local time (toISOString would shift IST dates to the previous day). */
function localDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Upcoming items for the next ~60 days: yearly categories coming due, card due
 * dates, and budgets at or above 80% this month.
 */
export async function getReminders(config, userId, privacy = REAL) {
  const pool = await getPool(config);
  const now = currentMonthStr();

  const rowsReq = pool.request();
  rowsReq.input('userId', mssql.UniqueIdentifier, userId);
  const AMT = amountExpr(rowsReq, privacy);
  const rows = (await rowsReq.query(`
    SELECT e.id AS uuid, c.id AS categoryId, c.name AS category, t.name AS type, e.month, ${AMT} AS amount, e.paid_at AS paidAt
    ${EXPENSE_FROM}
    WHERE e.user_id = @userId AND c.archived = 0
  `)).recordset.map(r => withPaid({ ...r, amount: num(r.amount) }));

  const catReq = pool.request();
  catReq.input('userId', mssql.UniqueIdentifier, userId);
  const cats = (await catReq.query(`
    SELECT id, name, icon, cadence, card_statement_day, card_due_day FROM Categories WHERE user_id = @userId AND archived = 0
  `)).recordset;

  const flagged = new Set(cats.filter(c => c.cadence === 'yearly').map(c => c.id));
  const yearly = detectYearlyItems(rows, flagged, now).filter(y => y.monthsAway <= 2 && y.monthsAway >= -1);

  const today = new Date();
  const lastByCat = {};
  for (const r of rows) {
    const k = String(r.categoryId).toLowerCase();
    if (!lastByCat[k] || lastByCat[k].month < r.month) lastByCat[k] = { month: r.month, amount: r.amount };
  }
  const paidCardsThisMonth = new Set(rows.filter(r => r.month === now && r.paid).map(r => String(r.categoryId).toLowerCase()));
  const cards = cats.filter(c => c.card_due_day).map(c => {
    const due = nextDueDate(c.card_due_day, today);
    const last = lastByCat[String(c.id).toLowerCase()];
    return {
      paidThisMonth: paidCardsThisMonth.has(String(c.id).toLowerCase()),
      categoryId: c.id, category: c.name, icon: c.icon,
      dueDay: c.card_due_day, statementDay: c.card_statement_day || null,
      dueDate: localDate(due), daysUntil: daysUntil(due, today),
      lastAmount: last ? last.amount : null, lastMonth: last ? last.month : null,
    };
  }).sort((a, b) => a.daysUntil - b.daysUntil);

  const budgets = (await getBudgetStatus(pool, userId, now, privacy)).filter(b => b.pct >= 80);

  const iconByName = Object.fromEntries(cats.map(c => [c.name, c.icon]));

  // This month's rows still to pay (Income is "expected", not due), EMI first
  const TYPE_ORDER = { EMI: 0, Expense: 1, Saving: 2 };
  const unpaid = rows
    .filter(r => r.month === now && !r.paid && r.type !== 'Income')
    .map(r => ({ uuid: r.uuid, categoryId: r.categoryId, category: r.category, type: r.type, month: r.month, amount: r.amount, icon: iconByName[r.category] || null }))
    .sort((a, b) => (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9) || a.category.localeCompare(b.category));

  let out = {
    asOf: localDate(today),
    yearly: yearly.map(y => ({ ...y, icon: iconByName[y.category] || null })),
    cards,
    budgets,
    unpaid,
  };
  if (privacy.mode === 'hidden') {
    out = {
      ...out,
      yearly: out.yearly.map(y => ({ ...y, lastAmount: null })),
      cards: out.cards.map(c => ({ ...c, lastAmount: null })),
      unpaid: out.unpaid.map(u => ({ ...u, amount: null })),
      budgets: out.budgets.map(b => ({ ...b, spent: null, budget: null })),
    };
  }
  return out;
}
