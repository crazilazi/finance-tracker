// ── Backup file format ──
//
// One JSON document holding everything a user has entered: categories (with
// budgets, their budget history and card days), expenses, savings goals, loans with their
// prepayments and rate changes, statement import rules, rows moved to
// Expenses_Archive, Net Worth accounts with their balances, and settings. Written by GET /api/backup, read by
// scripts/restore-backup.js and POST /api/backup/restore (lib/db/restoreBackup.mjs).
//
// This file is .mjs and imports nothing so that the API route, the restore
// script and the tests can all load it as it is.
//
// Left out on purpose: the PIN hash (a 4 to 8 digit PIN can be guessed offline
// from its hash, so it never leaves the server), sessions, unlock grants and
// the audit trail.

export const BACKUP_FORMAT = 'finance-tracker-backup';
export const BACKUP_VERSION = 1;

const TYPES = ['Expense', 'Income', 'EMI', 'Saving'];
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_ERRORS = 20;

const num = (v) => (v === null || v === undefined ? null : Number(v));
const iso = (v) => (v === null || v === undefined ? null : new Date(v).toISOString());
const lower = (v) => String(v).trim().toLowerCase();

/** Settings as stored, without the PIN hash. */
export function settingsForBackup(settings) {
  if (!settings || typeof settings !== 'object') return null;
  const { unlockPinHash, ...privacy } = settings.privacy || {};
  void unlockPinHash;
  return { ...settings, privacy };
}

/**
 * The settings the app takes from a backup file: only the privacy choices it
 * knows, each checked the way saving them in Settings checks it. Anything
 * else in the file's settings is left out, and so is a PIN hash (a backup
 * never has one; the account keeps its own). Returns null when the file has
 * no settings.
 */
export function settingsForRestore(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  const from = settings.privacy && typeof settings.privacy === 'object' ? settings.privacy : {};
  const privacy = {};
  if (['hidden', 'demo', 'real'].includes(from.defaultMode)) privacy.defaultMode = from.defaultMode;
  if (typeof from.maskCategoryNames === 'boolean') privacy.maskCategoryNames = from.maskCategoryNames;
  if (Number.isInteger(from.unlockMinutes) && from.unlockMinutes >= 0 && from.unlockMinutes <= 240) privacy.unlockMinutes = from.unlockMinutes;
  if (Number.isSafeInteger(from.demoSeed) && from.demoSeed >= 0) privacy.demoSeed = from.demoSeed;
  return { privacy };
}

/**
 * Builds the backup document from database rows.
 * `parts`: { username, categories, expenses, goals, loans, prepayments,
 * rateChanges, importRules, archivedExpenses, settings }, each a list of plain
 * rows as the provider reads them (prepayments and rate changes carry loan_id
 * and are nested under their loan here).
 *
 * `rateChanges` on a loan was added after the first backups were made. It is
 * optional when reading, so those files still restore; the version stays 1.
 *
 * `netWorthAccounts` (each with its `balances`) is optional when reading too.
 * Pass `parts.netWorthAccounts` and `parts.netWorthBalances` (rows carrying
 * account_id); both are empty when the database has no Net Worth tables.
 *
 * The same goes for `budgetSteps` on a category (budget history). Pass
 * `parts.budgetSteps` as a list of rows carrying category_id; leave it out when
 * the database has no CategoryBudgets table yet, and the categories are written
 * without the field, like a file from before budget history.
 */
