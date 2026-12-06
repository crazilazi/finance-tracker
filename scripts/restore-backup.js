/**
 * Restores a backup file made with Settings > Download backup (GET /api/backup).
 *
 *   node scripts/restore-backup.js --file backup.json                     # check the file and show what would be restored; change nothing
 *   node scripts/restore-backup.js --file backup.json --apply             # restore into an account that has no data yet
 *   node scripts/restore-backup.js --file backup.json --apply --replace   # delete the account's data first, then restore
 *
 *   --user <username or id>   which account to restore into, when the database has more than one
 *
 * What a restore does, in one transaction:
 *   1. With --replace: deletes the account's categories (with their budget
 *      history), entries, goals, loans, prepayments, rate changes, import rules,
 *      archived rows and Net Worth accounts (with their balances). Without it the script
 *      refuses to touch an account that already has any of these.
 *   2. Inserts every row from the file with its original id, so links between
 *      rows (an entry's category, a goal's category, a rule's category) hold.
 *   3. Writes the settings from the file, keeping the account's current PIN
 *      (the PIN is never in a backup).
 *   4. Counts what is now in the database and compares it with the file,
 *      including the total of all entries. Any difference rolls everything back.
 *
 * The account itself (the Users row) must exist: on a new database, apply the
 * migrations and sign in once before restoring. Not restored: sessions, unlock
 * grants and the audit trail (the audit trigger records the restore's own
 * deletes and inserts).
 *
 * Connection comes from DATABASE_URL in .env. Use the owner login: restoring
 * archived rows into a database that has none yet creates Expenses_Archive.
 */
import fs from 'fs';
import path from 'path';
import readline from 'readline/promises';
import mssql from 'mssql';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { validateBackup, countBackup, budgetStepsToRestore } from '../src/utils/backupFormat.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COUNT_KEYS = ['categories', 'budgetSteps', 'expenses', 'expenseTotal', 'goals', 'loans', 'prepayments', 'rateChanges', 'importRules', 'archivedExpenses', 'netWorthAccounts', 'netWorthBalances'];

const inr = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
// SQL Server reads "2026-11-05T10:00:00.000" as that instant; the trailing Z is dropped
const sqlDate = (value) => (value ? new Date(value).toISOString().replace('Z', '') : null);
const bit = (value) => (value ? 1 : 0);

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

/** What the account holds now, in the same shape as countBackup(). */
export async function accountCounts(request, userId) {
  const tables = (await request().query(`
    SELECT OBJECT_ID('ImportRules', 'U') AS importRules, OBJECT_ID('Expenses_Archive', 'U') AS archive,
           OBJECT_ID('LoanRateChanges', 'U') AS rateChanges, OBJECT_ID('CategoryBudgets', 'U') AS budgets,
           CASE WHEN OBJECT_ID('NetWorthAccounts', 'U') IS NOT NULL AND OBJECT_ID('NetWorthBalances', 'U') IS NOT NULL THEN 1 END AS netWorth
  `)).recordset[0];
  const req = request();
  req.input('userId', mssql.UniqueIdentifier, userId);
  const row = (await req.query(`
    SELECT
      (SELECT COUNT(*) FROM Categories WHERE user_id = @userId) AS categories,
      ${tables.budgets ? '(SELECT COUNT(*) FROM CategoryBudgets b JOIN Categories c ON c.id = b.category_id WHERE c.user_id = @userId)' : '0'} AS budgetSteps,
      (SELECT COUNT(*) FROM Expenses WHERE user_id = @userId) AS expenses,
      (SELECT ISNULL(SUM(amount), 0) FROM Expenses WHERE user_id = @userId) AS expenseTotal,
      (SELECT COUNT(*) FROM SavingsGoals WHERE user_id = @userId) AS goals,
      (SELECT COUNT(*) FROM Loans WHERE user_id = @userId) AS loans,
      (SELECT COUNT(*) FROM LoanPrepayments p JOIN Loans l ON l.id = p.loan_id WHERE l.user_id = @userId) AS prepayments,
      ${tables.rateChanges ? '(SELECT COUNT(*) FROM LoanRateChanges c JOIN Loans l ON l.id = c.loan_id WHERE l.user_id = @userId)' : '0'} AS rateChanges,
      ${tables.importRules ? '(SELECT COUNT(*) FROM ImportRules WHERE user_id = @userId)' : '0'} AS importRules,
      ${tables.archive ? '(SELECT COUNT(*) FROM Expenses_Archive WHERE user_id = @userId)' : '0'} AS archivedExpenses,
      ${tables.netWorth ? '(SELECT COUNT(*) FROM NetWorthAccounts WHERE user_id = @userId)' : '0'} AS netWorthAccounts,
      ${tables.netWorth ? '(SELECT COUNT(*) FROM NetWorthBalances b JOIN NetWorthAccounts a ON a.id = b.account_id WHERE a.user_id = @userId)' : '0'} AS netWorthBalances
  `)).recordset[0];
  return { counts: { ...row, expenseTotal: Number(row.expenseTotal) }, tables };
}

