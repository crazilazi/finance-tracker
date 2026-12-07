import { withDefaults, isWriteAllowed, deriveDemoKey } from './privacy';
import { authenticate, clearSessionCookie } from './session';
import { resolveMode } from './unlockGrants';
import { isConnectFailure } from '../utils/dbRetry.mjs';

export const DB_UNREACHABLE = 'The database could not be reached. Try again in a moment.';

/**
 * Log the real error server-side and return a generic message to the client.
 * Raw driver/SQL error text must never reach the browser. When no database
 * connection could be had (after the retries in dbProvider) the answer is 503,
 * so the app can say what happened instead of "Internal server error".
 */
export function sendServerError(res, err, context = 'api') {
  console.error(`[${context}]`, err);
  if (isConnectFailure(err)) { res.status(503).json({ error: DB_UNREACHABLE }); return; }
  res.status(500).json({ error: 'Internal server error' });
}

export function methodNotAllowed(res, allowed) {
  res.setHeader('Allow', allowed);
  res.status(405).json({ error: 'Method not allowed' });
}

/**
 * Resolves to { user, settings } for a valid, current session, or writes a 401
 * (clearing the cookie) and resolves to null. See lib/session.js for what
 * "valid" means. settings are the raw saved settings (use withDefaults).
 *
 * A session still waiting for the second sign-in step is refused too, with
 * `secondStep: true` and its cookie kept, so the app can ask for that step.
 * Only the routes that carry out the step pass allowPending.
 */
export async function requireSession(req, res, { allowPending = false } = {}) {
  try {
    const result = await authenticate(req, { allowPending });
    if (result.error) {
      if (result.reason === 'second-step') {
        res.status(401).json({ error: 'Finish signing in first.', secondStep: true });
        return null;
      }
      clearSessionCookie(req, res);
      res.status(401).json({ error: 'Unauthorized', signedOut: true });
      return null;
    }
    return result;
  } catch (err) {
    sendServerError(res, err, 'requireSession');
    return null;
  }
}

/** Like requireSession, resolving to just the user. */
export async function requireUser(req, res) {
  const session = await requireSession(req, res);
  return session ? session.user : null;
}

/**
 * Like requireUser, but also loads the user's settings and resolves the
 * privacy mode for this request. Sets the X-Privacy-Mode response header.
 *
 * Returns { user, settings, privacy: { mode, unlocked, unlockExpiresAt, demoKey, maskCategoryNames } }
 * demoKey is only derived in demo mode; it keys the fake amounts (see lib/privacy.js).
 * or null after writing a 401 / 500.
 */
export async function requireContext(req, res) {
  const session = await requireSession(req, res);
  if (!session) return null;
  const { user } = session;
  try {
    const settings = withDefaults(session.settings);
    const resolved = await resolveMode(req, user.user_id, settings);
    const privacy = {
      ...resolved,
      demoKey: resolved.mode === 'demo' ? deriveDemoKey(user.user_id, settings.privacy.demoSeed) : '',
      maskCategoryNames: resolved.mode !== 'real' && !!settings.privacy.maskCategoryNames,
      unlockMinutes: settings.privacy.unlockMinutes,
    };
    res.setHeader('X-Privacy-Mode', privacy.mode);
    return { user, settings, privacy };
  } catch (err) {
    sendServerError(res, err, 'requireContext');
    return null;
  }
}

/**
 * Enforces the write matrix for the current mode. Writes a 423 and returns
 * false when the operation is not allowed while locked.
 * op: 'create' | 'edit' | 'config' | 'settings'
 */
export function assertWrite(ctx, res, op) {
  if (isWriteAllowed(ctx.privacy.mode, op)) return true;
  res.status(423).json({
    error: ctx.privacy.mode === 'demo'
      ? 'Demo data is showing. Unlock to make changes.'
      : 'Amounts are hidden. Unlock to edit existing records.',
    locked: true,
    mode: ctx.privacy.mode,
  });
  return false;
}