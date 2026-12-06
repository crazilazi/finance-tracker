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

/** The devices registered on the account: { available, passkeys }. */
export async function listPasskeys() {
  return (await apiFetch('/api/privacy/passkeys')).body;
}

/** Registers the device in hand. Resolves to { id, name }. */
export async function registerThisDevice(name) {
  const { startRegistration } = await lib();
  const { body: optionsJSON } = await apiFetch('/api/privacy/passkeys/register-options', { method: 'POST' });
  const response = await startRegistration({ optionsJSON });
  return (await apiFetch('/api/privacy/passkeys/register', { method: 'POST', body: JSON.stringify({ response, name }) })).body;
}

/** Asks the device and trades its answer for an unlock grant: { token, expiresAt }. */
export async function unlockWithPasskey() {
  const { startAuthentication } = await lib();
  const { body: optionsJSON } = await apiFetch('/api/privacy/passkeys/unlock-options', { method: 'POST' });
  const response = await startAuthentication({ optionsJSON });
  return (await apiFetch('/api/privacy/passkeys/unlock', { method: 'POST', body: JSON.stringify({ response }) })).body;
}

export async function removePasskey(id) {
  return (await apiFetch(`/api/privacy/passkeys/${id}`, { method: 'DELETE' })).body;
}

/** A sentence for the person, from whatever the browser or the server said. */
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
  return action === 'register' ? 'This device could not be registered.' : 'That did not unlock. Use your PIN instead.';
}
