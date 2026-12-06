import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';
import { isGuid } from '../../../lib/validation';

/**
 * DELETE /api/budgets/:id
 * Removes one budget step; the months it covered go back to the step before
 * it. Answers { deleted, category_id, budget_amount }.
 */
export default async function handler(req, res) {
  if (req.method !== 'DELETE') { methodNotAllowed(res, ['DELETE']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;

  const { id } = req.query;
  if (!isGuid(id)) { res.status(400).json({ error: 'Invalid budget change id' }); return; }
  if (!assertWrite(ctx, res, 'edit')) return;

  try {
    res.status(200).json(await dbProvider.deleteBudgetStep(dbConfig, id, ctx.user.user_id));
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'DELETE /api/budgets/[id]');
  }
}
