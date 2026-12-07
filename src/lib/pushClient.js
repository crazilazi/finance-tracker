import { apiFetch } from './apiClient';
import { base64UrlToBytes } from '../utils/pushSubscription.mjs';

/**
 * Browser side of push reminders: asking for permission, subscribing this
 * device with the browser maker's push service, and telling the server.
 * The notification itself is shown by the service worker (worker/index.js).
 */

/**
 * Whether this browser can receive push notifications here:
 *   'ok'             yes
 *   'needs-install'  an iPhone or iPad in a browser tab: Apple delivers web push only
 *                    to an app added to the Home Screen and opened from there
 *   'unsupported'    no
 */
export function pushSupport() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'unsupported';
  const able = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (able) return 'ok';
  const ua = navigator.userAgent || '';
  const apple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const installed = navigator.standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches;
  return apple && !installed ? 'needs-install' : 'unsupported';
}

/** 'granted', 'denied' or 'default' (not asked yet); null when the browser has no notifications. */
export function pushPermission() {
  return typeof Notification === 'undefined' ? null : Notification.permission;
}

const READY_TIMEOUT_MS = 10000;

/** The app's service worker registration. Rejects when there is none (a development build has no service worker). */
function registration() {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('The app is not ready for notifications yet. Reload the page and try again.'), { code: 'no-worker' })), READY_TIMEOUT_MS)),
  ]);
}

const hex = (buffer) => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');
const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** The server's short name for a subscription (the start of its SHA-256), so this device can find its own row. */
async function fingerprintOf(endpoint) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))).slice(0, 16);
}

/** The fingerprint of this browser's subscription, or null when it has none. Never rejects. */
export async function thisDeviceFingerprint() {
  try {
    if (pushSupport() !== 'ok') return null;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    return sub ? await fingerprintOf(sub.endpoint) : null;
  } catch { return null; }
}

/** What the Settings card shows: { available, configured, publicKey, subscriptions }. */
export async function listPushDevices() {
  const { body } = await apiFetch('/api/push');
  return body;
}

/**
 * Turns reminders on for this device. Call it straight from a click: browsers
 * (Safari strictly) only show the permission question in response to one.
 * Resolves to { id, name, replaced, fingerprint }. Rejects with code 'denied'
 * when the person, or the browser's settings, said no.
 */
export async function enablePush(publicKey, name) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw Object.assign(new Error('Notifications were not allowed.'), { code: 'denied' });

  const reg = await registration();
  const key = base64UrlToBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  // A subscription made for another server key cannot be sent to with this one
  const existingKey = sub?.options?.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
  if (sub && existingKey && !sameBytes(existingKey, key)) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });

  const { body } = await apiFetch('/api/push', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON(), name }) });
  return body;
}

/** Takes a device off the list. For this device, also ends the browser's subscription. */
export async function removePushDevice(id, { thisDevice = false } = {}) {
  await apiFetch(`/api/push/${id}`, { method: 'DELETE' });
  if (!thisDevice) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) await sub.unsubscribe();
  } catch { /* the server no longer sends to it, which is what matters */ }
}

/** Sends a test notification to every device on the list: { sent, failed, removed }. */
export async function sendTestPush() {
  const { body } = await apiFetch('/api/push/test', { method: 'POST' });
  return body;
}
