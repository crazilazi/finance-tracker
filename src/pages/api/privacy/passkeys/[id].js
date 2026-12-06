import * as dbProvider from '../../../../lib/db/dbProvider';
import { dbConfig } from '../../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../../lib/apiUtils';
import { isGuid } from '../../../../lib/validation';

/**
 * DELETE /api/privacy/passkeys/:id
 * Removes a registered device; it can no longer unlock. Needs an unlocked tab.
 */
export default async function handler(req, res) {
  if (req.method !== 'DELETE') { methodNotAllowed(res, ['DELETE']); return; }
  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'settings')) return;

  const { id } = req.query;
  if (!isGuid(id)) { res.status(400).json({ error: 'Invalid id' }); return; }
  try {
    res.status(200).json(await dbProvider.deletePasskey(dbConfig, id, ctx.user.user_id));
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'DELETE /api/privacy/passkeys/[id]');
  }
}
