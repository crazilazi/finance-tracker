import { sendNotification } from 'web-push';
import { isAllowedPushEndpoint, parseHostList } from '../utils/pushSubscription.mjs';

/**
 * Sending push notifications (Web Push, RFC 8030) with the web-push library.
 * A message is encrypted for one device with the keys its browser gave
 * (RFC 8291) and handed to the browser maker's push service, signed with this
 * server's VAPID key pair (RFC 8292) so the service knows who is sending.
 *
 * Settings:
 *   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY   the key pair (npx web-push generate-vapid-keys).
 *                                         Changing it invalidates every subscription.
 *   VAPID_SUBJECT                         who to contact about the sender: an https: or
 *                                         mailto: address. Defaults to APP_BASE_URL.
 *   PUSH_ENDPOINT_HOSTS                   extra push service hosts to allow (see utils/pushSubscription.mjs).
 */

/** { publicKey, privateKey, subject } or null when push is not set up. */
export function pushConfig() {
  const publicKey = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = String(process.env.VAPID_SUBJECT || process.env.APP_BASE_URL || '').trim();
  if (!publicKey || !privateKey || !/^(https:\/\/|mailto:)\S+$/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

export const extraPushHosts = () => parseHostList(process.env.PUSH_ENDPOINT_HOSTS);

/** How long a push service keeps a reminder for a device that is offline: a day, after which it is stale. */
const TTL_SECONDS = 24 * 60 * 60;
const TIMEOUT_MS = 15000;

/**
 * Sends one message to one device. Resolves to { ok, status, gone }:
 * gone means the push service says the subscription no longer exists (404 or
 * 410), so the row should be removed. Never rejects.
 */
export async function sendPush(target, payload, { topic } = {}) {
  const config = pushConfig();
  if (!config) return { ok: false, status: 0, gone: false, error: 'not configured' };
  // Checked when stored, and again here: the allowed list may have changed since
  if (!isAllowedPushEndpoint(target.endpoint, extraPushHosts())) return { ok: false, status: 0, gone: false, error: 'endpoint not allowed' };
  try {
    const res = await sendNotification(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
      JSON.stringify(payload),
      { vapidDetails: config, TTL: TTL_SECONDS, urgency: 'normal', timeout: TIMEOUT_MS, ...(topic ? { topic } : {}) }
    );
    return { ok: true, status: res.statusCode, gone: false };
  } catch (err) {
    const status = Number(err?.statusCode) || 0;
    return { ok: false, status, gone: status === 404 || status === 410, error: err?.message || 'send failed' };
  }
}

/**
 * Sends one message to each of a user's devices.
 * Resolves to { deliveredIds, goneIds, failed: [{ id, status }] }.
 */
export async function sendToDevices(targets, payload, options) {
  const results = await Promise.all(targets.map(async t => ({ id: t.id, ...(await sendPush(t, payload, options)) })));
  const failed = results.filter(r => !r.ok && !r.gone);
  for (const f of failed) console.warn(`[push] device ${f.id}: not accepted (status ${f.status || 'none'}): ${f.error}`);
  return {
    deliveredIds: results.filter(r => r.ok).map(r => r.id),
    goneIds: results.filter(r => r.gone).map(r => r.id),
    failed: failed.map(r => ({ id: r.id, status: r.status })),
  };
}
