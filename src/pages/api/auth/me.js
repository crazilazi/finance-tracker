import { withDefaults, publicSettings } from '../../../lib/privacy';
import { resolveMode } from '../../../lib/unlockGrants';
import { authenticate, clearSessionCookie } from '../../../lib/session';
import * as dbProvider from '../../../lib/db/dbProvider';
import { dbConfig } from '../../../lib/db/config';

/**
 * Session probe. Also returns the user's settings and the privacy mode this
 * request would be served in, so the first render is already locked correctly.
 * A cookie that is no longer valid (logged out, signed out elsewhere, account
 * not allowed) is cleared and reported as signed out. When the session could
 * not be checked at all (the database did not answer) the reply is 503, not
 * "signed out": the app then offers to try again instead of the sign-in page.
 *
 * A session that still owes the second sign-in step gets
 * { authenticated: false, secondStep: { username, passkey } } and nothing else.
 * passkey says whether a device is registered (null when that could not be
 * read), so the app knows whether to offer the fingerprint button.
 */
export default async function handler(req, res) {
  let result;
  try {
    result = await authenticate(req, { allowPending: true });
  } catch (err) {
    console.error('[GET /api/auth/me] session check failed:', err.message);
    res.status(503).json({ error: 'Your sign-in could not be checked. Try again in a moment.' });
    return;
  }
  if (result.error) {
    if (result.reason !== 'no-session') clearSessionCookie(req, res);
    res.status(200).json({ authenticated: false });
    return;
  }

  const { user } = result;
  if (result.pending) {
    let passkey = null;
    try {
      passkey = (await dbProvider.listPasskeys(dbConfig, user.user_id)).passkeys.length > 0;
    } catch (err) {
      console.error('[GET /api/auth/me] registered devices could not be read:', err.message);
    }
    res.status(200).json({ authenticated: false, secondStep: { username: user.username, passkey } });
    return;
  }

  const settings = withDefaults(result.settings);
  const resolved = await resolveMode(req, user.user_id, settings);
  res.setHeader('X-Privacy-Mode', resolved.mode);

  res.status(200).json({
    authenticated: true,
    username: user.username,
    email: user.email,
    settings: publicSettings(settings, resolved.mode),
    privacy: { mode: resolved.mode, unlocked: resolved.unlocked, unlockExpiresAt: resolved.unlockExpiresAt },
  });
}