export function buildBackup(parts, now = new Date()) {
  const prepaymentsByLoan = new Map();
  for (const p of parts.prepayments || []) {
    const key = lower(p.loan_id);
    if (!prepaymentsByLoan.has(key)) prepaymentsByLoan.set(key, []);
    prepaymentsByLoan.get(key).push({ id: p.id, month: p.month, amount: num(p.amount), mode: p.mode, created_at: iso(p.created_at) });
  }
  const rateChangesByLoan = new Map();
  for (const c of parts.rateChanges || []) {
    const key = lower(c.loan_id);
    if (!rateChangesByLoan.has(key)) rateChangesByLoan.set(key, []);
    rateChangesByLoan.get(key).push({ id: c.id, month: c.month, annual_rate: num(c.annual_rate), mode: c.mode, created_at: iso(c.created_at) });
  }
  const withBudgetSteps = Array.isArray(parts.budgetSteps);
  const stepsByCategory = new Map();
  for (const b of parts.budgetSteps || []) {
    const key = lower(b.category_id);
    if (!stepsByCategory.has(key)) stepsByCategory.set(key, []);
    stepsByCategory.get(key).push({ id: b.id, month: b.month, amount: num(b.amount), created_at: iso(b.created_at) });
  }
  const balancesByAccount = new Map();
  for (const b of parts.netWorthBalances || []) {
    const key = lower(b.account_id);
    if (!balancesByAccount.has(key)) balancesByAccount.set(key, []);
    balancesByAccount.get(key).push({ id: b.id, month: b.month, amount: num(b.amount), created_at: iso(b.created_at) });
  }
  const expenseRow = (e) => ({
    id: e.id, month: e.month, category_id: e.category_id, type: e.type,
    amount: num(e.amount), notes: e.notes ?? null, sheet: e.sheet ?? null, paid_at: iso(e.paid_at),
  });

  const doc = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    username: parts.username || null,
    counts: {},
    categories: (parts.categories || []).map(c => ({
      id: c.id, name: c.name, type: c.type,
      icon: c.icon ?? null, color: c.color ?? null,
      is_recurring: !!c.is_recurring, archived: !!c.archived,
      default_amount: num(c.default_amount), budget_amount: num(c.budget_amount),
      cadence: c.cadence ?? null,
      card_statement_day: c.card_statement_day ?? null, card_due_day: c.card_due_day ?? null,
      ...(withBudgetSteps ? { budgetSteps: stepsByCategory.get(lower(c.id)) || [] } : {}),
    })),
    expenses: (parts.expenses || []).map(expenseRow),
    goals: (parts.goals || []).map(g => ({
      id: g.id, name: g.name, category_id: g.category_id ?? null,
      target_amount: num(g.target_amount), target_month: g.target_month ?? null,
      expected_annual_rate: num(g.expected_annual_rate), starting_amount: num(g.starting_amount) ?? 0,
      created_at: iso(g.created_at),
    })),
    loans: (parts.loans || []).map(l => ({
      id: l.id, name: l.name, category_id: l.category_id ?? null,
      principal: num(l.principal), annual_rate: num(l.annual_rate), tenure_months: l.tenure_months,
      start_month: l.start_month, emi_amount: num(l.emi_amount), created_at: iso(l.created_at),
      prepayments: prepaymentsByLoan.get(lower(l.id)) || [],
      rateChanges: rateChangesByLoan.get(lower(l.id)) || [],
    })),
    importRules: (parts.importRules || []).map(r => ({ id: r.id, pattern: r.pattern, category_id: r.category_id, created_at: iso(r.created_at) })),
    archivedExpenses: (parts.archivedExpenses || []).map(e => ({ ...expenseRow(e), archived_at: iso(e.archived_at) })),
    netWorthAccounts: (parts.netWorthAccounts || []).map(a => ({
      id: a.id, name: a.name, kind: a.kind, group: a.group_key ?? a.group ?? 'other', created_at: iso(a.created_at),
      balances: balancesByAccount.get(lower(a.id)) || [],
    })),
    settings: settingsForBackup(parts.settings),
  };
  doc.counts = countBackup(doc);
  return doc;
}

/** Row counts and the expense total, used to describe a backup and to verify a restore. */
export function countBackup(doc) {
  const list = (key) => (Array.isArray(doc?.[key]) ? doc[key] : []);
  const cents = (rows) => rows.reduce((sum, e) => sum + Math.round((Number(e.amount) || 0) * 100), 0);
  return {
    categories: list('categories').length,
    budgetSteps: list('categories').reduce((n, c) => n + (Array.isArray(c?.budgetSteps) ? c.budgetSteps.length : 0), 0),
    expenses: list('expenses').length,
    expenseTotal: cents(list('expenses')) / 100,
    goals: list('goals').length,
    loans: list('loans').length,
    prepayments: list('loans').reduce((n, l) => n + (Array.isArray(l.prepayments) ? l.prepayments.length : 0), 0),
    rateChanges: list('loans').reduce((n, l) => n + (Array.isArray(l.rateChanges) ? l.rateChanges.length : 0), 0),
    importRules: list('importRules').length,
    archivedExpenses: list('archivedExpenses').length,
    netWorthAccounts: list('netWorthAccounts').length,
    netWorthBalances: list('netWorthAccounts').reduce((n, a) => n + (Array.isArray(a?.balances) ? a.balances.length : 0), 0),
  };
}

