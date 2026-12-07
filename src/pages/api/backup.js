import * as dbProvider from '../../lib/db/dbProvider';
import { dbConfig } from '../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../lib/apiUtils';
import { buildBackup, backupFileName } from '../../utils/backupFormat.mjs';

/**
 * GET /api/backup
 * Everything the user has entered, as one JSON document (see utils/backupFormat.mjs).
 * It holds real amounts, so it is only served to an unlocked tab; a locked or
 * demo tab gets 423. Restoring is done with POST /api/backup/restore, or with
 * scripts/restore-backup.js.
 */
export default async function handler(req, res) {
  if (req.method !== 'GET') { methodNotAllowed(res, ['GET']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'edit')) return;

  try {
    const backup = buildBackup(await dbProvider.getBackupData(dbConfig, ctx.user.user_id));
    res.setHeader('Content-Disposition', `attachment; filename="${backupFileName(backup.exportedAt)}"`);
    res.status(200).json(backup);
  } catch (err) {
    sendServerError(res, err, 'GET /api/backup');
  }
}
