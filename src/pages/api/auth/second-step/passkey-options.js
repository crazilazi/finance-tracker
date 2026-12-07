import * as dbProvider from '../../../../lib/db/dbProvider';
import { dbConfig } from '../../../../lib/db/config';
import { requireSession, sendServerError, methodNotAllowed } from '../../../../lib/apiUtils';
import { relyingPartyOf, unlockOptions, CHALLENGE_TTL_SECONDS } from '../../../../lib/passkeys';

/**
 * POST /api/auth/second-step/passkey-options
 * What the browser needs to ask a registered device for the second sign-in
 * step, including a one-time challenge. 404 when no device is registered:
 * the PIN is then the only way through.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }

  const session = await requireSession(req, res, { allowPending: true });
  if (!session) return;
  const { user } = session;

  try {
    const credentials = await dbProvider.getPasskeyCredentials(dbConfig, user.user_id);
    if (credentials.length === 0) {
      res.status(404).json({ error: 'No device is registered. Use your PIN.' });
      return;
    }
    const options = await unlockOptions(relyingPartyOf(req), credentials);
    await dbProvider.savePasskeyChallenge(dbConfig, user.user_id, 'unlock', options.challenge, CHALLENGE_TTL_SECONDS);
    res.status(200).json(options);
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/auth/second-step/passkey-options');
  }
}
