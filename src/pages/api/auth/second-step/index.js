import { requireSession, sendServerError, methodNotAllowed } from '../../../../lib/apiUtils';
import { signSession, serializeCookie, SESSION_COOKIE, SESSION_MAX_AGE } from '../../../../lib/auth';
import { withDefaults, issueUnlockToken } from '../../../../lib/privacy';
import { checkPin, checkPasskeyAnswer, sendRefusal } from '../../../../lib/secondFactor';
import { looksLikePasskeyResponse } from '../../../../utils/passkey.mjs';

const REFUSED = 'That did not work. Try again, or use your PIN.';

/**
 * POST /api/auth/second-step  { pin } or { response }
 * The second sign-in step. GitHub has already said who this is; an account
 * with an unlock PIN is served nothing until the same person also gives that
 * PIN, or answers with a registered device (response: what the browser
 * returned for the options from second-step/passkey-options).
 *
 * On success the session cookie is replaced by one that carries the mark, and
 * the reply is { success: true, grant }. The proof is the one unlocking asks
 * for, so grant is an unlock grant ({ token, expiresAt, mode: 'real' }) and
 * the person is not asked twice in a row; it is null when unlocking is turned
 * off in the settings.
 *
 * Wrong PINs count against the same limit as unlocking (lib/secondFactor.js).
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }

  const session = await requireSession(req, res, { allowPending: true });
  if (!session) return;
  const { user } = session;
  // Nothing to do: no PIN on the account, or this session passed already
  if (!session.pending) { res.status(200).json({ success: true, grant: null }); return; }

  try {
    const { unlockMinutes, unlockPinHash } = withDefaults(session.settings).privacy;
    const response = req.body?.response;

    const checked = response === undefined
      ? await checkPin(user.user_id, req.body?.pin, unlockPinHash)
      : looksLikePasskeyResponse(response)
        ? await checkPasskeyAnswer(req, user.user_id, response, REFUSED)
        : { ok: false, status: 400, body: { error: 'response is not a device answer' } };
    if (!checked.ok) { sendRefusal(res, checked); return; }

    const token = signSession({
      user_id: user.user_id, username: user.username, email: user.email,
      sessionVersion: user.sv, secondStep: true,
    });
    res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE, token, { maxAge: SESSION_MAX_AGE, req }));

    const grant = unlockMinutes ? issueUnlockToken(user.user_id, unlockMinutes) : null;
    res.status(200).json({ success: true, grant: grant && { token: grant.token, expiresAt: grant.expiresAt, mode: 'real' } });
  } catch (err) {
    if (err.status) { res.status(err.status).json({ error: err.message }); return; }
    sendServerError(res, err, 'POST /api/auth/second-step');
  }
}
