// Helpers for unlocking with a passkey (a fingerprint, a face or the screen
// lock, through the browser's WebAuthn API). No dependencies, so they run on
// the server, in the browser and under node:test.

/**
 * The site a passkey belongs to, from the app's public address:
 *   { origin: 'https://example.com', rpID: 'example.com' }
 * A passkey only works on the address it was created for. null when the
 * address is not a usable web address.
 */
export function relyingParty(baseUrl) {
  let url;
  try { url = new URL(String(baseUrl)); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!url.hostname) return null;
  return { origin: url.origin, rpID: url.hostname };
}

function decodeBase64Url(text) {
  const b64 = String(text).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, ch => ch.charCodeAt(0)));
}

/**
 * The challenge a browser's answer says it signed (from its clientDataJSON),
 * or null when the answer is not shaped like one. Only used to look the
 * challenge up; the signature over it is checked separately.
 */
export function challengeOf(response) {
  try {
    const data = JSON.parse(decodeBase64Url(response.response.clientDataJSON));
    return typeof data.challenge === 'string' && data.challenge.length >= 16 && data.challenge.length <= 200 ? data.challenge : null;
  } catch {
    return null;
  }
}

/** True for an object shaped like what the browser returns for a passkey. */
export function looksLikePasskeyResponse(response) {
  return !!response && typeof response === 'object'
    && typeof response.id === 'string' && response.id.length > 0 && response.id.length <= 1400
    && !!response.response && typeof response.response === 'object'
    && typeof response.response.clientDataJSON === 'string';
}

/** A name for the list in Settings, trimmed to what the column holds. '' when nothing usable was given. */
export function cleanPasskeyName(name) {
  return typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
}

/** "Chrome on Windows", "Safari on iPhone": a default name for the device being registered. */
export function describeDevice(userAgent) {
  const ua = String(userAgent || '');
  const os = /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac'
    : /CrOS/.test(ua) ? 'Chromebook'
    : /Linux/.test(ua) ? 'Linux'
    : '';
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge'
    : /SamsungBrowser\//.test(ua) ? 'Samsung Internet'
    : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari'
    : '';
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || 'This device';
}
