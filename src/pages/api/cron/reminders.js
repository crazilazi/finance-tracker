import crypto from 'crypto';
import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';
import { sendServerError, methodNotAllowed } from '../../../lib/apiUtils';
import { isGithubIdAllowed } from '../../../lib/auth';
import { withDefaults } from '../../../lib/privacy';
import { pushConfig, sendToDevices } from '../../../lib/push';
import { reminderEvents, reminderDigest } from '../../../utils/reminderDigest.mjs';

// Reminders are read the way a locked tab gets them: no amounts leave the database layer
const LOCKED = { mode: 'hidden', demoKey: '', maskCategoryNames: false };

const digestOf = (value) => crypto.createHash('sha256').update(String(value)).digest();

/** True when the request carries "Authorization: Bearer <CRON_SECRET>". Compared in constant time. */
function hasCronSecret(req, secret) {
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Bearer ')) return false;
  return crypto.timingSafeEqual(digestOf(header.slice(7).trim()), digestOf(secret));
}

/**
 * POST /api/cron/reminders
 * The daily job: for every account with a device set up for reminders, works
 * out what is worth announcing today (utils/reminderDigest.mjs), leaves out
 * what was announced before, and sends the rest as one notification per device.
 *
 * There is no session here. The caller is a scheduler (the Reminders GitHub
 * workflow), which proves itself with CRON_SECRET. Without that setting, or
 * with one shorter than 32 characters, the route does not exist (404).
 * Calling it twice in a day is harmless: nothing is announced twice.
 *
 * Reply: counts only, { users, notified, devices, removed, failed }.
 */
export default async function handler(req, res) {
  const secret = String(process.env.CRON_SECRET || '');
  if (secret.length < 32) { res.status(404).json({ error: 'Not found' }); return; }
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }
  if (!hasCronSecret(req, secret)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  if (!pushConfig()) { res.status(409).json({ error: 'Push reminders are not set up on the server (VAPID keys are missing).' }); return; }

  const summary = { users: 0, notified: 0, devices: 0, removed: 0, failed: 0 };
  try {
    const users = await dbProvider.getPushUsers(dbConfig);
    if (users === null) { res.status(409).json({ error: 'Migration 014 has not been applied.' }); return; }

    for (const user of users) {
      // An account that may no longer sign in gets no reminders either
      if (user.oauthProvider !== 'github' || !isGithubIdAllowed(user.oauthId)) continue;
      summary.users += 1;

      const settings = withDefaults(await dbProvider.getUserSettings(dbConfig, user.userId));
      const reminders = await dbProvider.getReminders(dbConfig, user.userId, LOCKED);
      const events = reminderEvents(reminders, { maskNames: !!settings.privacy.maskCategoryNames });
      const sent = await dbProvider.getPushSentKeys(dbConfig, user.userId, events.map(e => e.key));
      const digest = reminderDigest(events, sent);
      if (!digest) continue;

      const targets = await dbProvider.getPushTargets(dbConfig, user.userId);
      const result = await sendToDevices(targets, { title: digest.title, body: digest.body, tag: 'reminders', url: '/' }, { topic: 'reminders' });
      await dbProvider.recordPushResults(dbConfig, user.userId, result);
      summary.devices += result.deliveredIds.length;
      summary.removed += result.goneIds.length;
      summary.failed += result.failed.length;
      // Marked as announced only when a push service took it for at least one device; otherwise it is tried again next run
      if (result.deliveredIds.length > 0) {
        await dbProvider.addPushSentKeys(dbConfig, user.userId, digest.keys);
        summary.notified += 1;
      }
    }

    console.log(`[cron reminders] users ${summary.users}, notified ${summary.notified}, devices ${summary.devices}, removed ${summary.removed}, failed ${summary.failed}`);
    res.status(200).json(summary);
  } catch (err) {
    sendServerError(res, err, 'POST /api/cron/reminders');
  }
}
