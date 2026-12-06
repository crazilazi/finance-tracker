import * as dbProvider from '../../../../lib/db/dbProvider';
import { dbConfig } from '../../../../lib/db/config';
import { requireSession, sendServerError, methodNotAllowed } from '../../../../lib/apiUtils';
import { withDefaults, issueUnlockToken } from '../../../../lib/privacy';
import { relyingPartyOf, verifyUnlock } from '../../../../lib/passkeys';
import { challengeOf, looksLikePasskeyResponse } from '../../../../utils/passkey.mjs';

const REFUSED = 'That did not unlock. Try again, or use your PIN.';

/**
 * POST /api/privacy/passkeys/unlock  { response }
 * Second step: checks what the browser returned from navigator.credentials.get()
 * and, when it is a valid answer from one of the user's registered devices to a
 * challenge this server issued, gives the same unlock grant as a correct PIN:
 * { token, expiresAt, mode: 'real' }.
 *
 * It neither uses up nor resets PIN attempts, and it works while PIN entry is
 * paused after wrong PINs: the device's answer cannot be guessed, and its owner
 * should not be locked out by someone else's guesses.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }
  const session = await requireSession(req, res);
  if (!session) return;
  const { user } = session;

  const response = req.body?.response;
  if (!looksLikePasskeyResponse(response)) { res.status(400).json({ error: 'response is required' }); return; }

  try {
    const { unlockMinutes } = withDefaults(session.settings).privacy;
    if (!unlockMinutes) {
      res.status(403).json({ error: 'Unlocking is disabled in your privacy settings.' });
      return;
    }

    // Used up before anything is checked, so an answer is accepted at most once
    const challenge = challengeOf(response);
    if (!challenge || !(await dbProvider.consumePasskeyChallenge(dbConfig, user.user_id, 'unlock', challenge))) {
      res.status(400).json({ error: 'That request has expired. Try again.' });
      return;
    }

    const credentials = await dbProvider.getPasskeyCredentials(dbConfig, user.user_id);
    const credential = credentials.find(c => c.credentialId === response.id);
    if (!credential) { res.status(401).json({ error: REFUSED }); return; }

    let newCounter;
    try {
      newCounter = await verifyUnlock(relyingPartyOf(req), response, challenge, credential);
    } catch (err) {
      console.warn('[passkey] unlock refused:', err.message);
      res.status(401).json({ error: REFUSED });
      return;
    }

    await dbProvider.touchPasskey(dbConfig, credential.id, user.user_id, newCounter);
    const grant = issueUnlockToken(user.user_id, unlockMinutes);
    res.status(200).json({ token: grant.token, expiresAt: grant.expiresAt, mode: 'real' });
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/privacy/passkeys/unlock');
  }
}
