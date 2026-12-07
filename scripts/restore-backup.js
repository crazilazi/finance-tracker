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
import { validateBackup } from '../src/utils/backupFormat.mjs';
import { restoreBackup, accountCounts, countDifferences, hasData } from '../src/lib/db/restoreBackup.mjs';

// The restore itself lives with the app's database code, which uses it too
export { restoreBackup, accountCounts, countDifferences };

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const inr = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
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
