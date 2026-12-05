import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';
import { isGuid } from '../../../lib/validation';

/**
 * GET /api/expenses/history?uuid=<entry id>
 * Every recorded version of one entry, newest first, read from Expenses_Audit:
 * { exists, total, versions }. Works for deleted entries too. Past amounts and
 * notes are real data, so a locked or demo tab gets 423.
 */
export default async function handler(req, res) {
  if (req.method !== 'GET') { methodNotAllowed(res, ['GET']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'edit')) return;

  const { uuid } = req.query;
  if (!isGuid(uuid)) { res.status(400).json({ error: 'Invalid expense id' }); return; }

  try {
    const history = await dbProvider.getExpenseHistory(dbConfig, uuid, ctx.user.user_id);
    if (!history.exists && history.total === 0) { res.status(404).json({ error: 'Expense not found' }); return; }
    res.status(200).json(history);
  } catch (err) {
    sendServerError(res, err, 'GET /api/expenses/history');
  }
}
