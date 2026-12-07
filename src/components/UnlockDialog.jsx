import React, { useEffect, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { Modal, Input, Button, Alert } from 'antd';
import { UnlockOutlined, ScanOutlined } from '@ant-design/icons';
import { setUnlockPromptOpen, setCurrentPage } from '../features/expenses/expensesSlice';
import { passkeysSupported, passkeysRemembered, listPasskeys, unlockWithPasskey, passkeyErrorText } from '../lib/passkeyClient';

const minutesLeft = (retryAt, now) => Math.max(1, Math.ceil((retryAt - now) / 60000));

/**
 * Asks for confirmation (and the PIN when one is set) before requesting a
 * server-issued unlock grant for this tab. When a PIN is set and a device is
 * registered for it, a fingerprint, face or screen lock can stand in for the PIN.
 */
export default function UnlockDialog() {
  const dispatch = useDispatch();
  const open = useSelector(s => s.expenses.unlockPromptOpen);
  const privacy = useSelector(s => s.expenses.privacy);
  const settings = useSelector(s => s.expenses.settings);
  const unlockError = useSelector(s => s.expenses.unlockError);
  const [pin, setPin] = useState('');
  const [now, setNow] = useState(() => Date.now());

  const p = settings?.privacy || {};
  const minutes = p.unlockMinutes ?? 15;
  const hasPin = !!p.hasPin;
  const disabled = minutes === 0;

  // Start with an empty PIN each time the dialog opens. Adjusted during
  // render (not in an effect) when `open` changes.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setPin('');
  }

  // Whether to offer the passkey button: the account has a registered device
  // and this browser can talk to one. The button shows at once when this
  // browser has seen a registered device before; the list, asked each time the
  // dialog opens, then confirms or corrects that. A list that is slow or cannot
  // be loaded (the database may be waking up) must not take the button away.
  const [passkey, setPasskey] = useState({ offered: false, busy: false, error: null });
  useEffect(() => {
    if (!open || !hasPin || disabled) return undefined;
    let live = true;
    passkeysSupported().then(supported => {
      if (!live) return;
      if (!supported) { setPasskey({ offered: false, busy: false, error: null }); return; }
      setPasskey({ offered: passkeysRemembered(), busy: false, error: null });
      listPasskeys()
        .then(list => { if (live) setPasskey(p => ({ ...p, offered: list.passkeys.length > 0 })); })
        .catch(() => { /* keep what this browser remembers */ });
    });
    return () => { live = false; };
  }, [open, hasPin, disabled]);

  const usePasskey = () => {
    setPasskey(p => ({ ...p, busy: true, error: null }));
    unlockWithPasskey()
      .then(grant => {
        setPasskey(p => ({ ...p, busy: false }));
        dispatch({ type: 'expenses/unlockGranted', payload: grant });
      })
      // 404: the last device was removed elsewhere, so stop offering the button
      .catch(err => setPasskey(p => ({ offered: p.offered && err.status !== 404, busy: false, error: passkeyErrorText(err) })));
  };

  // Clear the PIN after a failed attempt so the next guess starts empty.
  // Adjusted during render (not in an effect) when the error object changes.
  const [seenError, setSeenError] = useState(unlockError);
  if (unlockError !== seenError) {
    setSeenError(unlockError);
    if (unlockError) setPin('');
  }

  // Tick while a lockout is showing, so the countdown and button state update
  const retryAt = unlockError?.retryAt || null;
  useEffect(() => {
    if (!open || !retryAt) return undefined;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 15000);
    return () => { clearTimeout(first); clearInterval(id); };
  }, [open, retryAt]);
  const lockedOut = !!retryAt && retryAt > now;
  const errorText = retryAt
    ? (lockedOut ? `Too many incorrect PINs. Try again in ${minutesLeft(retryAt, now)} minute${minutesLeft(retryAt, now) === 1 ? '' : 's'}.` : null)
    : unlockError?.text || null;

  const close = () => dispatch(setUnlockPromptOpen(false));
  const submit = () => {
    if (disabled || lockedOut) return;
    if (hasPin && !/^\d{4,8}$/.test(pin)) return;
    dispatch({ type: 'expenses/unlock', payload: { pin: hasPin ? pin : undefined } });
  };

  const what = privacy.mode === 'demo' ? 'Demo data is showing.' : 'Amounts are hidden.';

  return (
    <Modal
      open={open}
      onCancel={close}
      title={<span><UnlockOutlined /> Unlock real data</span>}
      className="dark-modal"
      footer={[
        <Button key="cancel" onClick={close}>Cancel</Button>,
        <Button key="ok" type="primary" onClick={submit} disabled={disabled || lockedOut || (hasPin && !/^\d{4,8}$/.test(pin))}>
          Unlock for {minutes} min
        </Button>,
      ]}
    >
      <p className="text-sm text-gray-300">
        {what} Unlocking shows your real amounts <b>in this tab only</b>, for {minutes} minutes of activity.
        A page refresh keeps it; other tabs stay locked and this tab re-locks automatically when the time is up or you click the lock.
      </p>
      {disabled && (
        <Alert
          type="warning" showIcon style={{ marginTop: 8 }}
          title="Unlocking is turned off in your settings."
          action={<Button size="small" onClick={() => { close(); dispatch(setCurrentPage('settings')); }}>Settings</Button>}
        />
      )}
      {errorText && (
        <Alert type={lockedOut ? 'warning' : 'error'} showIcon style={{ marginTop: 8 }} title={errorText} />
      )}
      {passkey.error && (
        <Alert type="warning" showIcon style={{ marginTop: 8 }} title={passkey.error} />
      )}
      {hasPin && !disabled && passkey.offered && (
        <Button block icon={<ScanOutlined />} onClick={usePasskey} loading={passkey.busy} style={{ marginTop: 12 }}>
          Use fingerprint, face or screen lock
        </Button>
      )}
      {hasPin && !disabled && (
        <Input.Password
          autoFocus
          placeholder={passkey.offered ? 'Or enter your PIN' : 'Enter your PIN'}
          value={pin}
          inputMode="numeric"
          maxLength={8}
          onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
          onPressEnter={submit}
          disabled={lockedOut}
          style={{ marginTop: 12 }}
        />
      )}
    </Modal>
  );
}
