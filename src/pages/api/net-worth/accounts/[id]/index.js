import * as dbProvider from '../../../../../lib/db/dbProvider';
import { dbConfig } from '../../../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../../../lib/apiUtils';
import { validateNetWorthAccount, isGuid } from '../../../../../lib/validation';

/**
 * PUT    /api/net-worth/accounts/:id  { name?, group? }   rename, or move to another group of its kind
 * DELETE /api/net-worth/accounts/:id                      the account and all its balances
 * Deleting takes recorded amounts with it, so it needs an unlocked tab.
 */
export default async function handler(req, res) {
  if (req.method !== 'PUT' && req.method !== 'DELETE') { methodNotAllowed(res, ['PUT', 'DELETE']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;

  const { id } = req.query;
  if (!isGuid(id)) { res.status(400).json({ error: 'Invalid account id' }); return; }

  if (req.method === 'PUT') {
    if (!assertWrite(ctx, res, 'config')) return;
    const { value, error } = validateNetWorthAccount(req.body, true);
    if (error) { res.status(400).json({ error }); return; }
    try {
      res.status(200).json(await dbProvider.updateNetWorthAccount(dbConfig, id, value, ctx.user.user_id));
    } catch (err) {
      if (err.status) { res.status(err.status).json({ error: err.message }); return; }
      sendServerError(res, err, 'PUT /api/net-worth/accounts/[id]');
    }
    return;
  }

  if (!assertWrite(ctx, res, 'edit')) return;
  try {
    res.status(200).json(await dbProvider.deleteNetWorthAccount(dbConfig, id, ctx.user.user_id));
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'DELETE /api/net-worth/accounts/[id]');
  }
}
