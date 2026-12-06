import * as dbProvider from '../../../../lib/db/dbProvider';
import { dbConfig } from '../../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../../lib/apiUtils';
import { validateNetWorthAccount } from '../../../../lib/validation';

/**
 * POST /api/net-worth/accounts  { name, kind: 'asset' | 'liability', group }
 * Adds an account. It has no balance until one is recorded. Answers { id }.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'config')) return;

  const { value, error } = validateNetWorthAccount(req.body);
  if (error) { res.status(400).json({ error }); return; }

  try {
    res.status(200).json(await dbProvider.createNetWorthAccount(dbConfig, value, ctx.user.user_id));
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/net-worth/accounts');
  }
}
