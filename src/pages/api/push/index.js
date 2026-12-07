import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { requireSession, requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';
import { pushConfig, extraPushHosts } from '../../../lib/push';
import { cleanSubscription, cleanDeviceName, isAllowedPushEndpoint } from '../../../utils/pushSubscription.mjs';

const MAX_DEVICES = 10;

/**
 * GET  /api/push   what the Settings tab shows:
 *                  { available, configured, publicKey, subscriptions: [{ id, name, created_at, last_sent_at, fingerprint }] }
 *                  available: migration 014 has run. configured: the server has its VAPID keys.
 *                  Names and dates only, so a locked tab may read it.
 * POST /api/push   { subscription, name }: this device asks for reminders. subscription is what
 *                  PushSubscription.toJSON() gives. Needs an unlocked tab, like the other account settings.
 */
export default async function handler(req, res) {
  if (req.method === 'GET') {
    const session = await requireSession(req, res);
    if (!session) return;
    try {
      const list = await dbProvider.listPushSubscriptions(dbConfig, session.user.user_id);
      const config = pushConfig();
      res.status(200).json({ ...list, configured: !!config, publicKey: config ? config.publicKey : null });
    } catch (err) {
      sendServerError(res, err, 'GET /api/push');
    }
    return;
  }

  if (req.method === 'POST') {
    const ctx = await requireContext(req, res);
    if (!ctx) return;
    if (!assertWrite(ctx, res, 'settings')) return;
    if (!pushConfig()) { res.status(409).json({ error: 'Push reminders are not set up on the server yet (VAPID keys are missing).' }); return; }

    const input = req.body?.subscription;
    const subscription = cleanSubscription(input, extraPushHosts());
    if (!subscription) {
      // Say which push service was refused, so it can be added to PUSH_ENDPOINT_HOSTS if it is a real one
      let host = null;
      try { host = new URL(String(input?.endpoint)).hostname; } catch { /* not an address */ }
      const unknownHost = host && !isAllowedPushEndpoint(input.endpoint, extraPushHosts());
      res.status(400).json({ error: unknownHost ? `This browser's push service (${host}) is not on the allowed list.` : 'subscription is not a push subscription' });
      return;
    }
    const name = cleanDeviceName(req.body?.name) || 'This device';

    try {
      const saved = await dbProvider.savePushSubscription(dbConfig, ctx.user.user_id, { ...subscription, name }, MAX_DEVICES);
      res.status(200).json({ ...saved, fingerprint: dbProvider.pushFingerprint(subscription.endpoint) });
    } catch (err) {
      if (err.status) { res.status(err.status).json({ error: err.message }); return; }
      sendServerError(res, err, 'POST /api/push');
    }
    return;
  }

  methodNotAllowed(res, ['GET', 'POST']);
}
