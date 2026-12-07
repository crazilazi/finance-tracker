import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';
import { pushConfig, sendToDevices } from '../../../lib/push';

/**
 * POST /api/push/test
 * Sends a test notification to every device of this account, to see that
 * reminders can arrive: { sent, failed, removed }. removed counts devices the
 * push service reported as gone; they are taken off the list. Needs an unlocked tab.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }

  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'settings')) return;
  if (!pushConfig()) { res.status(409).json({ error: 'Push reminders are not set up on the server yet (VAPID keys are missing).' }); return; }

  try {
    const targets = await dbProvider.getPushTargets(dbConfig, ctx.user.user_id);
    if (targets.length === 0) { res.status(404).json({ error: 'No device is set up for reminders.' }); return; }
    const result = await sendToDevices(targets, {
      title: 'Finance Tracker',
      body: 'Test notification. Reminders will arrive like this one.',
      tag: 'test',
      url: '/',
    }, { topic: 'test' });
    await dbProvider.recordPushResults(dbConfig, ctx.user.user_id, result);
    res.status(200).json({ sent: result.deliveredIds.length, failed: result.failed.length, removed: result.goneIds.length });
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/push/test');
  }
}
