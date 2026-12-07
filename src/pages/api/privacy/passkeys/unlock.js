import { requireSession, sendServerError, methodNotAllowed } from '../../../../lib/apiUtils';
import { withDefaults, issueUnlockToken } from '../../../../lib/privacy';
import { checkPasskeyAnswer, sendRefusal } from '../../../../lib/secondFactor';
import { looksLikePasskeyResponse } from '../../../../utils/passkey.mjs';

const REFUSED = 'That did not unlock. Try again, or use your PIN.';

/**
 * POST /api/privacy/passkeys/unlock  { response }
 * Second step: checks what the browser returned from navigator.credentials.get()
 * and, when it is a valid answer from one of the user's registered devices to a
 * challenge this server issued, gives the same unlock grant as a correct PIN:
 * { token, expiresAt, mode: 'real' }.
 *
 * The answer is checked by checkPasskeyAnswer in lib/secondFactor.js. It neither
 * uses up nor resets PIN attempts, and it works while PIN entry is paused.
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

    const checked = await checkPasskeyAnswer(req, user.user_id, response, REFUSED);
    if (!checked.ok) { sendRefusal(res, checked); return; }

    const grant = issueUnlockToken(user.user_id, unlockMinutes);
    res.status(200).json({ token: grant.token, expiresAt: grant.expiresAt, mode: 'real' });
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/privacy/passkeys/unlock');
  }
}
