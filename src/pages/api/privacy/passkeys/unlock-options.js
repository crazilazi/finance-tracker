import * as dbProvider from '../../../../lib/db/dbProvider';
import { dbConfig } from '../../../../lib/db/config';
import { requireSession, sendServerError, methodNotAllowed } from '../../../../lib/apiUtils';
import { withDefaults } from '../../../../lib/privacy';
import { relyingPartyOf, unlockOptions, CHALLENGE_TTL_SECONDS } from '../../../../lib/passkeys';

/**
 * POST /api/privacy/passkeys/unlock-options
 * First step of unlocking with a registered device: what the browser needs to
 * ask it, including a one-time challenge. 404 when no device is registered.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }
  const session = await requireSession(req, res);
  if (!session) return;
  const { user } = session;

  try {
    if (!withDefaults(session.settings).privacy.unlockMinutes) {
      res.status(403).json({ error: 'Unlocking is disabled in your privacy settings.' });
      return;
    }
    const credentials = await dbProvider.getPasskeyCredentials(dbConfig, user.user_id);
    if (credentials.length === 0) {
      res.status(404).json({ error: 'No device is registered for unlocking. Use your PIN, then add this device in Settings.' });
      return;
    }
    const options = await unlockOptions(relyingPartyOf(req), credentials);
    await dbProvider.savePasskeyChallenge(dbConfig, user.user_id, 'unlock', options.challenge, CHALLENGE_TTL_SECONDS);
    res.status(200).json(options);
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/privacy/passkeys/unlock-options');
  }
}
