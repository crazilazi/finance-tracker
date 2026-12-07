import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';
import { validateBackup, settingsForRestore } from '../../../utils/backupFormat.mjs';

// A backup is one JSON document with every entry in it, so it needs more room
// than the 1 MB an API route reads by default.
export const config = { api: { bodyParser: { sizeLimit: '12mb' } } };

// SQL Server: duplicate key (2627, 2601) and foreign key conflict (547)
const CLASH = new Set([2627, 2601, 547]);

const OCCUPIED = 'This account already has data. Confirm that it may be deleted to restore the backup in its place.';

/**
 * POST /api/backup/restore   { backup, apply, replace }
 *
 * Puts a backup file (GET /api/backup) back into the signed-in account.
 *
 *   apply false (the check)  the file is checked and the whole restore is
 *       carried out and verified inside a transaction that is then rolled
 *       back: nothing changes. Replies { file, account }: who and when the
 *       backup is from with its counts, and what the account holds now.
 *   apply true               the same, committed. An account that already has
 *       data is only replaced when `replace` is true; otherwise 409.
 *       Replies { restored: counts }.
 *
 * 400 with `problems` when the file is not a usable backup; 409 when the
 * restore cannot go ahead (the reason is in `error`); nothing is changed in
 * either case. Needs an unlocked tab, like the other account settings.
 *
 * Rows keep the ids they have in the file. The settings in the file are
 * restored (the privacy choices only), the account's PIN is kept, and
 * sessions, registered devices and reminder subscriptions are not touched.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'settings')) return;

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const doc = body.backup;
  const apply = body.apply === true;
  const replace = body.replace === true;

  const { errors, counts } = validateBackup(doc);
  if (errors.length) { res.status(400).json({ error: 'This file cannot be restored.', problems: errors }); return; }

  const userId = ctx.user.user_id;
  try {
    const account = await dbProvider.getAccountCounts(dbConfig, userId);
    if (apply && account.occupied && !replace) { res.status(409).json({ error: OCCUPIED, code: 'occupied' }); return; }

    const restored = await dbProvider.restoreUserBackup(dbConfig, userId, doc, {
      replace: apply ? replace : account.occupied,
      rehearse: !apply,
      cleanSettings: settingsForRestore,
    });

    if (!apply) {
      res.status(200).json({
        file: { username: typeof doc.username === 'string' ? doc.username : null, exportedAt: typeof doc.exportedAt === 'string' ? doc.exportedAt : null, counts },
        account: { username: ctx.user.username, counts: account.counts, occupied: account.occupied },
      });
      return;
    }
    // The date comes from the file: only a plain timestamp goes into the log
    const made = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(String(doc.exportedAt)) ? doc.exportedAt : 'an unknown date';
    console.log(`[restore] account ${userId}: backup of ${made} restored (${restored.expenses} entries, ${restored.categories} categories${account.occupied ? ', replacing what was there' : ''})`);
    res.status(200).json({ restored });
  } catch (err) {
    if (err.code === 'occupied') { res.status(409).json({ error: OCCUPIED, code: 'occupied' }); return; }
    if (err.code === 'schema' || err.code === 'mismatch') { res.status(409).json({ error: err.message, code: err.code }); return; }
    if (CLASH.has(err.number)) {
      res.status(409).json({ error: 'The file does not fit this database: an id in it is already used by other data here. Nothing was changed.', code: 'clash' });
      return;
    }
    sendServerError(res, err, 'POST /api/backup/restore');
  }
}