const hasData = (counts) => COUNT_KEYS.some(key => key !== 'expenseTotal' && counts[key] > 0);

/** Keys whose value differs between the file and the database (the total is compared in paise). */
export function countDifferences(expected, actual) {
  return COUNT_KEYS.filter(key => (key === 'expenseTotal'
    ? Math.round(expected[key] * 100) !== Math.round(actual[key] * 100)
    : expected[key] !== actual[key]));
}

/**
 * Makes the account hold exactly what the backup holds. `request` returns a
 * new mssql Request bound to the caller's transaction; the caller commits
 * only if this resolves. Throws (so the caller rolls back) when the account
 * has data and `replace` is not set, when the database lacks something the
 * file needs, or when the final counts do not match the file.
 */
export async function restoreBackup(request, doc, userId, { replace = false } = {}) {
  const expected = countBackup(doc);
  const before = await accountCounts(request, userId);
  const { tables } = before;

  if (hasData(before.counts) && !replace) {
    throw new Error('This account already has data. Add --replace to delete it and restore the backup in its place.');
  }
  if (expected.importRules > 0 && !tables.importRules) {
    throw new Error('The backup has import rules but this database has no ImportRules table. Run node scripts/migrate-to-sql.js first.');
  }

  if (expected.rateChanges > 0 && !tables.rateChanges) {
    throw new Error('The backup has loan rate changes but this database has no LoanRateChanges table. Run node scripts/migrate-to-sql.js first.');
  }
  if (expected.netWorthAccounts > 0 && !tables.netWorth) {
    throw new Error('The backup has Net Worth accounts but this database has no NetWorthAccounts table. Run node scripts/migrate-to-sql.js first.');
  }
  if (expected.budgetSteps > 0 && !tables.budgets) {
    throw new Error('The backup has budget history but this database has no CategoryBudgets table. Run node scripts/migrate-to-sql.js first.');
  }
  // With the table present every budget gets a history row: the ones in the
  // file, or one made here for a budget from a file older than budget history.
  // Without it nothing is written; migration 011 makes those rows when it runs.
  const budgetSteps = tables.budgets ? budgetStepsToRestore(doc) : [];
  expected.budgetSteps = budgetSteps.length;

  const typeNames = new Set((await request().query('SELECT name FROM Types')).recordset.map(r => r.name));
  const usedTypes = new Set([...doc.categories, ...doc.expenses, ...(doc.archivedExpenses || [])].map(r => r.type));
  const missingTypes = [...usedTypes].filter(name => !typeNames.has(name));
  if (missingTypes.length) throw new Error(`The Types table has no row for: ${missingTypes.join(', ')}. Run node scripts/migrate-to-sql.js first.`);

  const run = (sql, rows) => {
    const req = request();
    req.input('userId', mssql.UniqueIdentifier, userId);
    if (rows !== undefined) req.input('rows', mssql.NVarChar(mssql.MAX), JSON.stringify(rows));
    return req.query(sql);
  };

  if (replace) {
    // Children before parents; the audit trigger records each deleted entry
    await run(`
      ${tables.importRules ? 'DELETE FROM ImportRules WHERE user_id = @userId;' : ''}
      ${tables.netWorth ? '-- NetWorthBalances rows go with their account (ON DELETE CASCADE)\n      DELETE FROM NetWorthAccounts WHERE user_id = @userId;' : ''}
      ${tables.archive ? 'DELETE FROM Expenses_Archive WHERE user_id = @userId;' : ''}
      DELETE p FROM LoanPrepayments p JOIN Loans l ON l.id = p.loan_id WHERE l.user_id = @userId;
      ${tables.rateChanges ? 'DELETE c FROM LoanRateChanges c JOIN Loans l ON l.id = c.loan_id WHERE l.user_id = @userId;' : ''}
      DELETE FROM Loans WHERE user_id = @userId;
      DELETE FROM SavingsGoals WHERE user_id = @userId;
      DELETE FROM Expenses WHERE user_id = @userId;
      -- CategoryBudgets rows go with their category (ON DELETE CASCADE)
      DELETE FROM Categories WHERE user_id = @userId;
    `);
  }

  await run(`
    INSERT INTO Categories (id, user_id, name, type_id, icon, color, is_recurring, archived, default_amount, budget_amount, cadence, card_statement_day, card_due_day)
    SELECT j.id, @userId, j.name, t.id, j.icon, j.color, j.is_recurring, j.archived, j.default_amount, j.budget_amount, j.cadence, j.card_statement_day, j.card_due_day
    FROM OPENJSON(@rows) WITH (
      id UNIQUEIDENTIFIER, name NVARCHAR(100), type VARCHAR(50), icon NVARCHAR(16), color VARCHAR(16),
      is_recurring BIT, archived BIT, default_amount DECIMAL(18,2), budget_amount DECIMAL(18,2),
      cadence VARCHAR(10), card_statement_day TINYINT, card_due_day TINYINT
    ) j
    JOIN Types t ON t.name = j.type;
  `, doc.categories.map(({ budgetSteps: _steps, ...c }) => ({ ...c, is_recurring: bit(c.is_recurring), archived: bit(c.archived) })));

  if (budgetSteps.length > 0) {
    await run(`
      INSERT INTO CategoryBudgets (id, category_id, month, amount, created_at)
      SELECT ISNULL(j.id, NEWID()), j.category_id, j.month, j.amount, ISNULL(j.created_at, SYSUTCDATETIME())
      FROM OPENJSON(@rows) WITH (
        id UNIQUEIDENTIFIER, category_id UNIQUEIDENTIFIER, month VARCHAR(7), amount DECIMAL(18,2), created_at DATETIME2
      ) j;
    `, budgetSteps.map(b => ({ ...b, created_at: sqlDate(b.created_at) })));
  }

  const expenseShape = `
      id UNIQUEIDENTIFIER, category_id UNIQUEIDENTIFIER, type VARCHAR(50), month VARCHAR(7),
      amount DECIMAL(18,2), notes NVARCHAR(500), sheet NVARCHAR(100), paid_at DATETIME2`;

  await run(`
    INSERT INTO Expenses (id, user_id, category_id, type_id, month, amount, notes, sheet, paid_at)
    SELECT j.id, @userId, j.category_id, t.id, j.month, j.amount, j.notes, j.sheet, j.paid_at
    FROM OPENJSON(@rows) WITH (${expenseShape}) j
    JOIN Types t ON t.name = j.type;
  `, doc.expenses.map(e => ({ ...e, paid_at: sqlDate(e.paid_at) })));

  await run(`
    INSERT INTO SavingsGoals (id, user_id, name, category_id, target_amount, target_month, expected_annual_rate, starting_amount, created_at)
    SELECT j.id, @userId, j.name, j.category_id, j.target_amount, j.target_month, j.expected_annual_rate, ISNULL(j.starting_amount, 0), ISNULL(j.created_at, GETDATE())
    FROM OPENJSON(@rows) WITH (
      id UNIQUEIDENTIFIER, name NVARCHAR(100), category_id UNIQUEIDENTIFIER, target_amount DECIMAL(18,2),
      target_month VARCHAR(7), expected_annual_rate DECIMAL(5,2), starting_amount DECIMAL(18,2), created_at DATETIME2
    ) j;
  `, doc.goals.map(g => ({ ...g, created_at: sqlDate(g.created_at) })));

  await run(`
    INSERT INTO Loans (id, user_id, name, category_id, principal, annual_rate, tenure_months, start_month, emi_amount, created_at)
    SELECT j.id, @userId, j.name, j.category_id, j.principal, j.annual_rate, j.tenure_months, j.start_month, j.emi_amount, ISNULL(j.created_at, GETDATE())
    FROM OPENJSON(@rows) WITH (
      id UNIQUEIDENTIFIER, name NVARCHAR(100), category_id UNIQUEIDENTIFIER, principal DECIMAL(18,2),
      annual_rate DECIMAL(6,3), tenure_months INT, start_month VARCHAR(7), emi_amount DECIMAL(18,2), created_at DATETIME2
    ) j;
  `, doc.loans.map(({ prepayments, rateChanges, ...l }) => ({ ...l, created_at: sqlDate(l.created_at) })));

  await run(`
    INSERT INTO LoanPrepayments (id, loan_id, month, amount, mode, created_at)
    SELECT j.id, j.loan_id, j.month, j.amount, j.mode, ISNULL(j.created_at, GETDATE())
    FROM OPENJSON(@rows) WITH (
      id UNIQUEIDENTIFIER, loan_id UNIQUEIDENTIFIER, month VARCHAR(7), amount DECIMAL(18,2), mode VARCHAR(10), created_at DATETIME2
    ) j;
  `, doc.loans.flatMap(l => l.prepayments.map(p => ({ ...p, loan_id: l.id, created_at: sqlDate(p.created_at) }))));

  if (expected.rateChanges > 0) {
    await run(`
      INSERT INTO LoanRateChanges (id, loan_id, month, annual_rate, mode, created_at)
      SELECT j.id, j.loan_id, j.month, j.annual_rate, j.mode, ISNULL(j.created_at, SYSUTCDATETIME())
      FROM OPENJSON(@rows) WITH (
        id UNIQUEIDENTIFIER, loan_id UNIQUEIDENTIFIER, month VARCHAR(7), annual_rate DECIMAL(6,3), mode VARCHAR(10), created_at DATETIME2
      ) j;
    `, doc.loans.flatMap(l => (l.rateChanges || []).map(c => ({ ...c, loan_id: l.id, created_at: sqlDate(c.created_at) }))));
  }

  if (expected.importRules > 0) {
    await run(`
      INSERT INTO ImportRules (id, user_id, category_id, pattern, created_at)
      SELECT j.id, @userId, j.category_id, j.pattern, ISNULL(j.created_at, SYSUTCDATETIME())
      FROM OPENJSON(@rows) WITH (id UNIQUEIDENTIFIER, category_id UNIQUEIDENTIFIER, pattern NVARCHAR(100), created_at DATETIME2) j;
    `, doc.importRules.map(r => ({ ...r, created_at: sqlDate(r.created_at) })));
  }

  if (expected.archivedExpenses > 0) {
    // Same table scripts/archive-old-expenses.js creates: no triggers, no foreign keys
    await run(`
      IF OBJECT_ID('Expenses_Archive', 'U') IS NULL
        CREATE TABLE Expenses_Archive (
          id UNIQUEIDENTIFIER PRIMARY KEY,
          user_id UNIQUEIDENTIFIER NOT NULL,
          category_id UNIQUEIDENTIFIER NOT NULL,
          type_id UNIQUEIDENTIFIER NOT NULL,
          month VARCHAR(7) NOT NULL,
          amount DECIMAL(18,2) NOT NULL,
          notes NVARCHAR(500) NULL,
          sheet NVARCHAR(100) NULL,
          paid_at DATETIME2 NULL,
          archived_at DATETIME2 NOT NULL
        );
    `);
    await run(`
      INSERT INTO Expenses_Archive (id, user_id, category_id, type_id, month, amount, notes, sheet, paid_at, archived_at)
      SELECT j.id, @userId, j.category_id, t.id, j.month, j.amount, j.notes, j.sheet, j.paid_at, ISNULL(j.archived_at, SYSUTCDATETIME())
      FROM OPENJSON(@rows) WITH (${expenseShape}, archived_at DATETIME2) j
      JOIN Types t ON t.name = j.type;
    `, doc.archivedExpenses.map(e => ({ ...e, paid_at: sqlDate(e.paid_at), archived_at: sqlDate(e.archived_at) })));
  }

  if (expected.netWorthAccounts > 0) {
    await run(`
      INSERT INTO NetWorthAccounts (id, user_id, name, kind, group_key, created_at)
      SELECT j.id, @userId, j.name, j.kind, j.[group], ISNULL(j.created_at, SYSUTCDATETIME())
      FROM OPENJSON(@rows) WITH (id UNIQUEIDENTIFIER, name NVARCHAR(100), kind VARCHAR(10), [group] VARCHAR(20), created_at DATETIME2) j;
    `, doc.netWorthAccounts.map(({ balances: _balances, ...a }) => ({ ...a, created_at: sqlDate(a.created_at) })));
    await run(`
      INSERT INTO NetWorthBalances (id, account_id, month, amount, created_at)
      SELECT j.id, j.account_id, j.month, j.amount, ISNULL(j.created_at, SYSUTCDATETIME())
      FROM OPENJSON(@rows) WITH (id UNIQUEIDENTIFIER, account_id UNIQUEIDENTIFIER, month VARCHAR(7), amount DECIMAL(18,2), created_at DATETIME2) j;
    `, doc.netWorthAccounts.flatMap(a => a.balances.map(b => ({ ...b, account_id: a.id, created_at: sqlDate(b.created_at) }))));
  }

  if (doc.settings) {
    // The PIN is never in a backup, so the one set on this account stays
    const read = request();
    read.input('userId', mssql.UniqueIdentifier, userId);
    const current = (await read.query('SELECT settings FROM UserSettings WHERE user_id = @userId')).recordset[0];
    let currentPin = null;
    try { currentPin = JSON.parse(current?.settings || '{}')?.privacy?.unlockPinHash || null; } catch { /* unreadable settings are replaced */ }
    const merged = { ...doc.settings, privacy: { ...(doc.settings.privacy || {}), ...(currentPin ? { unlockPinHash: currentPin } : {}) } };
    const write = request();
    write.input('userId', mssql.UniqueIdentifier, userId);
    write.input('settings', mssql.NVarChar(mssql.MAX), JSON.stringify(merged));
    await write.query(`
      UPDATE UserSettings SET settings = @settings, updated_at = GETDATE() WHERE user_id = @userId;
      IF @@ROWCOUNT = 0 INSERT INTO UserSettings (user_id, settings) VALUES (@userId, @settings);
    `);
  }

  const after = await accountCounts(request, userId);
  const different = countDifferences(expected, after.counts);
  if (different.length) {
    const detail = different.map(key => `${key}: file ${expected[key]}, database ${after.counts[key]}`).join('; ');
    throw new Error(`The database does not match the backup after restoring (${detail}). Rolled back; nothing changed.`);
  }
  return after.counts;
}

