import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { getBaseUrl } from './auth';
import { relyingParty } from '../utils/passkey.mjs';

/**
 * Unlocking with a passkey: the device proves, with a fingerprint, a face or
 * its screen lock, that its owner is present, by signing a random challenge
 * with a key that never leaves it. Built on the browser's WebAuthn API; the
 * checks themselves are done by @simplewebauthn/server.
 *
 * What is always required:
 *   - user verification (the fingerprint, face or screen lock was really asked for),
 *   - the challenge this server issued, once, within CHALLENGE_TTL_SECONDS,
 *   - the app's own address as origin, so an answer made for another site is refused.
 */

const RP_NAME = 'Finance Tracker';
export const CHALLENGE_TTL_SECONDS = 300;
export const MAX_PASSKEYS = 10;

// ES256 and RS256: what phones, Macs and Windows Hello produce. The list is
// fixed so registration and verification always agree on it.
const ALGORITHMS = [-7, -257];
const TIMEOUT_MS = 120000;

/** { origin, rpID } for this request. APP_BASE_URL when set, else the address the request came to. */
export function relyingPartyOf(req) {
  const rp = relyingParty(getBaseUrl(req));
  if (!rp) throw new Error('The app address could not be worked out; set APP_BASE_URL.');
  return rp;
}

/** Options for navigator.credentials.create(), to register this device for a user. */
export function registrationOptions(rp, user, existing) {
  return generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: rp.rpID,
    userName: user.username || 'Finance Tracker',
    // The same handle on every device of this user, so registering a device
    // twice replaces its passkey instead of piling up copies
    userID: new Uint8Array(Buffer.from(String(user.user_id).toLowerCase(), 'utf8')),
    attestationType: 'none',
    timeout: TIMEOUT_MS,
    excludeCredentials: existing.map(c => ({ id: c.credentialId, transports: c.transports })),
    authenticatorSelection: {
      // The device in hand, not a phone scanned by QR code or a USB key
      authenticatorAttachment: 'platform',
      residentKey: 'discouraged',
      userVerification: 'required',
    },
    supportedAlgorithmIDs: ALGORITHMS,
  });
}

/**
 * Resolves to { credentialId, publicKey (Buffer), counter, transports, synced } or throws.
 * synced: the device reported the passkey as one its password manager may copy
 * to the owner's other devices ("multiDevice"), so they can unlock with it too.
 */
export async function verifyRegistration(rp, response, challenge) {
  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.rpID,
    requireUserVerification: true,
    supportedAlgorithmIDs: ALGORITHMS,
  });
  if (!result.verified || !result.registrationInfo) throw new Error('Registration was not verified.');
  const { credential, credentialDeviceType } = result.registrationInfo;
  return {
    credentialId: credential.id,
    publicKey: Buffer.from(credential.publicKey),
    counter: credential.counter || 0,
    transports: (credential.transports || []).join(',').slice(0, 255),
    synced: credentialDeviceType === 'multiDevice',
  };
}

/** Options for navigator.credentials.get(), limited to the user's registered devices. */
export function unlockOptions(rp, credentials) {
  return generateAuthenticationOptions({
    rpID: rp.rpID,
    timeout: TIMEOUT_MS,
    userVerification: 'required',
    allowCredentials: credentials.map(c => ({ id: c.credentialId, transports: c.transports })),
  });
}

/** Resolves to the device's new signature counter, or throws when the answer does not check out. */
export async function verifyUnlock(rp, response, challenge, credential) {
  const result = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.rpID,
    requireUserVerification: true,
    credential: {
      id: credential.credentialId,
      publicKey: new Uint8Array(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports,
    },
  });
  if (!result.verified) throw new Error('The answer was not verified.');
  return result.authenticationInfo.newCounter;
}
