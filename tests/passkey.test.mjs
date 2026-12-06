import test from 'node:test';
import assert from 'node:assert/strict';
import { relyingParty, challengeOf, looksLikePasskeyResponse, cleanPasskeyName, describeDevice } from '../src/utils/passkey.mjs';

const b64url = (text) => Buffer.from(text, 'utf8').toString('base64url');
const answer = (clientData) => ({ id: 'abc', response: { clientDataJSON: b64url(JSON.stringify(clientData)) } });

test('the site a passkey belongs to is the origin and host name of the app address', () => {
  assert.deepEqual(relyingParty('https://tracker.example.com'), { origin: 'https://tracker.example.com', rpID: 'tracker.example.com' });
  assert.deepEqual(relyingParty('https://tracker.example.com/'), { origin: 'https://tracker.example.com', rpID: 'tracker.example.com' });
  // The port is part of the origin but not of the site
  assert.deepEqual(relyingParty('http://localhost:3000'), { origin: 'http://localhost:3000', rpID: 'localhost' });
  assert.equal(relyingParty('not a url'), null);
  assert.equal(relyingParty('ftp://example.com'), null);
  assert.equal(relyingParty(''), null);
});

test('the challenge is read from what the browser says it signed', () => {
  const challenge = 'kq3uQ2pZ8m1v0r5tYx7w9AbCdEfGhIjKlMnOpQrStUv';
  assert.equal(challengeOf(answer({ type: 'webauthn.get', challenge, origin: 'https://tracker.example.com' })), challenge);
  // base64url without padding, and with characters outside the plain base64 alphabet
  assert.equal(challengeOf(answer({ challenge, note: '>>>???~~~' })), challenge);
});

test('an answer without a usable challenge gives none', () => {
  assert.equal(challengeOf(answer({ type: 'webauthn.get' })), null);
  assert.equal(challengeOf(answer({ challenge: 12345 })), null);
  assert.equal(challengeOf(answer({ challenge: 'short' })), null);
  assert.equal(challengeOf(answer({ challenge: 'x'.repeat(201) })), null);
  assert.equal(challengeOf({ id: 'abc', response: { clientDataJSON: '%%%not base64%%%' } }), null);
  assert.equal(challengeOf({ id: 'abc', response: { clientDataJSON: b64url('not json') } }), null);
  assert.equal(challengeOf(null), null);
  assert.equal(challengeOf({}), null);
});

test('only something shaped like a browser answer is looked at', () => {
  assert.equal(looksLikePasskeyResponse(answer({ challenge: 'x' })), true);
  assert.equal(looksLikePasskeyResponse(null), false);
  assert.equal(looksLikePasskeyResponse('text'), false);
  assert.equal(looksLikePasskeyResponse({ id: 'abc' }), false);
  assert.equal(looksLikePasskeyResponse({ id: '', response: { clientDataJSON: 'x' } }), false);
  assert.equal(looksLikePasskeyResponse({ id: 'x'.repeat(1401), response: { clientDataJSON: 'x' } }), false);
  assert.equal(looksLikePasskeyResponse({ id: 7, response: { clientDataJSON: 'x' } }), false);
  assert.equal(looksLikePasskeyResponse({ id: 'abc', response: { clientDataJSON: 7 } }), false);
});

test('a device name is trimmed, and missing names fall back to the browser and system', () => {
  assert.equal(cleanPasskeyName('  My   phone \n'), 'My phone');
  assert.equal(cleanPasskeyName('x'.repeat(150)).length, 100);
  assert.equal(cleanPasskeyName(undefined), '');
  assert.equal(cleanPasskeyName(42), '');

  assert.equal(describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'), 'Chrome on Windows');
  assert.equal(describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'), 'Edge on Windows');
  assert.equal(describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'), 'Safari on iPhone');
  assert.equal(describeDevice('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'), 'Chrome on Android');
  assert.equal(describeDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'), 'Safari on Mac');
  assert.equal(describeDevice('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Firefox on Linux');
  assert.equal(describeDevice(''), 'This device');
  assert.equal(describeDevice(undefined), 'This device');
});
