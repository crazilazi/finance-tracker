import React, { useEffect, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { App, Card, Input, Button, Alert, Popconfirm, Spin, Tag, Tooltip } from 'antd';
import { ScanOutlined, DeleteOutlined } from '@ant-design/icons';
import { selectCan, setUnlockPromptOpen } from '../../expenses/expensesSlice';
import { listPasskeys, deviceCanRegister, registerThisDevice, removePasskey, passkeyErrorText } from '../../../lib/passkeyClient';
import { describeDevice } from '../../../utils/passkey.mjs';

const day = (value) => new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** { list } or { error }; never rejects */
const load = () => listPasskeys().then(list => ({ list })).catch(err => ({ error: err.message || 'The list could not be loaded.' }));

/**
 * Devices registered to unlock with a fingerprint, a face or the screen lock
 * instead of the PIN. Adding and removing need an unlocked tab, like the
 * other privacy settings.
 */
export default function PasskeysCard() {
  const dispatch = useDispatch();
  const { message } = App.useApp();
  const can = useSelector(selectCan);
  const hasPin = useSelector(s => !!s.expenses.settings?.privacy?.hasPin);

  const [state, setState] = useState(null);
  const [canRegister, setCanRegister] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    load().then(result => { if (live) setState(result); });
    deviceCanRegister().then(ok => { if (live) setCanRegister(ok); });
    return () => { live = false; };
  }, []);

  const suggested = typeof navigator === 'undefined' ? 'This device' : describeDevice(navigator.userAgent);
  const needUnlock = () => dispatch(setUnlockPromptOpen(true));

  const add = () => {
    if (!can.settings) { needUnlock(); return; }
    setBusy(true);
    registerThisDevice(name.trim() || suggested)
      .then(saved => {
        message.success(`${saved.name} can now unlock with its fingerprint, face or screen lock`);
        if (saved.synced) message.info('Your password manager may copy this passkey to your other devices, which can then unlock too.', 8);
        setName('');
        return load().then(setState);
      })
      .catch(err => {
        if (err.status === 423) needUnlock();
        message.error(passkeyErrorText(err, 'register'));
      })
      .finally(() => setBusy(false));
  };

  const remove = (passkey) => {
    if (!can.settings) { needUnlock(); return; }
    removePasskey(passkey.id)
      .then(() => { message.success(`${passkey.name} removed`); return load().then(setState); })
      .catch(err => {
        if (err.status === 423) needUnlock();
        message.error(err.message || 'That could not be removed.');
      });
  };

  const list = state?.list;
  const passkeys = list?.passkeys || [];
  const blocked = !hasPin ? 'Set an unlock PIN above first. The PIN stays as the way in when a device is not at hand.'
    : canRegister === false ? 'This browser cannot use a fingerprint reader, face unlock or screen lock on this device.'
    : null;

  return (
    <Card title="👆 Fingerprint or face unlock" className="bg-dark-card border-dark-border text-white shadow-xl">
      <div className="flex flex-col gap-3">
        <div className="text-xs text-gray-400">
          Unlock with this device&apos;s fingerprint reader, face unlock or screen lock instead of typing the PIN.
          The PIN keeps working everywhere, and is the way in on a device that is not listed here.
        </div>

        {!state && <div style={{ textAlign: 'center', padding: 12 }}><Spin size="small" /></div>}
        {state?.error && <Alert type="error" showIcon title={state.error} />}
        {list && !list.available && (
          <Alert
            type="info" showIcon
            title="This needs a database update that has not been applied yet"
            description="Run node scripts/migrate-to-sql.js (migration 013). Unlocking with the PIN is not affected."
          />
        )}

        {list?.available && passkeys.length === 0 && <div className="text-sm text-gray-400">No device is registered yet.</div>}
        {passkeys.map(p => (
          <div key={p.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderBottom: '1px solid rgba(128,128,128,0.18)' }}>
            <div style={{ minWidth: 0 }}>
              <div className="font-semibold text-sm">
                {p.name}
                {p.synced && (
                  <Tooltip title="This device said its password manager (iCloud Keychain or Google Password Manager, for example) may copy the passkey to your other devices. Those devices can then unlock with it too.">
                    <Tag style={{ marginLeft: 8 }}>shared with your other devices</Tag>
                  </Tooltip>
                )}
              </div>
              <div className="text-xs text-gray-400">Added {day(p.created_at)} · {p.last_used_at ? `last used ${day(p.last_used_at)}` : 'not used yet'}</div>
            </div>
            <Popconfirm
              title={`Remove ${p.name}?`}
              description="It will no longer unlock with its fingerprint, face or screen lock. The PIN still works."
              okText="Remove" okButtonProps={{ danger: true }} onConfirm={() => remove(p)} disabled={!can.settings}
            >
              <Button size="small" danger type="text" icon={<DeleteOutlined />} aria-label={`Remove ${p.name}`} onClick={!can.settings ? needUnlock : undefined} />
            </Popconfirm>
          </div>
        ))}

        {list?.available && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Input
              value={name} onChange={e => setName(e.target.value)} maxLength={100} placeholder={suggested}
              aria-label="Name for this device" style={{ flex: '1 1 200px', maxWidth: 280 }} disabled={!!blocked || busy}
            />
            <Button icon={<ScanOutlined />} onClick={add} loading={busy} disabled={!!blocked}>Add this device</Button>
          </div>
        )}
        {list?.available && blocked && <div className="text-xs text-gray-400">{blocked}</div>}

        <div className="text-xs text-gray-400">
          Anyone who can get past this device&apos;s screen lock can unlock with it, so only add devices that are yours alone.
          A registration works for this site address only and is not part of a backup. Phones and browsers often keep it in a
          password manager (iCloud Keychain, Google Password Manager) that copies it to your other devices; those are marked above.
        </div>
      </div>
    </Card>
  );
}
