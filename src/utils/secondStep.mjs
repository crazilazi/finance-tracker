// Two-step sign-in: GitHub proves who is signing in, and when the account has
// an unlock PIN the same person must then confirm with that PIN or with a
// registered fingerprint, face or screen lock before anything is served.
// No dependencies, so this runs on the server and under node:test.

/** How long a sign-in lasts, in seconds. */
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

/**
 * True when a session must still pass the second step.
 *
 * claims: what the session cookie carries; `ss: 1` is written only after the
 *         second step was passed (or by the request that set the PIN).
 * hasPin: whether the account has an unlock PIN right now. Read from the
 *         database on every request, so setting a PIN puts every other
 *         session of the account behind the second step at once, and a
 *         cookie issued before this existed is asked once too.
 */
export function secondStepPending(claims, hasPin) {
  return !!hasPin && claims?.ss !== 1;
}