async function findUser(pool, wanted) {
  const users = (await pool.request().query('SELECT id, username FROM Users ORDER BY username')).recordset;
  if (wanted) {
    const match = users.filter(u => (GUID_RE.test(wanted) ? String(u.id).toLowerCase() === wanted.toLowerCase() : u.username === wanted));
    if (match.length !== 1) throw new Error(`No single account matches --user ${wanted}. Accounts: ${users.map(u => u.username).join(', ') || 'none'}.`);
    return match[0];
  }
  if (users.length === 1) return users[0];
  if (users.length === 0) throw new Error('This database has no account yet. Sign in to the app once, then restore.');
  throw new Error(`This database has ${users.length} accounts; pass --user with one of: ${users.map(u => u.username).join(', ')}.`);
}

function printCounts(title, counts) {
  console.log(title);
  console.table({
    categories: counts.categories,
    'budget history rows': counts.budgetSteps,
    entries: counts.expenses,
    'entries total': inr(counts.expenseTotal),
    goals: counts.goals,
    loans: counts.loans,
    prepayments: counts.prepayments,
    'loan rate changes': counts.rateChanges,
    'import rules': counts.importRules,
    'archived entries': counts.archivedExpenses,
    'net worth accounts': counts.netWorthAccounts,
    'net worth balances': counts.netWorthBalances,
  });
}

