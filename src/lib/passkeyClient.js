import { apiFetch } from './apiClient';

/**
 * Browser side of unlocking with a passkey (fingerprint, face or screen lock).
 * The WebAuthn helper library is loaded only when one of these is called.
 */
const lib = () => import('@simplewebauthn/browser');

/** True when this browser can use a passkey at all. */
export async function passkeysSupported() {
  try { return (await lib()).browserSupportsWebAuthn(); } catch { return false; }
}

/** True when this device has a fingerprint reader, face unlock or screen lock the browser can use. */
export async function deviceCanRegister() {
  try {
    const { browserSupportsWebAuthn, platformAuthenticatorIsAvailable } = await lib();
    return browserSupportsWebAuthn() && await platformAuthenticatorIsAvailable();
  } catch { return false; }
}

const REMEMBER_KEY = 'finance-tracker.passkey.v1';

/**
 * Whether this browser last saw a device registered on the account. The unlock
 * dialog offers the fingerprint button from this at once, without waiting for
 * the list, and keeps it when the list cannot be loaded. Only a hint for what
 * to show: the server decides whether a device may unlock.
 */
export function passkeysRemembered() {
  try { return window.localStorage.getItem(REMEMBER_KEY) === '1'; } catch { return false; }
}

function remember(count) {
  try {
    if (count > 0) window.localStorage.setItem(REMEMBER_KEY, '1');
    else window.localStorage.removeItem(REMEMBER_KEY);
  } catch { /* storage unavailable: the dialog asks the server each time */ }
}

/** The devices registered on the account: { available, passkeys }. */
export async function listPasskeys() {
  const { body } = await apiFetch('/api/privacy/passkeys');
  remember(body?.passkeys?.length || 0);
  return body;
}

/** Registers the device in hand. Resolves to { id, name }. */
export async function registerThisDevice(name) {
  const { startRegistration } = await lib();
  const { body: optionsJSON } = await apiFetch('/api/privacy/passkeys/register-options', { method: 'POST' });
  const response = await startRegistration({ optionsJSON });
  const { body } = await apiFetch('/api/privacy/passkeys/register', { method: 'POST', body: JSON.stringify({ response, name }) });
  remember(1);
  return body;
}

/** Asks the device and trades its answer for an unlock grant: { token, expiresAt }. */
export async function unlockWithPasskey() {
  const { startAuthentication } = await lib();
  const { body: optionsJSON } = await apiFetch('/api/privacy/passkeys/unlock-options', { method: 'POST' }).catch(err => {
    // 404: no device is registered any more (removed on another device)
    if (err.status === 404) remember(0);
    throw err;
  });
  const response = await startAuthentication({ optionsJSON });
  return (await apiFetch('/api/privacy/passkeys/unlock', { method: 'POST', body: JSON.stringify({ response }) })).body;
}

/**
 * The second sign-in step with this device: asks it and hands its answer to
 * the server, which marks the session as fully signed in. Resolves to
 * { success, grant }, grant being an unlock grant or null.
 */
export async function confirmSignInWithPasskey() {
  const { startAuthentication } = await lib();
  const { body: optionsJSON } = await apiFetch('/api/auth/second-step/passkey-options', { method: 'POST' });
  const response = await startAuthentication({ optionsJSON });
  return (await apiFetch('/api/auth/second-step', { method: 'POST', body: JSON.stringify({ response }) })).body;
}

export async function removePasskey(id) {
  return (await apiFetch(`/api/privacy/passkeys/${id}`, { method: 'DELETE' })).body;
}

/** A sentence for the person, from whatever the browser or the server said. action: 'unlock' | 'register' | 'signin'. */
export function passkeyErrorText(err, action = 'unlock') {
  if (err?.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') return 'This device is already registered.';
  // The browser gives one error for "cancelled", "timed out" and "no passkey for this site on this device"
  if (err?.name === 'NotAllowedError' || err?.code === 'ERROR_CEREMONY_ABORTED' || err?.name === 'AbortError') {
    return action === 'register'
      ? 'Nothing was registered: the request was cancelled or timed out.'
      : 'That was cancelled, timed out, or this device is not registered. Use your PIN instead.';
  }
  if (err?.name === 'SecurityError' || err?.code === 'ERROR_INVALID_DOMAIN' || err?.code === 'ERROR_INVALID_RP_ID') {
    return 'This address cannot be used for fingerprint or face unlock.';
  }
  if (err?.status) return err.message;
  if (action === 'register') return 'This device could not be registered.';
  return action === 'signin' ? 'That did not work. Use your PIN instead.' : 'That did not unlock. Use your PIN instead.';
}
