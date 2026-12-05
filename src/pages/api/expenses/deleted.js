import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';
import { isGuid } from '../../../lib/validation';

/**
 * GET  /api/expenses/deleted               deleted entries that can be restored, newest first
 * POST /api/expenses/deleted { auditId }   puts one back as it was when deleted
 *
 * Both read Expenses_Audit, which holds real amounts and notes, and the POST
 * writes an existing amount back, so a locked or demo tab gets 423.
 */
export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') { methodNotAllowed(res, ['GET', 'POST']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'edit')) return;

  if (req.method === 'GET') {
    try {
      res.status(200).json({ data: await dbProvider.getDeletedExpenses(dbConfig, ctx.user.user_id) });
    } catch (err) {
      sendServerError(res, err, 'GET /api/expenses/deleted');
    }
    return;
  }

  const auditId = req.body?.auditId;
  if (!isGuid(auditId)) { res.status(400).json({ error: 'Invalid deleted entry id' }); return; }
  try {
    res.status(200).json(await dbProvider.restoreDeletedExpense(dbConfig, auditId, ctx.user.user_id));
  } catch (err) {
    // 404: no such deleted entry; 409: already back, archived, category gone, or the month and category are taken
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/expenses/deleted');
  }
}
