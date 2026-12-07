// Checks on a push subscription before it is stored. No dependencies, so this
// runs on the server, in the browser and under node:test.
//
// A subscription is what the browser hands over after the person allows
// notifications: the address of the browser maker's push service for this
// device (endpoint) and two keys used to encrypt messages for it.

/**
 * Push services the server will send to. The endpoint comes from the browser,
 * and the server later makes a request to it, so it is held to the services
 * browsers really use instead of any address a request cares to name:
 *   fcm.googleapis.com             Chrome, and browsers built on it
 *   jmt17.google.com               Chrome Beta, Dev and Canary, and Chromium builds
 *                                  that are not a stable Chrome (as many Linux packages are)
 *   push.apple.com                 Safari and Home Screen apps on iPhone, iPad and Mac
 *   push.services.mozilla.com      Firefox
 *   notify.windows.com             Edge
 * The two Google hosts are the ones in Chromium's source
 * (components/push_messaging/push_messaging_constants.cc); which one a browser
 * gets depends on its release channel (push_messaging_utils.cc).
 * PUSH_ENDPOINT_HOSTS (comma separated) adds more, for a browser not listed here.
 */
export const PUSH_HOSTS = ['fcm.googleapis.com', 'jmt17.google.com', 'push.apple.com', 'push.services.mozilla.com', 'notify.windows.com'];

/** True when url is an https address at one of the hosts, or a subdomain of one. */
export function isAllowedPushEndpoint(url, extraHosts = []) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { return false; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return [...PUSH_HOSTS, ...extraHosts]
    .map(h => String(h).trim().toLowerCase())
    .filter(Boolean)
    .some(h => host === h || host.endsWith(`.${h}`));
}

/** "a.example, b.example" from a setting → ['a.example', 'b.example'] */
export function parseHostList(value) {
  return String(value || '').split(/[\s,]+/).map(h => h.trim().toLowerCase()).filter(h => /^[a-z0-9.-]+$/.test(h));
}

const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

/**
 * { endpoint, p256dh, auth } from what PushSubscription.toJSON() gives, or
 * null when it is not usable. p256dh is a 65-byte P-256 public key and auth a
 * 16-byte secret, both base64url (RFC 8291).
 */
export function cleanSubscription(input, extraHosts = []) {
  if (!input || typeof input !== 'object') return null;
  const endpoint = typeof input.endpoint === 'string' ? input.endpoint.trim() : '';
  const p256dh = typeof input.keys?.p256dh === 'string' ? input.keys.p256dh.trim() : '';
  const auth = typeof input.keys?.auth === 'string' ? input.keys.auth.trim() : '';
  if (!endpoint || endpoint.length > 2000 || !isAllowedPushEndpoint(endpoint, extraHosts)) return null;
  if (!B64URL.test(p256dh) || decodedLength(p256dh) !== 65) return null;
  if (!B64URL.test(auth) || decodedLength(auth) !== 16) return null;
  return { endpoint, p256dh, auth };
}

function decodedLength(b64url) {
  const clean = b64url.replace(/=+$/, '');
  return Math.floor((clean.length * 3) / 4);
}

/** The application server key in the form pushManager.subscribe() takes. */
export function base64UrlToBytes(value) {
  const b64 = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob(padded);
  return Uint8Array.from(raw, ch => ch.charCodeAt(0));
}

/** A name for the list in Settings, trimmed to what the column holds. */
export function cleanDeviceName(name) {
  return typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
}
