/**
 * Removes an account's unlock PIN, for when it has been forgotten and no
 * registered device (fingerprint, face or screen lock) is at hand. With a PIN
 * set, GitHub sign-in alone does not open the app, so this is the way back in.
 *
 *   node scripts/reset-pin.js --github-id <number> [--yes]
 *
 * Find your numeric GitHub id at https://api.github.com/users/<login> ("id").
 *
 * What it does, in one transaction:
 *   - removes the PIN from the account's settings (everything else is kept),
 *   - clears the wrong-PIN count and any running lockout,
 *   - signs the account out everywhere, so every device signs in again.
 *
 * Afterwards the account has no PIN: GitHub sign-in opens the app and
 * unlocking asks for nothing. Set a new PIN in Settings straight away.
 * Registered devices are kept and work again once a PIN is set.
 *
 * Connection comes from DATABASE_URL in .env, as for migrate-to-sql.js. It
 * needs a login that may update Users, UserSettings and UnlockAttempts.
 */
import path from 'path';
import readline from 'readline/promises';
import mssql from 'mssql';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true });

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

async function run() {
  const githubId = arg('github-id');
  const assumeYes = process.argv.includes('--yes');

  if (!/^\d+$/.test(String(githubId || ''))) return fail('--github-id must be the numeric GitHub user id.');
  if (!process.env.DATABASE_URL) return fail('Set DATABASE_URL in .env.');

  const pool = await mssql.connect(process.env.DATABASE_URL);
  const tx = new mssql.Transaction(pool);
  try {
    await tx.begin();

    const userReq = new mssql.Request(tx);
    userReq.input('gid', mssql.VarChar(100), githubId);
    const user = (await userReq.query(`
      SELECT u.id, u.username, s.settings
      FROM Users u WITH (UPDLOCK) LEFT JOIN UserSettings s WITH (UPDLOCK) ON s.user_id = u.id
      WHERE u.oauth_provider = 'github' AND u.oauth_id = @gid`)).recordset[0];
    if (!user) throw new Error(`No user is signed up with GitHub id ${githubId}.`);

    let settings;
    try { settings = user.settings ? JSON.parse(user.settings) : null; } catch { throw new Error('The saved settings could not be read; nothing changed.'); }
    if (!settings?.privacy?.unlockPinHash) throw new Error(`${user.username} has no PIN set; nothing changed.`);

    console.log(`Account: ${user.username} (${user.id})`);
    console.log('  The PIN will be removed, the wrong-PIN count cleared, and every device signed out.');

    if (!assumeYes) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question('Type "reset" to confirm: ');
      rl.close();
      if (answer.trim() !== 'reset') throw new Error('Aborted; nothing changed.');
    }

    settings.privacy.unlockPinHash = null;
    const save = new mssql.Request(tx);
    save.input('id', mssql.UniqueIdentifier, user.id);
    save.input('settings', mssql.NVarChar(mssql.MAX), JSON.stringify(settings));
    const res = await save.query(`
      UPDATE UserSettings SET settings = @settings, updated_at = GETDATE() WHERE user_id = @id;
      IF OBJECT_ID('UnlockAttempts') IS NOT NULL DELETE FROM UnlockAttempts WHERE user_id = @id;
      UPDATE Users SET session_version = session_version + 1 WHERE id = @id;
    `);
    if ((res.rowsAffected[0] || 0) !== 1) throw new Error('The settings row changed while resetting; nothing was changed.');

    await tx.commit();
    console.log('Done. Sign in with GitHub and set a new PIN in Settings.');
  } catch (err) {
    try { await tx.rollback(); } catch { /* not started or already rolled back */ }
    fail(err.message);
  } finally {
    await pool.close();
  }
}

run();
