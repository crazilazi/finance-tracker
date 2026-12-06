import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  isConnectFailure, isTransientDbError, retryDelayMs, QUERY_ATTEMPTS, CONNECT_BUDGET_MS,
} from '../src/utils/dbRetry.mjs';

// The real error classes, so the checks follow the libraries in use
const require = createRequire(import.meta.url);
const { TimeoutError } = require('tarn');
const mssql = require('mssql');

const connectionError = (message, code) => new mssql.ConnectionError(message, code);
const poolTimeout = () => new TimeoutError('operation timed out for an unknown reason');
const sqlError = (number) => Object.assign(new Error('sql'), { name: 'RequestError', code: 'EREQUEST', number });

test('the pool giving up is a failure to connect, though its error has no name or code', () => {
  const error = poolTimeout();
  assert.equal(error.name, 'Error');
  assert.equal(error.code, undefined);
  assert.equal(isConnectFailure(error), true);
  assert.equal(isTransientDbError(error), true);
});

test('connect timeouts, socket failures and "not currently available" are failures to connect', () => {
  assert.equal(isConnectFailure(connectionError('Failed to connect to db.example:1433 in 30000ms', 'ETIMEOUT')), true);
  assert.equal(isConnectFailure(connectionError('Failed to connect to db.example:1433 - connect ECONNREFUSED', 'ESOCKET')), true);
  const paused = connectionError("Database 'tracker' on server 'db' is not currently available. Please retry the connection later.", 'ELOGIN');
  assert.equal(isConnectFailure(paused), true);
});

test('a refused login is retried briefly, not for the length of a database wake-up', () => {
  const badPassword = connectionError("Login failed for user 'app'.", 'ELOGIN');
  assert.equal(isConnectFailure(badPassword), false);
  assert.equal(isTransientDbError(badPassword), true);
  assert.equal(retryDelayMs(badPassword, 1, 100), 1000);
  assert.equal(retryDelayMs(badPassword, QUERY_ATTEMPTS, 3200), null);
});

test('errors that will not pass are final at once', () => {
  assert.equal(retryDelayMs(sqlError(208), 1, 5), null);          // invalid object name
  assert.equal(retryDelayMs(sqlError(2627), 1, 5), null);         // unique key violation
  assert.equal(retryDelayMs(Object.assign(new Error('Not found'), { status: 404 }), 1, 5), null);
  assert.equal(retryDelayMs(Object.assign(poolTimeout(), { status: 409 }), 1, 5), null);
  assert.equal(retryDelayMs(null, 1, 5), null);
});

test('a transient fault on a working connection gets three quick tries', () => {
  const deadlock = sqlError(1205);
  assert.equal(isConnectFailure(deadlock), false);
  assert.deepEqual([1, 2, 3].map(n => retryDelayMs(deadlock, n, n * 1000)), [1000, 2000, null]);
  const requestTimeout = Object.assign(new Error('Timeout: Request failed to complete in 15000ms'), { name: 'RequestError', code: 'ETIMEOUT' });
  assert.equal(isConnectFailure(requestTimeout), false);
  assert.deepEqual([1, 2, 3].map(n => retryDelayMs(requestTimeout, n, n * 15000)), [1000, 2000, null]);
});

test('a failure to connect is retried, 5 s then backing off to 20 s, until the budget is spent', () => {
  const error = poolTimeout();
  assert.deepEqual([1, 2, 3, 4, 9].map(n => retryDelayMs(error, n, 1000)), [5000, 10000, 20000, 20000, 20000]);
  assert.equal(retryDelayMs(error, 4, CONNECT_BUDGET_MS - 1), 20000);
  assert.equal(retryDelayMs(error, 4, CONNECT_BUDGET_MS), null);
});

test('a database that takes two minutes to wake is outlasted, whether attempts hang or are refused', () => {
  // Replays the retry loop against a database that starts answering at wakeAt.
  const run = (wakeAt, attemptMs) => {
    let now = 0;
    for (let attempt = 1; attempt < 100; attempt++) {
      if (now >= wakeAt) return { ok: true, at: now, attempt };
      now += attemptMs;                                  // the attempt hangs (30 s) or is refused at once
      const delay = retryDelayMs(poolTimeout(), attempt, now);
      if (delay === null) return { ok: false, at: now, attempt };
      now += delay;
    }
    return { ok: false, at: now };
  };
  for (const attemptMs of [30000, 200]) {
    for (const wakeAt of [45000, 60000, 90000, 120000]) {
      const result = run(wakeAt, attemptMs);
      assert.equal(result.ok, true, `woke at ${wakeAt / 1000}s, attempts take ${attemptMs}ms`);
      // At worst a hung attempt (30 s) and the longest pause (20 s) pass before the next attempt starts
      assert.ok(result.at <= wakeAt + 50000, `connected ${(result.at - wakeAt) / 1000}s after waking`);
    }
    // One that never wakes ends within the 240 s App Service allows a request
    const never = run(Infinity, attemptMs);
    assert.equal(never.ok, false);
    assert.ok(never.at <= 200000, `gave up after ${never.at / 1000}s`);
  }
});
