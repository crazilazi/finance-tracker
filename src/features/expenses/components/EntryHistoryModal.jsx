import React, { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { Modal, Tag, Spin, Alert } from 'antd';
import { apiFetch } from '../../../lib/apiClient';
import { describeHistory, changeText } from '../../../utils/entryHistory.mjs';
import { formatMonthLabel } from '../../../utils/exportExpenses';
import { labelsFor, formatPaidDate } from '../../../utils/paidLabel';
import { DARK } from '../../../components/ThemeProvider';

const KIND = {
  created: { label: 'Created', color: 'green' },
  changed: { label: 'Changed', color: 'blue' },
  deleted: { label: 'Deleted', color: 'red' },
  restored: { label: 'Restored', color: 'gold' },
};

const formatINR = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
const FORMAT = { amount: formatINR, month: formatMonthLabel, date: formatPaidDate };

/** "5 Dec 2026, 08:41 pm" in the browser's time zone */
export function formatWhen(at) {
  const d = new Date(at);
  if (!at || Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** { history } or { error }; never rejects */
const loadHistory = (uuid) => apiFetch(`/api/expenses/history?uuid=${encodeURIComponent(uuid)}`)
  .then(({ body }) => ({ history: body }))
  .catch(err => ({ error: err.message || 'The history could not be loaded.' }));

/** One line with everything a version held */
function valuesLine(v) {
  const words = labelsFor(v.type);
  const paid = v.paidAt ? `${words.done} ${formatPaidDate(v.paidAt)}` : words.pending;
  return [formatMonthLabel(v.month), v.category || '(deleted category)', v.type, formatINR(v.amount), paid, v.tags ? `"${v.tags}"` : null]
    .filter(Boolean).join(' · ');
}

function HistoryBody({ uuid, c }) {
  const [state, setState] = useState(null);

  useEffect(() => {
    let live = true;
    loadHistory(uuid).then(result => { if (live) setState(result); });
    return () => { live = false; };
  }, [uuid]);

  if (!state) return <div style={{ textAlign: 'center', padding: 32 }}><Spin /></div>;
  if (state.error) return <Alert type="error" showIcon title={state.error} />;

  const { versions = [], total = 0 } = state.history;
  const events = describeHistory(versions);
  if (events.length === 0) {
    return <p style={{ color: c.TEXT_MUTED, margin: 0 }}>No changes are recorded for this entry.</p>;
  }

  return (
    <div>
      {total > versions.length && (
        <p style={{ color: c.TEXT_MUTED, marginTop: 0 }}>Showing the latest {versions.length} of {total} recorded saves.</p>
      )}
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: '60vh', overflowY: 'auto' }}>
        {events.map(event => {
          const kind = KIND[event.kind];
          const words = labelsFor(event.values.type);
          return (
            <li key={event.auditId} style={{ padding: '10px 0', borderBottom: `1px solid ${c.BORDER}` }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <Tag color={kind.color} style={{ margin: 0 }}>{kind.label}</Tag>
                <span style={{ color: c.TEXT_MUTED, fontSize: 12 }}>{formatWhen(event.at)}</span>
              </div>
              {event.kind === 'changed' && event.changes ? (
                <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: c.TEXT_BASE }}>
                  {event.changes.map(change => <li key={change.field}>{changeText(change, FORMAT, words)}</li>)}
                </ul>
              ) : (
                <div style={{ marginTop: 6, color: c.TEXT_BASE }}>
                  {valuesLine(event.values)}
                  {event.kind === 'changed' && (
                    <div style={{ color: c.TEXT_MUTED, fontSize: 12 }}>The save before this one is not in the list, so only the result is shown.</div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * Everything recorded about one entry, newest first. `entry` is
 * { uuid, category, month } or null (closed). Deleted entries work too.
 */
export default function EntryHistoryModal({ entry, onClose }) {
  const isDark = useSelector(state => state.expenses.theme) === 'dark';
  const c = isDark ? DARK : { TEXT_BASE: '#1f2937', TEXT_MUTED: '#6b7280', BORDER: '#e5e7eb' };

  return (
    <Modal
      title={entry ? `History · ${entry.category || 'Entry'} · ${formatMonthLabel(entry.month)}` : 'History'}
      open={!!entry}
      onCancel={onClose}
      footer={null}
      width={560}
      destroyOnHidden
    >
      {entry && <HistoryBody key={entry.uuid} uuid={entry.uuid} c={c} />}
    </Modal>
  );
}
