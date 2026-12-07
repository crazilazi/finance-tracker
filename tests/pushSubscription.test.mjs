import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { isAllowedPushEndpoint, cleanSubscription, parseHostList, base64UrlToBytes, cleanDeviceName } from '../src/utils/pushSubscription.mjs';

const keys = () => {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
};

test('endpoints at the browser makers\' push services are accepted', () => {
  for (const url of [
    'https://fcm.googleapis.com/fcm/send/abc:def',
    'https://fcm.googleapis.com/wp/abc',
    'https://jmt17.google.com/fcm/send/abc:def',
    'https://web.push.apple.com/QABC123',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
    'https://wns2-pn1p.notify.windows.com/w/?token=abc',
  ]) assert.equal(isAllowedPushEndpoint(url), true, url);
});

test('anything else is refused: other hosts, look-alikes, plain http, credentials', () => {
  for (const url of [
    'https://example.com/push',
    'https://fcm.googleapis.com.evil.example/fcm/send/x',
    'https://evilfcm.googleapis.com/x'.replace('evilfcm.', 'evil-fcm.'),
    'https://notpush.apple.com/x',
    'https://google.com/fcm/send/x',
    'https://www.google.com/fcm/send/x',
    'https://jmt18.google.com/fcm/send/x',
    'https://jmt17.google.com.evil.example/fcm/send/x',
    'http://fcm.googleapis.com/fcm/send/x',
    'https://user:pw@fcm.googleapis.com/x',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/x',
    'file:///etc/passwd',
    'not a url', '', null, undefined,
  ]) assert.equal(isAllowedPushEndpoint(url), false, String(url));
});

test('extra hosts can be allowed by setting', () => {
  assert.deepEqual(parseHostList(' push.example.org, LOCALHOST  bad/host ,'), ['push.example.org', 'localhost']);
  assert.deepEqual(parseHostList(undefined), []);
  assert.equal(isAllowedPushEndpoint('https://push.example.org/x', ['push.example.org']), true);
  assert.equal(isAllowedPushEndpoint('https://a.push.example.org/x', ['push.example.org']), true);
  assert.equal(isAllowedPushEndpoint('https://push.example.org.evil.test/x', ['push.example.org']), false);
});

test('a real subscription is reduced to the three values that are stored', () => {
  const k = keys();
  assert.deepEqual(
    cleanSubscription({ endpoint: ' https://fcm.googleapis.com/fcm/send/abc ', expirationTime: null, keys: k, extra: 1 }),
    { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: k.p256dh, auth: k.auth }
  );
});

test('a subscription with a wrong endpoint or malformed keys is refused', () => {
  const k = keys();
  const ok = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: k };
  assert.ok(cleanSubscription(ok));
  assert.equal(cleanSubscription({ ...ok, endpoint: 'https://example.com/x' }), null);
  assert.equal(cleanSubscription({ ...ok, endpoint: `https://fcm.googleapis.com/${'x'.repeat(2000)}` }), null);
  assert.equal(cleanSubscription({ ...ok, keys: { ...k, p256dh: k.p256dh.slice(4) } }), null);
  assert.equal(cleanSubscription({ ...ok, keys: { ...k, auth: `${k.auth}AAAA` } }), null);
  assert.equal(cleanSubscription({ ...ok, keys: { ...k, auth: 'not base64!!' } }), null);
  assert.equal(cleanSubscription({ ...ok, keys: {} }), null);
  assert.equal(cleanSubscription({ endpoint: ok.endpoint }), null);
  assert.equal(cleanSubscription(null), null);
  assert.equal(cleanSubscription('https://fcm.googleapis.com/x'), null);
});

test('the server key is turned into bytes for the browser', () => {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const raw = ecdh.getPublicKey();
  assert.deepEqual(Buffer.from(base64UrlToBytes(raw.toString('base64url'))), raw);
  assert.equal(base64UrlToBytes(raw.toString('base64url')).length, 65);
});

test('device names are trimmed to one line of at most 100 characters', () => {
  assert.equal(cleanDeviceName('  Chrome   on\n Android '), 'Chrome on Android');
  assert.equal(cleanDeviceName('x'.repeat(150)).length, 100);
  assert.equal(cleanDeviceName(42), '');
});