/**
 * What a run does, from its flags and whether the account already holds data:
 *   report   the check without --apply: say what a restore would need, change nothing
 *   refuse   --apply on an account with data, without --replace
 *   restore  go ahead
 */
export function nextStep({ apply, replace, occupied }) {
  if (!apply) {
    return {
      action: 'report',
      message: occupied
        ? 'Nothing changed. To delete what is in the account now and restore the file, add --apply --replace.'
        : 'Nothing changed. Add --apply to restore the file.',
    };
  }
  if (occupied && !replace) {
    return { action: 'refuse', message: 'This account already has data. Add --replace to delete it and restore the backup in its place.' };
  }
  return { action: 'restore' };
}

/**
 * Asks a question on the terminal and resolves to the answer. Resolves to null
 * when the input ends first (run from a script or a scheduler, or Ctrl+D):
 * readline leaves the question unanswered in that case, and the process would
 * otherwise end with exit code 0 as if the restore had happened.
 */
export async function ask(question, input = process.stdin, output = process.stdout) {
  const rl = readline.createInterface({ input, output });
  try {
    // Listening for the line itself, not rl.question(): its promise settles a
    // step later, after the 'close' of a piped answer has already been seen
    return await new Promise((resolve) => {
      rl.once('line', resolve);
      rl.once('close', () => resolve(null));
      rl.setPrompt(question);
      rl.prompt();
    });
  } finally {
    rl.close();
  }
}

