import * as dbProvider from '../../../../lib/db/dbProvider';
import { dbConfig } from '../../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../../lib/apiUtils';
import { withDefaults } from '../../../../lib/privacy';
import { relyingPartyOf, registrationOptions, CHALLENGE_TTL_SECONDS, MAX_PASSKEYS } from '../../../../lib/passkeys';

/**
 * POST /api/privacy/passkeys/register-options
 * First step of registering this device: what the browser needs to create a
 * passkey, including a one-time challenge. Needs an unlocked tab, like every
 * other privacy setting, and a PIN: without one unlocking asks for nothing, so
 * a passkey would add nothing, and the PIN is the way in when the device is not at hand.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }
  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'settings')) return;

  try {
    if (!withDefaults(ctx.settings).privacy.unlockPinHash) {
      res.status(409).json({ error: 'Set an unlock PIN first. The PIN stays as the way in when this device is not at hand.' });
      return;
    }
    const existing = await dbProvider.getPasskeyCredentials(dbConfig, ctx.user.user_id);
    if (existing.length >= MAX_PASSKEYS) {
      res.status(409).json({ error: `At most ${MAX_PASSKEYS} devices can be registered. Remove one first.` });
      return;
    }
    const options = await registrationOptions(relyingPartyOf(req), ctx.user, existing);
    await dbProvider.savePasskeyChallenge(dbConfig, ctx.user.user_id, 'register', options.challenge, CHALLENGE_TTL_SECONDS);
    res.status(200).json(options);
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/privacy/passkeys/register-options');
  }
}
