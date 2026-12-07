import React, { useRef, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { App, Modal, Button, Alert, Input, Checkbox } from 'antd';
import { UploadOutlined } from '@ant-design/icons';
import { selectCan, setUnlockPromptOpen } from '../../expenses/expensesSlice';
import { apiFetch } from '../../../lib/apiClient';
import { validateBackup, backupFileName } from '../../../utils/backupFormat.mjs';

// The server reads up to 12 MB; the file is sent inside a small wrapper
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const CONFIRM_WORD = 'restore';

const ROWS = [
  ['categories', 'Categories'],
  ['expenses', 'Entries'],
  ['expenseTotal', 'Total of all entries'],
  ['archivedExpenses', 'Archived entries'],
  ['budgetSteps', 'Budget history rows'],
  ['goals', 'Goals'],
  ['loans', 'Loans'],
  ['prepayments', 'Loan prepayments'],
  ['rateChanges', 'Loan rate changes'],
  ['netWorthAccounts', 'Net worth accounts'],
  ['netWorthBalances', 'Net worth balances'],
  ['importRules', 'Import rules'],
];

const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const show = (key, counts) => (key === 'expenseTotal' ? inr(counts[key]) : Number(counts[key] || 0).toLocaleString('en-IN'));
const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'an unknown date' : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

function saveAsFile(backup) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = backupFileName(backup.exportedAt);
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * Restores a backup file into the account, from Settings. Choosing a file only
 * checks it: the server tries the whole restore without keeping it and says
 * what the file and the account hold. Nothing changes until the dialog is
 * confirmed by typing the word. Needs an unlocked tab.
 */
export default function RestoreBackup() {
  const dispatch = useDispatch();
  const { message } = App.useApp();
  const can = useSelector(selectCan);
  const input = useRef(null);

  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState(null);   // { title, list } shown under the button
  const [plan, setPlan] = useState(null);         // { doc, name, file, account } once the check passed
  const [typed, setTyped] = useState('');
  const [saveFirst, setSaveFirst] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);

  const pick = () => {
    if (!can.settings) { dispatch(setUnlockPromptOpen(true)); return; }
    setProblem(null);
    input.current?.click();
  };

  const chosen = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';   // choosing the same file again must fire again
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { setProblem({ title: `${file.name} is larger than 10 MB, which is more than this page restores. Use node scripts/restore-backup.js for it.` }); return; }

    let doc;
    try { doc = JSON.parse(await file.text()); } catch { setProblem({ title: `${file.name} is not a backup: it could not be read as JSON.` }); return; }
    const { errors } = validateBackup(doc);
    if (errors.length) { setProblem({ title: `${file.name} cannot be restored.`, list: errors }); return; }

    setChecking(true);
    try {
      const { body } = await apiFetch('/api/backup/restore', { method: 'POST', body: JSON.stringify({ backup: doc, apply: false }) });
      setTyped(''); setSaveFirst(true); setFailure(null);
      setPlan({ doc, name: file.name, file: body.file, account: body.account });
    } catch (err) {
      if (err.status === 423) dispatch(setUnlockPromptOpen(true));
      setProblem({ title: `${file.name} cannot be restored.`, list: err.problems || [err.message] });
    } finally {
      setChecking(false);
    }
  };

  const close = () => { if (!busy) setPlan(null); };

  const restore = async () => {
    setBusy(true); setFailure(null);
    try {
      if (plan.account.occupied && saveFirst) {
        // A copy of what is about to be deleted, saved before anything is changed
        try { saveAsFile((await apiFetch('/api/backup')).body); }
        catch (err) { throw new Error(`The account's current data could not be saved first, so nothing was changed. ${err.message}`); }
      }
      await apiFetch('/api/backup/restore', { method: 'POST', body: JSON.stringify({ backup: plan.doc, apply: true, replace: plan.account.occupied }) });
      message.success('Backup restored. Loading it…');
      // Every screen holds what it loaded before; start again from the server
      setTimeout(() => window.location.reload(), 1200);
    } catch (err) {
      if (err.status === 423) dispatch(setUnlockPromptOpen(true));
      setFailure(err.message || 'The backup could not be restored. Nothing was changed.');
      setBusy(false);
    }
  };

  const occupied = !!plan?.account.occupied;
  const otherAccount = plan && plan.file.username && plan.file.username !== plan.account.username;

  return (
    <>
      <input ref={input} type="file" accept="application/json,.json" onChange={chosen} style={{ display: 'none' }} aria-label="Backup file to restore" />
      <Button icon={<UploadOutlined />} onClick={pick} loading={checking}>Restore from a backup</Button>
      {problem && (
        <Alert
          type="error" showIcon closable onClose={() => setProblem(null)} style={{ flexBasis: '100%' }}
          title={problem.title}
          description={problem.list?.length ? <ul className="list-disc pl-5 m-0">{problem.list.map((line, i) => <li key={i}>{line}</li>)}</ul> : null}
        />
      )}

      <Modal
        open={!!plan} onCancel={close} title="Restore from a backup" className="dark-modal" mask={{ closable: false }} closable={!busy} keyboard={!busy}
        footer={[
          <Button key="cancel" onClick={close} disabled={busy}>Cancel</Button>,
          <Button key="ok" type="primary" danger={occupied} loading={busy} disabled={typed.trim().toLowerCase() !== CONFIRM_WORD} onClick={restore}>
            {occupied ? 'Delete and restore' : 'Restore'}
          </Button>,
        ]}
      >
        {plan && (
          <div className="flex flex-col gap-3">
            <div className="text-sm text-gray-300">
              <b>{plan.name}</b>: backup of {plan.file.username || 'an unnamed account'}, made {when(plan.file.exportedAt)}.
              The file was checked and a trial restore succeeded. Nothing has been changed yet.
            </div>

            {otherAccount && (
              <Alert type="warning" showIcon title={`This backup was made from another account (${plan.file.username}). It would be restored into yours (${plan.account.username}).`} />
            )}

            <table className="text-sm" style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr className="text-xs text-gray-400">
                  <th style={{ textAlign: 'left', padding: '4px 0' }}></th>
                  <th style={{ textAlign: 'right', padding: '4px 8px' }}>In the file</th>
                  <th style={{ textAlign: 'right', padding: '4px 0' }}>In your account now</th>
                </tr>
              </thead>
              <tbody>
                {ROWS.filter(([key]) => plan.file.counts[key] || plan.account.counts[key]).map(([key, label]) => (
                  <tr key={key} style={{ borderTop: '1px solid rgba(128,128,128,0.18)' }}>
                    <td style={{ padding: '4px 0' }}>{label}</td>
                    <td style={{ textAlign: 'right', padding: '4px 8px' }}>{show(key, plan.file.counts)}</td>
                    <td style={{ textAlign: 'right', padding: '4px 0' }}>{show(key, plan.account.counts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {occupied ? (
              <Alert
                type="error" showIcon
                title="Everything in your account now will be deleted"
                description="The account will then hold exactly what is in the file. Anything entered after the backup was made is lost, and this page cannot undo it."
              />
            ) : (
              <Alert type="info" showIcon title="Your account has no data yet, so nothing is deleted." />
            )}

            {occupied && (
              <Checkbox checked={saveFirst} onChange={e => setSaveFirst(e.target.checked)} disabled={busy}>
                First download a backup of what is in the account now
              </Checkbox>
            )}

            <div className="text-xs text-gray-400">
              The privacy settings in the file replace the current ones. Your PIN, signed-in devices, fingerprint registrations and reminder devices stay as they are.
            </div>

            <Input
              value={typed} onChange={e => setTyped(e.target.value)} onPressEnter={() => { if (typed.trim().toLowerCase() === CONFIRM_WORD && !busy) restore(); }}
              placeholder={`Type ${CONFIRM_WORD} to confirm`} aria-label={`Type ${CONFIRM_WORD} to confirm`} disabled={busy} autoComplete="off"
            />
            {failure && <Alert type="error" showIcon title={failure} />}
          </div>
        )}
      </Modal>
    </>
  );
}
