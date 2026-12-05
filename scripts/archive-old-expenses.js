/**
 * Moves expense rows before a cut-off month out of Expenses into
 * Expenses_Archive, so the app stops counting them anywhere: totals, charts,
 * the opening balance, goals and yearly reminders all start at the cut-off.
 *
 *   node scripts/archive-old-expenses.js --before 2025-01           # show what would move, change nothing
 *   node scripts/archive-old-expenses.js --before 2025-01 --apply   # move them, after a typed confirmation
 *   node scripts/archive-old-expenses.js --restore                  # show what would come back
 *   node scripts/archive-old-expenses.js --restore --apply          # move every archived row back
 *
 * Savings goals linked to a category get the archived rows' total added to
 * their starting amount, so their progress stays the same; a restore takes it
 * off again. The balance carried in from before the cut-off is dropped, so
 * balance charts start from zero at the cut-off month.
 *
 * Rows keep their id, amount, notes and paid state, so a restore puts them
 * back exactly. Each move is one transaction, and the existing trigger records
 * every row's delete (and re-insert on restore) in Expenses_Audit.
 * Expenses_Archive has no foreign keys, so a category whose rows were all
 * archived can still be deleted in the app; a restore then refuses and names it.
 *
 * Connection comes from DATABASE_URL in .env. Use the owner login: the first
 * archive creates the Expenses_Archive table.
 */
import path from 'path';
import readline from 'readline/promises';
import mssql from 'mssql';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true });

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const COLUMNS = ['id', 'user_id', 'category_id', 'type_id', 'month', 'amount', 'notes', 'sheet', 'paid_at'];

const inr = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

async function confirm(word, question, assumeYes) {
  if (assumeYes) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} Type "${word}" to confirm: `);
  rl.close();
  if (answer.trim() !== word) throw new Error('Aborted; nothing changed.');
}

async function inTransaction(pool, work) {
  const tx = new mssql.Transaction(pool);
  await tx.begin();
  try {
    const out = await work(tx);
    await tx.commit();
    return out;
  } catch (err) {
    try { await tx.rollback(); } catch { /* already rolled back */ }
    throw err;
  }
}

// Rows per user, year and type, either before the cut-off in Expenses or all of Expenses_Archive
async function printRows(executor, table, before) {
  const req = new mssql.Request(executor);
  if (before) req.input('before', mssql.VarChar(7), before);
  const rows = (await req.query(`
    SELECT COALESCE(u.username, CAST(e.user_id AS NVARCHAR(36))) AS username, LEFT(e.month, 4) AS year,
           t.name AS type, COUNT(*) AS n, SUM(e.amount) AS total
    FROM ${table} e
    LEFT JOIN Users u ON u.id = e.user_id
    LEFT JOIN Types t ON t.id = e.type_id
    ${before ? 'WHERE e.month < @before' : ''}
    GROUP BY COALESCE(u.username, CAST(e.user_id AS NVARCHAR(36))), LEFT(e.month, 4), t.name
    ORDER BY username, year, type
  `)).recordset;
  if (rows.length) console.table(rows.map(r => ({ user: r.username, year: r.year, type: r.type, rows: r.n, total: inr(r.total) })));
  return rows.reduce((sum, r) => sum + r.n, 0);
}

// sign: +1 when archiving (the goal absorbs the rows), -1 when restoring
async function printGoals(executor, table, before, sign) {
  const req = new mssql.Request(executor);
  if (before) req.input('before', mssql.VarChar(7), before);
  const rows = (await req.query(`
    SELECT g.name, c.name AS category, g.starting_amount, a.total
    FROM SavingsGoals g
    JOIN (SELECT user_id, category_id, SUM(amount) AS total FROM ${table} ${before ? 'WHERE month < @before' : ''} GROUP BY user_id, category_id) a
      ON a.user_id = g.user_id AND a.category_id = g.category_id
    LEFT JOIN Categories c ON c.id = g.category_id
    ORDER BY g.name
  `)).recordset;
  if (!rows.length) return;
  console.log('\nSavings goals, starting amount adjusted so progress stays the same:');
  console.table(rows.map(r => ({
    goal: r.name, category: r.category, now: inr(r.starting_amount), after: inr(Number(r.starting_amount) + sign * Number(r.total)),
  })));
}

async function printEmptiedCategories(executor, before) {
  const req = new mssql.Request(executor);
  req.input('before', mssql.VarChar(7), before);
  const rows = (await req.query(`
    SELECT c.name FROM Categories c
    WHERE c.archived = 0
      AND EXISTS (SELECT 1 FROM Expenses e WHERE e.category_id = c.id AND e.month < @before)
      AND NOT EXISTS (SELECT 1 FROM Expenses e WHERE e.category_id = c.id AND e.month >= @before)
    ORDER BY c.name
  `)).recordset;
  if (!rows.length) return;
  console.log(`\nThese categories will have no entries left: ${rows.map(r => r.name).join(', ')}.`);
  console.log('Archive them in the Categories tab if they are no longer used. Deleting one stops a restore from bringing its rows back.');
}

// Reasons a restore cannot put the archived rows back as they were
async function restoreProblems(executor) {
  const res = await new mssql.Request(executor).query(`
    SELECT a.month, c.name AS category, N'an entry for this month and category was added since' AS problem
    FROM Expenses_Archive a
    JOIN Expenses e ON e.user_id = a.user_id AND e.month = a.month AND e.category_id = a.category_id
    LEFT JOIN Categories c ON c.id = a.category_id
    UNION ALL
    SELECT MIN(a.month), CAST(a.category_id AS NVARCHAR(36)), N'its category was deleted'
    FROM Expenses_Archive a
    WHERE NOT EXISTS (SELECT 1 FROM Categories c WHERE c.id = a.category_id)
    GROUP BY a.category_id
    ORDER BY month
  `);
  return res.recordset;
}

/** Moves every row before `before` into Expenses_Archive and shifts goal starting amounts. */
export async function archiveRows(tx, before) {
  await new mssql.Request(tx).query(`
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
  const req = new mssql.Request(tx);
  req.input('before', mssql.VarChar(7), before);
  const res = await req.query(`
    DECLARE @at DATETIME2 = SYSUTCDATETIME();
    -- OUTPUT INTO cannot target a table with triggers or foreign keys, which is why the archive has neither
    DELETE FROM Expenses
    OUTPUT ${COLUMNS.map(c => `deleted.${c}`).join(', ')}, @at
    INTO Expenses_Archive (${COLUMNS.join(', ')}, archived_at)
    WHERE month < @before;

    UPDATE g SET starting_amount = g.starting_amount + a.total
    FROM SavingsGoals g
    JOIN (SELECT user_id, category_id, SUM(amount) AS total FROM Expenses_Archive WHERE archived_at = @at GROUP BY user_id, category_id) a
      ON a.user_id = g.user_id AND a.category_id = g.category_id;
    DECLARE @goals INT = @@ROWCOUNT;

    SELECT (SELECT COUNT(*) FROM Expenses_Archive WHERE archived_at = @at) AS moved, @goals AS goals;
  `);
  return res.recordset[0];
}

