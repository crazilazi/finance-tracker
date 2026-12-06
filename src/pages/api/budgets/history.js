import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';

const MONTH_CHOICES = [6, 12, 24];

/**
 * GET /api/budgets/history?months=6|12|24
 * Every category that has had a budget, with its budget steps and what was
 * spent in each of the last months:
 *   { available, currentMonth, months, categories: [{ id, name, icon, type, archived, steps, spent }] }
 * `available` is false until migration 011 has run. Real amounts, so a locked
 * or demo tab gets 423.
 */
export default async function handler(req, res) {
  if (req.method !== 'GET') { methodNotAllowed(res, ['GET']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'edit')) return;

  const months = req.query.months === undefined ? 12 : Number(req.query.months);
  if (!MONTH_CHOICES.includes(months)) { res.status(400).json({ error: 'months must be 6, 12 or 24' }); return; }

  try {
    res.status(200).json(await dbProvider.getBudgetHistory(dbConfig, ctx.user.user_id, months));
  } catch (err) {
    sendServerError(res, err, 'GET /api/budgets/history');
  }
}