async function run() {
  const file = arg('file');
  const apply = process.argv.includes('--apply');
  const replace = process.argv.includes('--replace');
  const assumeYes = process.argv.includes('--yes');

  if (!file) return fail('Pass --file with the path of a backup, for example --file finance-tracker-backup-2026-12-05.json.');
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  } catch (err) {
    return fail(`Could not read ${file}: ${err.message}`);
  }
  const { errors, counts } = validateBackup(doc);
  if (errors.length) {
    console.error(`${file} cannot be restored:`);
    errors.forEach(e => console.error(`  - ${e}`));
    process.exitCode = 1;
    return;
  }
  console.log(`Backup of ${doc.username || 'unknown account'}, made ${doc.exportedAt}`);
  printCounts('In the file:', counts);

  // Read here, not at import, so loading this file for its functions never touches .env
  dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true });
  if (!process.env.DATABASE_URL) return fail('Set DATABASE_URL in .env.');
  const pool = await mssql.connect(process.env.DATABASE_URL);
  try {
    const db = (await pool.request().query('SELECT DB_NAME() AS name, @@SERVERNAME AS server')).recordset[0];
    const user = await findUser(pool, arg('user'));
    console.log(`\nDatabase ${db.name} on ${db.server}, account ${user.username}`);

    const current = await accountCounts(() => pool.request(), user.id);
    const occupied = hasData(current.counts);
    if (occupied) printCounts('In the account now:', current.counts);
    else console.log('The account has no data yet.');

    const next = nextStep({ apply, replace, occupied });
    if (next.action === 'refuse') throw new Error(next.message);
    if (next.action === 'report') {
      console.log(`\n${next.message}`);
      return;
    }

    if (!assumeYes) {
      const question = occupied
        ? `\nDelete everything in ${user.username}'s account and restore the backup?`
        : `\nRestore the backup into ${user.username}'s account?`;
      const answer = await ask(`${question} Type "restore" to confirm: `);
      if (answer === null) throw new Error('\nNo answer could be read, so nothing changed. To restore without the question, add --yes.');
      if (answer.trim() !== 'restore') throw new Error('Aborted; nothing changed.');
    }

    const tx = new mssql.Transaction(pool);
    await tx.begin();
    let restored;
    try {
      restored = await restoreBackup(() => new mssql.Request(tx), doc, user.id, { replace });
      await tx.commit();
    } catch (err) {
      try { await tx.rollback(); } catch { /* already rolled back */ }
      throw err;
    }
    printCounts('\nRestored and verified. In the account now:', restored);
    console.log('Sign in again if the app shows old numbers: open tabs keep what they loaded.');
  } catch (err) {
    fail(err.message);
  } finally {
    await pool.close();
  }
}

// Runs only from the command line, so restoreBackup can be imported and exercised on its own
if (process.argv[1] === fileURLToPath(import.meta.url)) run();