/**
 * The budget steps a restore writes, as rows carrying category_id.
 * A category that lists `budgetSteps` gets exactly those. A category from a
 * file made before budget history has no list; if it has a budget it gets one
 * step, dated its first entry in the file (the month the backup was made when
 * it has none), which is what migration 011 does for budgets it finds. Without
 * that step the category would have a budget and no history, and removing a
 * later change would leave it with no budget at all. Such rows have id null.
 */
export function budgetStepsToRestore(doc) {
  const firstMonth = new Map();
  for (const e of Array.isArray(doc?.expenses) ? doc.expenses : []) {
    const key = lower(e.category_id);
    if (!firstMonth.has(key) || e.month < firstMonth.get(key)) firstMonth.set(key, e.month);
  }
  const madeIn = MONTH_RE.test(String(doc?.exportedAt).slice(0, 7)) ? String(doc.exportedAt).slice(0, 7) : new Date().toISOString().slice(0, 7);
  const rows = [];
  for (const c of Array.isArray(doc?.categories) ? doc.categories : []) {
    if (Array.isArray(c.budgetSteps)) {
      for (const b of c.budgetSteps) rows.push({ id: b.id, category_id: c.id, month: b.month, amount: b.amount ?? null, created_at: b.created_at ?? null });
    } else if (Number(c.budget_amount) > 0) {
      rows.push({ id: null, category_id: c.id, month: firstMonth.get(lower(c.id)) || madeIn, amount: Number(c.budget_amount), created_at: null });
    }
  }
  return rows;
}

/** finance-tracker-backup-2026-12-05.json, from the backup's own timestamp. */
export function backupFileName(exportedAt) {
  const day = String(exportedAt || new Date().toISOString()).slice(0, 10);
  return `${BACKUP_FORMAT}-${day}.json`;
}

/**
 * Checks a parsed backup before anything is written: the format, every id and
 * month, that references point at rows in the file, and the uniqueness rules
 * the database enforces (one category per name and type, one expense per month
 * and category, one rule per pattern, one rate change per loan and month,
 * one budget step per category and month, one balance per Net Worth account
 * and month). Returns { errors, counts }; errors is
 * empty when the file can be restored. At most 20 errors are listed.
 */
