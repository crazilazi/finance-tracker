import { requireSession, sendServerError, methodNotAllowed } from '../../../lib/apiUtils';
import { withDefaults, issueUnlockToken } from '../../../lib/privacy';
import { checkPin, sendRefusal } from '../../../lib/secondFactor';

/**
 * POST /api/privacy/unlock  { pin? }
 * Issues a short-lived unlock grant (JWT) bound to the session's user.
 * The client keeps it in sessionStorage and sends it as X-Unlock.
 *
 * When a PIN is set it is checked, with the attempt limit, by checkPin in
 * lib/secondFactor.js.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') { methodNotAllowed(res, ['POST']); return; }

  const session = await requireSession(req, res);
  if (!session) return;
  const { user } = session;

  try {
    const settings = withDefaults(session.settings);
    const { unlockMinutes, unlockPinHash } = settings.privacy;

    if (!unlockMinutes) {
      res.status(403).json({ error: 'Unlocking is disabled in your privacy settings.' });
      return;
    }

    if (unlockPinHash) {
      const checked = await checkPin(user.user_id, req.body?.pin, unlockPinHash);
      if (!checked.ok) { sendRefusal(res, checked); return; }
    }

    const grant = issueUnlockToken(user.user_id, unlockMinutes);
    res.status(200).json({ token: grant.token, expiresAt: grant.expiresAt, mode: 'real' });
  } catch (err) {
    sendServerError(res, err, 'POST /api/privacy/unlock');
  }
}
