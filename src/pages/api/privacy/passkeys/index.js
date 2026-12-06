import * as dbProvider from '../../../../lib/db/dbProvider';
import { dbConfig } from '../../../../lib/db/config';
import { requireSession, sendServerError, methodNotAllowed } from '../../../../lib/apiUtils';

/**
 * GET /api/privacy/passkeys
 * The devices registered to unlock with a fingerprint, a face or the screen
 * lock: { available, passkeys: [{ id, name, synced, created_at, last_used_at }] }.
 * Names and dates only, so a locked tab may read it: the unlock dialog needs
 * to know whether to offer the button. available is false until migration 013 has run.
 */
export default async function handler(req, res) {
  if (req.method !== 'GET') { methodNotAllowed(res, ['GET']); return; }
  const session = await requireSession(req, res);
  if (!session) return;
  try {
    res.status(200).json(await dbProvider.listPasskeys(dbConfig, session.user.user_id));
  } catch (err) {
    sendServerError(res, err, 'GET /api/privacy/passkeys');
  }
}
