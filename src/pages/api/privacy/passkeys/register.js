import * as dbProvider from '../../../../lib/db/dbProvider';
import { dbConfig } from '../../../../lib/db/config';
import { requireContext, assertWrite, sendServerError, methodNotAllowed } from '../../../../lib/apiUtils';
import { withDefaults } from '../../../../lib/privacy';
import { relyingPartyOf, verifyRegistration, MAX_PASSKEYS } from '../../../../lib/passkeys';
import { challengeOf, looksLikePasskeyResponse, cleanPasskeyName, describeDevice } from '../../../../utils/passkey.mjs';

/**
 * POST /api/privacy/passkeys/register  { response, name? }
 * Second step: checks what the browser returned from navigator.credentials.create()
 * against the challenge from register-options, and stores the device's public key.
 * Answers 201 { id, name, synced }.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }
  const ctx = await requireContext(req, res);
  if (!ctx) return;
  if (!assertWrite(ctx, res, 'settings')) return;

  const response = req.body?.response;
  if (!looksLikePasskeyResponse(response)) { res.status(400).json({ error: 'response is required' }); return; }
  const name = cleanPasskeyName(req.body?.name) || describeDevice(req.headers['user-agent']);

  try {
    if (!withDefaults(ctx.settings).privacy.unlockPinHash) {
      res.status(409).json({ error: 'Set an unlock PIN first.' });
      return;
    }
    // Used up before anything is checked, so one challenge registers at most one device
    const challenge = challengeOf(response);
    if (!challenge || !(await dbProvider.consumePasskeyChallenge(dbConfig, ctx.user.user_id, 'register', challenge))) {
      res.status(400).json({ error: 'That request has expired. Try again.' });
      return;
    }

    let verified;
    try {
      verified = await verifyRegistration(relyingPartyOf(req), response, challenge);
    } catch (err) {
      console.warn('[passkey] registration refused:', err.message);
      res.status(400).json({ error: 'This device could not be registered. Try again, and use the fingerprint, face or screen lock when asked.' });
      return;
    }

    const saved = await dbProvider.addPasskey(dbConfig, ctx.user.user_id, { ...verified, name }, MAX_PASSKEYS);
    res.status(201).json(saved);
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/privacy/passkeys/register');
  }
}
