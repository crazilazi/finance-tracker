import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';
import { validateBudgetStep } from '../../../lib/validation';

/**
 * POST /api/budgets  { category_id, month, amount }
 * From `month` on the category's budget is `amount` (null or 0: no budget). A
 * step already recorded for that month is replaced. Answers
 * { id, budget_amount }, where budget_amount is the budget in force now.
 * Past budgets are set from the history view, which shows real amounts, so a
 * locked or demo tab gets 423.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'edit')) return;

  const { value, error } = validateBudgetStep(req.body);
  if (error) { res.status(400).json({ error }); return; }

  try {
    res.status(200).json(await dbProvider.saveBudgetStep(dbConfig, value, ctx.user.user_id));
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/budgets');
  }
}
