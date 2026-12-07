import React, { useEffect, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { App, Card, Input, Button, Alert, Popconfirm, Spin, Tag } from 'antd';
import { BellOutlined, DeleteOutlined, SendOutlined } from '@ant-design/icons';
import { selectCan, setUnlockPromptOpen } from '../../expenses/expensesSlice';
import { pushSupport, pushPermission, listPushDevices, thisDeviceFingerprint, enablePush, removePushDevice, sendTestPush } from '../../../lib/pushClient';
import { describeDevice } from '../../../utils/passkey.mjs';

const day = (value) => new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** { list, mine } or { error }; never rejects */
const load = () => Promise.all([listPushDevices(), thisDeviceFingerprint()])
  .then(([list, mine]) => ({ list, mine }))
  .catch(err => ({ error: err.message || 'The list could not be loaded.' }));

/**
 * Devices that get a notification when something needs attention: a card bill
 * nearly due, a yearly payment coming up, a budget nearly or fully used,
 * entries still unpaid late in the month. Turning it on, removing a device
 * and sending a test need an unlocked tab, like the other account settings.
 */
export default function PushCard() {
  const dispatch = useDispatch();
  const { message } = App.useApp();
  const can = useSelector(selectCan);

  const [state, setState] = useState(null);
  const [support, setSupport] = useState(null);
  const [permission, setPermission] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    let live = true;
    // Read in an effect: the answers exist only in the browser
    const first = setTimeout(() => { if (live) { setSupport(pushSupport()); setPermission(pushPermission()); } }, 0);
    load().then(result => { if (live) setState(result); });
    return () => { live = false; clearTimeout(first); };
  }, []);

  const suggested = typeof navigator === 'undefined' ? 'This device' : describeDevice(navigator.userAgent);
  const needUnlock = () => dispatch(setUnlockPromptOpen(true));
  const refused = (err, fallback) => {
    if (err.status === 423) needUnlock();
    message.error(err.message || fallback);
  };

  const list = state?.list;
  const devices = list?.subscriptions || [];
  const mine = state?.mine || null;
  const onHere = !!mine && devices.some(d => d.fingerprint === mine);

  const turnOn = () => {
    if (!can.settings) { needUnlock(); return; }
    setBusy('on');
    // No await before this call: the permission question must come straight from the click
    enablePush(list.publicKey, name.trim() || suggested)
      .then(saved => {
        message.success(`Reminders are on for ${saved.name}`);
        setName('');
        return load().then(setState);
      })
      .catch(err => {
        if (err.code === 'denied') message.warning('Notifications were not allowed, so reminders stay off for this device.');
        else refused(err, 'Reminders could not be turned on.');
      })
      .finally(() => { setPermission(pushPermission()); setBusy(null); });
  };

  const remove = (device) => {
    if (!can.settings) { needUnlock(); return; }
    removePushDevice(device.id, { thisDevice: device.fingerprint === mine })
      .then(() => { message.success(`${device.name} removed`); return load().then(setState); })
      .catch(err => refused(err, 'That could not be removed.'));
  };

  const test = () => {
    if (!can.settings) { needUnlock(); return; }
    setBusy('test');
    sendTestPush()
      .then(result => {
        if (result.sent > 0) message.success(`Test sent to ${result.sent} device${result.sent === 1 ? '' : 's'}. It should arrive within a minute.`);
        if (result.removed > 0) message.info(`${result.removed} device${result.removed === 1 ? ' was' : 's were'} taken off the list: the browser there no longer accepts notifications.`, 8);
        if (result.failed > 0) message.warning(`${result.failed} device${result.failed === 1 ? '' : 's'} could not be reached just now.`);
        return load().then(setState);
      })
      .catch(err => refused(err, 'The test could not be sent.'))
      .finally(() => setBusy(null));
  };

  const ready = !!list?.available && !!list?.configured;
  const blocked = support === 'needs-install' ? 'On an iPhone or iPad, add this app to the Home Screen first (Share, then Add to Home Screen) and open it from there. Notifications do not reach a browser tab on these devices.'
    : support === 'unsupported' ? 'This browser cannot receive notifications.'
    : permission === 'denied' ? 'Notifications are blocked for this site in the browser’s settings. Allow them there, then reload this page.'
    : null;

  return (
    <Card title="🔔 Reminders on your devices" className="bg-dark-card border-dark-border text-white shadow-xl">
      <div className="flex flex-col gap-3">
        <div className="text-xs text-gray-400">
          A notification when a card bill is nearly due, a yearly payment is coming up, a category is close to or over its
          budget, or entries are still unpaid late in the month. Checked once a day, and each thing is announced once.
          A notification never shows an amount, and shows no names either while category names are masked.
        </div>

        {!state && <div style={{ textAlign: 'center', padding: 12 }}><Spin size="small" /></div>}
        {state?.error && <Alert type="error" showIcon title={state.error} />}
        {list && !list.available && (
          <Alert
            type="info" showIcon
            title="This needs a database update that has not been applied yet"
            description="Run node scripts/migrate-to-sql.js (migration 014)."
          />
        )}
        {list?.available && !list.configured && (
          <Alert
            type="info" showIcon
            title="Reminders are not set up on the server yet"
            description="The server needs its notification keys (VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY). The README says how to create them."
          />
        )}

        {list?.available && devices.length === 0 && <div className="text-sm text-gray-400">No device gets reminders yet.</div>}
        {devices.map(d => (
          <div key={d.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderBottom: '1px solid rgba(128,128,128,0.18)' }}>
            <div style={{ minWidth: 0 }}>
              <div className="font-semibold text-sm">
                {d.name}
                {d.fingerprint === mine && <Tag style={{ marginLeft: 8 }}>this device</Tag>}
              </div>
              <div className="text-xs text-gray-400">Added {day(d.created_at)} · {d.last_sent_at ? `last notified ${day(d.last_sent_at)}` : 'nothing sent yet'}</div>
            </div>
            <Popconfirm
              title={`Stop reminders on ${d.name}?`}
              okText="Remove" okButtonProps={{ danger: true }} onConfirm={() => remove(d)} disabled={!can.settings}
            >
              <Button size="small" danger type="text" icon={<DeleteOutlined />} aria-label={`Remove ${d.name}`} onClick={!can.settings ? needUnlock : undefined} />
            </Popconfirm>
          </div>
        ))}

        {ready && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {!onHere && (
              <>
                <Input
                  value={name} onChange={e => setName(e.target.value)} maxLength={100} placeholder={suggested}
                  aria-label="Name for this device in the reminders list" style={{ flex: '1 1 200px', maxWidth: 280 }} disabled={!!blocked || busy === 'on'}
                />
                <Button icon={<BellOutlined />} onClick={turnOn} loading={busy === 'on'} disabled={!!blocked || support === null}>Turn on for this device</Button>
              </>
            )}
            {devices.length > 0 && <Button icon={<SendOutlined />} onClick={test} loading={busy === 'test'}>Send a test</Button>}
          </div>
        )}
        {ready && !onHere && blocked && <div className="text-xs text-gray-400">{blocked}</div>}
        {busy === 'on' && <div className="text-xs text-gray-400">Waiting for the browser. The first time on a device this can take up to a minute.</div>}

        <div className="text-xs text-gray-400">
          A notification can be read on a locked screen, so only turn this on for devices that are yours alone.
          Each device is turned on by itself, and removing it here stops its reminders.
        </div>
      </div>
    </Card>
  );
}
