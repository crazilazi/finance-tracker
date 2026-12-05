import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';
import { validateImportRule } from '../../../lib/validation';

/**
 * Statement import rules: "a statement line containing this text belongs to this category".
 *
 * GET  /api/import-rules   { rules: [{ id, pattern, category_id, category, type }] }
 * POST /api/import-rules   { pattern, category_id }; saving a pattern that already exists re-points it
 *
 * Reading needs an unlocked tab as well: the rules name merchants and
 * categories, and the reconciler that uses them only works unlocked.
 */
export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') { methodNotAllowed(res, ['GET', 'POST']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'edit')) return;

  try {
    if (req.method === 'GET') {
      res.status(200).json({ rules: await dbProvider.getImportRules(dbConfig, ctx.user.user_id) });
      return;
    }
    const { value, error } = validateImportRule(req.body);
    if (error) { res.status(400).json({ error }); return; }
    res.status(200).json(await dbProvider.saveImportRule(dbConfig, value, ctx.user.user_id));
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, `${req.method} /api/import-rules`);
  }
}
