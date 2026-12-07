import React, { useEffect, useState } from 'react';
import { Card, Button, Input, Alert } from 'antd';
import { ScanOutlined } from '@ant-design/icons';
import { apiFetch } from '../lib/apiClient';
import { passkeysSupported, passkeysRemembered, confirmSignInWithPasskey, passkeyErrorText } from '../lib/passkeyClient';

/**
 * The second sign-in step. GitHub sign-in has succeeded, and the account has
 * an unlock PIN, so the server serves nothing until the same person gives the
 * PIN or answers with a registered fingerprint, face or screen lock.
 *
 * passkey: whether a device is registered on the account (true/false), or
 *          null when the server could not tell; this browser's memory of
 *          having seen one then decides whether the button shows.
 * onDone(grant): the step was passed; grant is an unlock grant or null.
 * onSignedOut(): the session ended meanwhile (signed out elsewhere, expired).
 * onSignOut(): the person chose to sign out instead.
 */
export default function SecondStep({ username, passkey, onDone, onSignedOut, onSignOut }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(null); // 'pin' | 'passkey' | null
  const [error, setError] = useState(null);
  const [offered, setOffered] = useState(false);

  useEffect(() => {
    let live = true;
    const registered = passkey ?? passkeysRemembered();
    passkeysSupported().then(supported => { if (live) setOffered(supported && registered); });
    return () => { live = false; };
  }, [passkey]);

  const failed = (err, text) => {
    setBusy(null);
    if (err.signedOut) { onSignedOut(); return; }
    setError(text);
  };

  const pinReady = /^\d{4,8}$/.test(pin);
  const submitPin = () => {
    if (!pinReady || busy) return;
    setBusy('pin');
    setError(null);
    apiFetch('/api/auth/second-step', { method: 'POST', body: JSON.stringify({ pin }) })
      .then(({ body }) => onDone(body.grant || null))
      .catch(err => { setPin(''); failed(err, err.message); });
  };

  const usePasskey = () => {
    if (busy) return;
    setBusy('passkey');
    setError(null);
    confirmSignInWithPasskey()
      .then(body => onDone(body.grant || null))
      .catch(err => {
        // 404: no device is registered after all, so only the PIN is left
        if (err.status === 404) setOffered(false);
        failed(err, passkeyErrorText(err, 'signin'));
      });
  };

  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100dvh',
      background: 'radial-gradient(circle at top right, #1e1b4b, #0f172a 60%, #020617)',
      padding: 16, fontFamily: "'Inter', sans-serif",
    }}>
      <Card
        style={{
          width: '100%', maxWidth: 400, background: 'rgba(22, 29, 48, 0.7)', backdropFilter: 'blur(16px)',
          border: '1px solid rgba(255, 255, 255, 0.05)', borderRadius: 24, textAlign: 'center',
          padding: 'clamp(16px, 5vw, 32px) 16px', boxShadow: '0 20px 40px -15px rgba(0, 0, 0, 0.5)',
        }}
        styles={{ body: { padding: 0 } }}
      >
        <h1 style={{ color: '#ffffff', fontSize: 22, fontWeight: 800, margin: '0 0 8px 0' }}>
          One more step
        </h1>
        <p style={{ color: '#9ca3af', fontSize: 14, lineHeight: 1.6, margin: '0 0 20px 0' }}>
          Signed in with GitHub{username ? <> as <b style={{ color: '#e5e7eb' }}>{username}</b></> : null}.
          {offered
            ? ' To open the app, use this device’s fingerprint, face or screen lock, or enter your PIN.'
            : ' To open the app, enter your PIN.'}
        </p>

        {error && <Alert type="warning" showIcon style={{ marginBottom: 12, textAlign: 'left' }} title={error} />}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {offered && (
            <Button type="primary" size="large" block icon={<ScanOutlined />} onClick={usePasskey} loading={busy === 'passkey'} disabled={busy === 'pin'}>
              Use fingerprint, face or screen lock
            </Button>
          )}
          <Input.Password
            autoFocus={!offered}
            size="large"
            placeholder={offered ? 'Or enter your PIN' : 'Enter your PIN'}
            aria-label="PIN"
            value={pin}
            inputMode="numeric"
            maxLength={8}
            onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
            onPressEnter={submitPin}
            disabled={!!busy}
          />
          <Button type={offered ? 'default' : 'primary'} size="large" block onClick={submitPin} loading={busy === 'pin'} disabled={!pinReady || busy === 'passkey'}>
            Continue
          </Button>
        </div>

        <div style={{ marginTop: 20, fontSize: 12, color: '#6b7280' }}>
          Not you? <Button type="link" size="small" style={{ padding: 0, fontSize: 12 }} onClick={onSignOut}>Sign out</Button>
        </div>
      </Card>
    </div>
  );
}
