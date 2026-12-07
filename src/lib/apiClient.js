import { getUnlockToken } from './unlockStorage';

/** A request still unanswered after this long is announced as slow. */
export const SLOW_REQUEST_MS = 8000;
export const SLOW_REQUESTS_EVENT = 'app:slow-requests';

let slowCount = 0;
const announceSlow = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SLOW_REQUESTS_EVENT, { detail: slowCount }));
};

/**
 * Counts requests that are taking long, so the app can say it is still
 * waiting (the database sleeps when the app is idle and takes a while to
 * wake). Returns the function to call when the request has been answered.
 */
function watchSlow() {
  let slow = false;
  const timer = setTimeout(() => { slow = true; slowCount += 1; announceSlow(); }, SLOW_REQUEST_MS);
  return () => {
    clearTimeout(timer);
    if (slow) { slow = false; slowCount -= 1; announceSlow(); }
  };
}

/** Sent when the server says the session still owes the second sign-in step. */
export const SECOND_STEP_EVENT = 'app:second-step';
let secondStepAnnouncedAt = 0;

/**
 * The server can start asking for the second step while the app is open (a
 * PIN was set on another device). Whichever request finds out says so here,
 * and the app then shows that screen; once is enough for a burst of requests.
 */
function announceSecondStep() {
  if (typeof window === 'undefined' || Date.now() - secondStepAnnouncedAt < 2000) return;
  secondStepAnnouncedAt = Date.now();
  window.dispatchEvent(new Event(SECOND_STEP_EVENT));
}

/**
 * fetch() wrapper shared by the epics and any component that talks to the
 * API directly: JSON in/out, attaches the per-tab unlock grant, surfaces the
 * server's X-Privacy-Mode, 401 → Error{status:401, secondStep, signedOut}, other non-2xx → Error
 * with the server message. Resolves to { body, mode }.
 */
export async function apiFetch(url, options = {}) {
  const token = getUnlockToken();
  const done = watchSlow();
  let res;
  try {
    res = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'X-Unlock': token } : {}),
        ...(options.headers || {}),
      },
    });
  } finally {
    done();
  }
  let body = null;
  try { body = await res.json(); } catch { /* empty body */ }
  const mode = res.headers.get('X-Privacy-Mode') || null;
  if (res.status === 401) {
    const e = new Error(body?.error || '401');
    e.status = 401;
    e.auth = url.startsWith('/api/privacy');
    // The session is fine but still owes the second sign-in step
    e.secondStep = !!body?.secondStep;
    // There is no session any more (as opposed to a wrong PIN, which is a 401 too)
    e.signedOut = !!body?.signedOut;
    if (e.secondStep) announceSecondStep();
    throw e;
  }
  if (!res.ok) { const e = new Error(body?.error || `Request failed (${res.status})`); e.status = res.status; e.mode = mode; e.retryAt = body?.retryAt || null; e.problems = Array.isArray(body?.problems) ? body.problems : null; throw e; }
  return { body, mode };
}
