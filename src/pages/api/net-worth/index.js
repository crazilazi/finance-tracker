import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { requireContext, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';

const MONTH_CHOICES = [12, 24, 60];

/**
 * GET /api/net-worth?months=12|24|60
 * Accounts with their balances, and what each loan from the Loans tab owed in
 * each of the last months:
 *   { available, currentMonth, months, accounts, loans, mode }
 * `available` is false until migration 012 has run. While amounts are hidden
 * every amount is null; in demo mode they are scaled.
 */
export default async function handler(req, res) {
  if (req.method !== 'GET') { methodNotAllowed(res, ['GET']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;

  const months = req.query.months === undefined ? 12 : Number(req.query.months);
  if (!MONTH_CHOICES.includes(months)) { res.status(400).json({ error: 'months must be 12, 24 or 60' }); return; }

  try {
    const data = await dbProvider.getNetWorth(dbConfig, ctx.user.user_id, months, ctx.privacy);
    res.status(200).json({ ...data, mode: ctx.privacy.mode });
  } catch (err) {
    sendServerError(res, err, 'GET /api/net-worth');
  }
}
