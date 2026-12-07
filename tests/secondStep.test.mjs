import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { secondStepPending, SESSION_MAX_AGE } from '../src/utils/secondStep.mjs';

const jwt = createRequire(import.meta.url)('jsonwebtoken');

test('an account without a PIN has no second step', () => {
  assert.equal(secondStepPending({ user_id: 'u' }, false), false);
  assert.equal(secondStepPending({ user_id: 'u', ss: 1 }, false), false);
});

test('with a PIN, a session is held back until it carries the mark', () => {
  assert.equal(secondStepPending({ user_id: 'u' }, true), true);
  assert.equal(secondStepPending({ user_id: 'u', ss: 1 }, true), false);
});

test('only the exact mark counts', () => {
  for (const ss of [0, '1', true, 2, null, undefined, {}]) {
    assert.equal(secondStepPending({ user_id: 'u', ss }, true), true, `ss=${JSON.stringify(ss)}`);
  }
  assert.equal(secondStepPending(null, true), true);
  assert.equal(secondStepPending(undefined, true), true);
});

test('a sign-in lasts 30 days, and a cookie signed for that long is refused a second later', () => {
  assert.equal(SESSION_MAX_AGE, 2592000);
  const token = jwt.sign({ user_id: 'u' }, 'secret', { expiresIn: SESSION_MAX_AGE });
  const { iat, exp } = jwt.decode(token);
  assert.equal(exp - iat, SESSION_MAX_AGE);
  assert.ok(jwt.verify(token, 'secret', { clockTimestamp: exp - 1 }));
  assert.throws(() => jwt.verify(token, 'secret', { clockTimestamp: exp + 1 }), /jwt expired/);
});
