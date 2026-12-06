import * as dbProvider from '../../../../../lib/db/dbProvider';
import { dbConfig } from '../../../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../../../lib/apiUtils';
import { validateNetWorthBalance, isGuid } from '../../../../../lib/validation';

/**
 * POST /api/net-worth/accounts/:id/balances  { month, amount }
 * What the account was worth in that month. A balance already recorded for
 * the month is replaced, which is an edit of an existing amount, so this
 * needs an unlocked tab. Answers { id }.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;

  const { id } = req.query;
  if (!isGuid(id)) { res.status(400).json({ error: 'Invalid account id' }); return; }
  if (!assertWrite(ctx, res, 'edit')) return;

  const { value, error } = validateNetWorthBalance(req.body);
  if (error) { res.status(400).json({ error }); return; }

  try {
    res.status(200).json(await dbProvider.saveNetWorthBalance(dbConfig, id, value, ctx.user.user_id));
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/net-worth/accounts/[id]/balances');
  }
}