export function validateBackup(doc) {
  const errors = [];
  const fail = (message) => { if (errors.length < MAX_ERRORS) errors.push(message); };

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { errors: ['The file is not a backup: it does not hold a JSON object.'], counts: null };
  if (doc.format !== BACKUP_FORMAT) return { errors: [`The file is not a backup: format is ${JSON.stringify(doc.format)}, expected "${BACKUP_FORMAT}".`], counts: null };
  if (doc.version !== BACKUP_VERSION) return { errors: [`Backup version ${JSON.stringify(doc.version)} is not supported; this code reads version ${BACKUP_VERSION}.`], counts: null };

  for (const key of ['categories', 'expenses', 'goals', 'loans', 'importRules']) {
    if (!Array.isArray(doc[key])) fail(`"${key}" is missing or is not a list.`);
  }
  if (doc.archivedExpenses !== undefined && !Array.isArray(doc.archivedExpenses)) fail('"archivedExpenses" is not a list.');
  if (doc.netWorthAccounts !== undefined && !Array.isArray(doc.netWorthAccounts)) fail('"netWorthAccounts" is not a list.');
  if (doc.settings !== null && doc.settings !== undefined && (typeof doc.settings !== 'object' || Array.isArray(doc.settings))) fail('"settings" is not an object.');
  if (errors.length) return { errors, counts: null };

  const ids = new Set();
  const takeId = (id, where) => {
    if (typeof id !== 'string' || !GUID_RE.test(id)) { fail(`${where}: id ${JSON.stringify(id)} is not a GUID.`); return false; }
    if (ids.has(lower(id))) { fail(`${where}: id ${id} is used twice.`); return false; }
    ids.add(lower(id));
    return true;
  };
  const amountOk = (v, { allowNull = false } = {}) => (v === null || v === undefined ? allowNull : typeof v === 'number' && Number.isFinite(v) && v >= 0);

  const categoryIds = new Set();
  const categoryKeys = new Set();
  doc.categories.forEach((c, i) => {
    const where = `categories[${i}]`;
    if (takeId(c?.id, where)) categoryIds.add(lower(c.id));
    if (typeof c?.name !== 'string' || !c.name.trim() || c.name.length > 100) fail(`${where}: name is missing or longer than 100 characters.`);
    if (!TYPES.includes(c?.type)) fail(`${where}: type ${JSON.stringify(c?.type)} is not one of ${TYPES.join(', ')}.`);
    const key = `${lower(c?.name ?? '')}|${c?.type}`;
    if (categoryKeys.has(key)) fail(`${where}: a second category named "${c?.name}" of type ${c?.type}.`);
    categoryKeys.add(key);
    for (const field of ['default_amount', 'budget_amount']) {
      if (!amountOk(c?.[field], { allowNull: true })) fail(`${where}: ${field} is not a number.`);
    }
    // Missing in backups made before budget history existed
    if (c?.budgetSteps === undefined) return;
    if (!Array.isArray(c.budgetSteps)) { fail(`${where}: budgetSteps is not a list.`); return; }
    const stepMonths = new Set();
    c.budgetSteps.forEach((b, j) => {
      const at = `${where}.budgetSteps[${j}]`;
      takeId(b?.id, at);
      if (!MONTH_RE.test(String(b?.month))) fail(`${at}: month is not YYYY-MM.`);
      if (stepMonths.has(b?.month)) fail(`${at}: a second budget for ${b?.month}.`);
      stepMonths.add(b?.month);
      if (!amountOk(b?.amount, { allowNull: true })) fail(`${at}: amount is not a number.`);
    });
  });

  const knownCategory = (id) => typeof id === 'string' && categoryIds.has(lower(id));
  const optionalCategory = (id) => id === null || id === undefined || knownCategory(id);

  const expenseKeys = new Set();
  doc.expenses.forEach((e, i) => {
    const where = `expenses[${i}]`;
    takeId(e?.id, where);
    if (!MONTH_RE.test(String(e?.month))) fail(`${where}: month ${JSON.stringify(e?.month)} is not YYYY-MM.`);
    if (!knownCategory(e?.category_id)) fail(`${where}: category_id points at a category that is not in the file.`);
    if (!TYPES.includes(e?.type)) fail(`${where}: type ${JSON.stringify(e?.type)} is not valid.`);
    if (!amountOk(e?.amount)) fail(`${where}: amount is not a number.`);
    const key = `${e?.month}|${lower(e?.category_id ?? '')}`;
    if (expenseKeys.has(key)) fail(`${where}: a second entry for ${e?.month} in the same category.`);
    expenseKeys.add(key);
  });

  doc.goals.forEach((g, i) => {
    const where = `goals[${i}]`;
    takeId(g?.id, where);
    if (typeof g?.name !== 'string' || !g.name.trim()) fail(`${where}: name is missing.`);
    if (!optionalCategory(g?.category_id)) fail(`${where}: category_id points at a category that is not in the file.`);
    if (!amountOk(g?.target_amount)) fail(`${where}: target_amount is not a number.`);
    if (g?.target_month !== null && g?.target_month !== undefined && !MONTH_RE.test(String(g.target_month))) fail(`${where}: target_month is not YYYY-MM.`);
  });

  doc.loans.forEach((l, i) => {
    const where = `loans[${i}]`;
    takeId(l?.id, where);
    if (typeof l?.name !== 'string' || !l.name.trim()) fail(`${where}: name is missing.`);
    if (!optionalCategory(l?.category_id)) fail(`${where}: category_id points at a category that is not in the file.`);
    if (!amountOk(l?.principal)) fail(`${where}: principal is not a number.`);
    if (!amountOk(l?.annual_rate)) fail(`${where}: annual_rate is not a number.`);
    if (!Number.isInteger(l?.tenure_months) || l.tenure_months <= 0) fail(`${where}: tenure_months is not a whole number above zero.`);
    if (!MONTH_RE.test(String(l?.start_month))) fail(`${where}: start_month is not YYYY-MM.`);
    if (!Array.isArray(l?.prepayments)) { fail(`${where}: prepayments is not a list.`); return; }
    l.prepayments.forEach((p, j) => {
      const at = `${where}.prepayments[${j}]`;
      takeId(p?.id, at);
      if (!MONTH_RE.test(String(p?.month))) fail(`${at}: month is not YYYY-MM.`);
      if (!amountOk(p?.amount)) fail(`${at}: amount is not a number.`);
      if (p?.mode !== 'tenure' && p?.mode !== 'emi') fail(`${at}: mode is not "tenure" or "emi".`);
    });
    // Missing in backups made before rate changes existed
    if (l.rateChanges === undefined) return;
    if (!Array.isArray(l.rateChanges)) { fail(`${where}: rateChanges is not a list.`); return; }
    const rateMonths = new Set();
    l.rateChanges.forEach((c, j) => {
      const at = `${where}.rateChanges[${j}]`;
      takeId(c?.id, at);
      if (!MONTH_RE.test(String(c?.month))) fail(`${at}: month is not YYYY-MM.`);
      if (rateMonths.has(c?.month)) fail(`${at}: a second rate change for ${c?.month}.`);
      rateMonths.add(c?.month);
      if (!amountOk(c?.annual_rate)) fail(`${at}: annual_rate is not a number.`);
      if (c?.mode !== 'tenure' && c?.mode !== 'emi') fail(`${at}: mode is not "tenure" or "emi".`);
    });
  });

  // Missing in backups made before the Net Worth tab existed
  const accountKeys = new Set();
  (doc.netWorthAccounts || []).forEach((a, i) => {
    const where = `netWorthAccounts[${i}]`;
    takeId(a?.id, where);
    if (typeof a?.name !== 'string' || !a.name.trim() || a.name.length > 100) fail(`${where}: name is missing or longer than 100 characters.`);
    if (a?.kind !== 'asset' && a?.kind !== 'liability') fail(`${where}: kind is not "asset" or "liability".`);
    if (typeof a?.group !== 'string' || !/^[a-z]{2,20}$/.test(a.group)) fail(`${where}: group is not valid.`);
    const key = `${lower(a?.name ?? '')}|${a?.kind}`;
    if (accountKeys.has(key)) fail(`${where}: a second ${a?.kind} named "${a?.name}".`);
    accountKeys.add(key);
    if (!Array.isArray(a?.balances)) { fail(`${where}: balances is not a list.`); return; }
    const balanceMonths = new Set();
    a.balances.forEach((b, j) => {
      const at = `${where}.balances[${j}]`;
      takeId(b?.id, at);
      if (!MONTH_RE.test(String(b?.month))) fail(`${at}: month is not YYYY-MM.`);
      if (balanceMonths.has(b?.month)) fail(`${at}: a second balance for ${b?.month}.`);
      balanceMonths.add(b?.month);
      if (!amountOk(b?.amount)) fail(`${at}: amount is not a number.`);
    });
  });

  const patterns = new Set();
  doc.importRules.forEach((r, i) => {
    const where = `importRules[${i}]`;
    takeId(r?.id, where);
    const pattern = typeof r?.pattern === 'string' ? r.pattern : '';
    if (pattern.length < 3 || pattern.length > 100) fail(`${where}: pattern must be 3 to 100 characters.`);
    if (patterns.has(lower(pattern))) fail(`${where}: a second rule for "${pattern}".`);
    patterns.add(lower(pattern));
    if (!knownCategory(r?.category_id)) fail(`${where}: category_id points at a category that is not in the file.`);
  });

  // Archived rows have no foreign keys in the database, so their category may be gone
  (doc.archivedExpenses || []).forEach((e, i) => {
    const where = `archivedExpenses[${i}]`;
    takeId(e?.id, where);
    if (!MONTH_RE.test(String(e?.month))) fail(`${where}: month is not YYYY-MM.`);
    if (typeof e?.category_id !== 'string' || !GUID_RE.test(e.category_id)) fail(`${where}: category_id is not a GUID.`);
    if (!TYPES.includes(e?.type)) fail(`${where}: type ${JSON.stringify(e?.type)} is not valid.`);
    if (!amountOk(e?.amount)) fail(`${where}: amount is not a number.`);
  });

  return { errors, counts: errors.length ? null : countBackup(doc) };
}
