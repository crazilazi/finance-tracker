import * as dbProvider from './db/dbProvider';
import { dbConfig } from './db/config';
import { verifyPin } from './privacy';
import { relyingPartyOf, verifyUnlock } from './passkeys';
import { challengeOf } from '../utils/passkey.mjs';

/**
 * The two proofs that the owner is present: the unlock PIN, and an answer
 * from a registered device (fingerprint, face or screen lock). Unlocking and
 * the second sign-in step both ask for one of them, through these functions,
 * so the attempt limit and the checks are the same wherever they are asked.
 *
 * Each resolves to { ok: true } or to a refusal { ok: false, status, body,
 * retryAfter? } that sendRefusal() writes as the response.
 */

/** Wrong PINs allowed before PIN entry is paused (see migration 005). */
export const PIN_MAX_ATTEMPTS = 5;

function lockedOut(lockedUntil) {
  const until = new Date(lockedUntil).getTime();
  const mins = Math.max(1, Math.ceil((until - Date.now()) / 60000));
  return {
    ok: false,
    status: 429,
    retryAfter: Math.max(1, Math.ceil((until - Date.now()) / 1000)),
    body: { error: `Too many incorrect PINs. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, retryAt: until },
  };
}

/**
 * Checks a PIN against the account's PIN hash. Each attempt is reserved
 * atomically before the PIN is looked at, so at most PIN_MAX_ATTEMPTS guesses
 * are evaluated per lockout window even when requests are sent in parallel.
 * Needs migration 005: without the UnlockAttempts table this throws instead
 * of checking uncounted. A correct PIN resets the count.
 */
export async function checkPin(userId, pin, pinHash) {
  const { attempt, lockedUntil } = await dbProvider.reservePinAttempt(dbConfig, userId);
  if (attempt === null) return lockedOut(lockedUntil);
  if (attempt > PIN_MAX_ATTEMPTS) return lockedOut(await dbProvider.lockPinAttempts(dbConfig, userId));

  if (!verifyPin(pin, pinHash)) {
    // Small delay blunts sequential guessing on top of the attempt limit
    await new Promise(r => setTimeout(r, 400));
    if (attempt >= PIN_MAX_ATTEMPTS) return lockedOut(await dbProvider.lockPinAttempts(dbConfig, userId));
    const left = PIN_MAX_ATTEMPTS - attempt;
    return {
      ok: false,
      status: 401,
      body: { error: `Incorrect PIN. ${left} attempt${left === 1 ? '' : 's'} left.`, attemptsLeft: left },
    };
  }

  await dbProvider.resetPinAttempts(dbConfig, userId);
  return { ok: true };
}

/**
 * Checks what the browser returned from navigator.credentials.get(): it must
 * be a valid answer from one of the user's registered devices to a challenge
 * this server issued for them. The challenge is used up before anything is
 * checked, so an answer is accepted at most once.
 *
 * It neither uses up nor resets PIN attempts, and it works while PIN entry is
 * paused after wrong PINs: the device's answer cannot be guessed, and its
 * owner should not be locked out by someone else's guesses.
 */
export async function checkPasskeyAnswer(req, userId, response, refusedText) {
  const challenge = challengeOf(response);
  if (!challenge || !(await dbProvider.consumePasskeyChallenge(dbConfig, userId, 'unlock', challenge))) {
    return { ok: false, status: 400, body: { error: 'That request has expired. Try again.' } };
  }

  const refused = { ok: false, status: 401, body: { error: refusedText } };
  const credentials = await dbProvider.getPasskeyCredentials(dbConfig, userId);
  const credential = credentials.find(c => c.credentialId === response.id);
  if (!credential) return refused;

  let newCounter;
  try {
    newCounter = await verifyUnlock(relyingPartyOf(req), response, challenge, credential);
  } catch (err) {
    console.warn('[passkey] answer refused:', err.message);
    return refused;
  }

  await dbProvider.touchPasskey(dbConfig, credential.id, userId, newCounter);
  return { ok: true };
}

export function sendRefusal(res, refusal) {
  if (refusal.retryAfter) res.setHeader('Retry-After', String(refusal.retryAfter));
  res.status(refusal.status).json(refusal.body);
}