/** Moves every archived row back into Expenses and undoes the goal adjustment. */
export async function restoreRows(tx) {
  const problems = await restoreProblems(tx);
  if (problems.length) throw new Error(`${problems.length} archived row(s) cannot be restored; run without --apply to see them. Nothing changed.`);
  const res = await new mssql.Request(tx).query(`
    DECLARE @moved INT = (SELECT COUNT(*) FROM Expenses_Archive);

    UPDATE g SET starting_amount = g.starting_amount - a.total
    FROM SavingsGoals g
    JOIN (SELECT user_id, category_id, SUM(amount) AS total FROM Expenses_Archive GROUP BY user_id, category_id) a
      ON a.user_id = g.user_id AND a.category_id = g.category_id;
    DECLARE @goals INT = @@ROWCOUNT;

    INSERT INTO Expenses (${COLUMNS.join(', ')}) SELECT ${COLUMNS.join(', ')} FROM Expenses_Archive;
    DELETE FROM Expenses_Archive;

    SELECT @moved AS moved, @goals AS goals;
  `);
  return res.recordset[0];
}

async function archive(pool, before, apply, assumeYes) {
  console.log(`Expense rows before ${before}:`);
  const count = await printRows(pool, 'Expenses', before);
  if (!count) return console.log('None; nothing to archive.');
  await printGoals(pool, 'Expenses', before, 1);
  await printEmptiedCategories(pool, before);

  if (!apply) return console.log('\nNothing changed. Add --apply to archive these rows.');
  await confirm('archive', `\nMove ${count} rows to Expenses_Archive?`, assumeYes);
  const { moved, goals } = await inTransaction(pool, (tx) => archiveRows(tx, before));
  console.log(`Archived ${moved} rows and adjusted ${goals} goal(s). Undo with --restore --apply.`);
}

async function restore(pool, apply, assumeYes) {
  const exists = (await pool.request().query(`SELECT OBJECT_ID('Expenses_Archive', 'U') AS id`)).recordset[0].id;
  console.log('Archived expense rows:');
  const count = exists ? await printRows(pool, 'Expenses_Archive') : 0;
  if (!count) return console.log('None; nothing to restore.');
  await printGoals(pool, 'Expenses_Archive', null, -1);

  const problems = await restoreProblems(pool);
  if (problems.length) {
    console.log('\nThese rows cannot be restored:');
    console.table(problems);
    throw new Error('Resolve them in the app first; nothing changed.');
  }

  if (!apply) return console.log('\nNothing changed. Add --apply to restore these rows.');
  await confirm('restore', `\nMove ${count} rows back into Expenses?`, assumeYes);
  const { moved, goals } = await inTransaction(pool, restoreRows);
  console.log(`Restored ${moved} rows and adjusted ${goals} goal(s).`);
}

async function run() {
  const before = arg('before');
  const isRestore = process.argv.includes('--restore');
  const apply = process.argv.includes('--apply');
  const assumeYes = process.argv.includes('--yes');

  if (isRestore === (before !== undefined)) return fail('Pass either --before YYYY-MM or --restore.');
  if (before !== undefined && !MONTH_RE.test(before)) return fail('--before must be a month as YYYY-MM, for example 2025-01.');
  if (!process.env.DATABASE_URL) return fail('Set DATABASE_URL in .env.');

  const pool = await mssql.connect(process.env.DATABASE_URL);
  try {
    const db = (await pool.request().query('SELECT DB_NAME() AS name, @@SERVERNAME AS server')).recordset[0];
    console.log(`Database ${db.name} on ${db.server}\n`);
    if (isRestore) await restore(pool, apply, assumeYes);
    else await archive(pool, before, apply, assumeYes);
  } catch (err) {
    fail(err.message);
  } finally {
    await pool.close();
  }
}

// Runs only from the command line, so archiveRows and restoreRows can be imported and exercised in a rolled-back transaction
if (process.argv[1] === fileURLToPath(import.meta.url)) run();
