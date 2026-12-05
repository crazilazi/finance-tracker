import React, { useEffect, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { Modal, Table, Tag, Button, Spin, Alert, Tooltip, App } from 'antd';
import { HistoryOutlined, UndoOutlined } from '@ant-design/icons';
import { apiFetch } from '../../../lib/apiClient';
import { formatMonthLabel } from '../../../utils/exportExpenses';
import { setUnlockPromptOpen } from '../expensesSlice';
import { DARK } from '../../../components/ThemeProvider';
import EntryHistoryModal, { formatWhen } from './EntryHistoryModal';

const TYPE_COLORS = { Expense: 'red', EMI: 'blue', Saving: 'green', Income: 'cyan' };
const formatINR = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');

/** { list } or { error }; never rejects */
const loadDeleted = () => apiFetch('/api/expenses/deleted')
  .then(({ body }) => ({ list: body?.data || [] }))
  .catch(err => ({ error: err.message || 'Deleted entries could not be loaded.' }));

function DeletedBody({ c, isDark }) {
  const { message } = App.useApp();
  const dispatch = useDispatch();
  const [state, setState] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [historyEntry, setHistoryEntry] = useState(null);

  useEffect(() => {
    let live = true;
    loadDeleted().then(result => { if (live) setState(result); });
    return () => { live = false; };
  }, []);

  const restore = async (row) => {
    setBusyId(row.auditId);
    try {
      await apiFetch('/api/expenses/deleted', { method: 'POST', body: JSON.stringify({ auditId: row.auditId }) });
      setState(s => ({ list: (s?.list || []).filter(r => r.auditId !== row.auditId) }));
      message.success(`Restored ${row.category} · ${formatMonthLabel(row.month)}`);
      dispatch({ type: 'expenses/refreshAll' });
    } catch (err) {
      if (err.status === 423) dispatch(setUnlockPromptOpen(true));
      message.error(err.message || 'The entry could not be restored.');
      // 409: the list is out of date (already back, or the month is taken now)
      if (err.status === 409 || err.status === 404) loadDeleted().then(setState);
    } finally {
      setBusyId(null);
    }
  };

  if (!state) return <div style={{ textAlign: 'center', padding: 32 }}><Spin /></div>;
  if (state.error) return <Alert type="error" showIcon title={state.error} />;

  return (
    <div>
      <p style={{ color: c.TEXT_MUTED, marginTop: 0 }}>
        Entries you deleted, newest first. Restore puts an entry back exactly as it was, including its paid state.
        Archived years are not listed, and neither are entries whose category has since been deleted.
      </p>
      <Table
        dataSource={state.list}
        rowKey="auditId"
        size="small"
        pagination={state.list.length > 20 ? { pageSize: 20, showSizeChanger: false, className: isDark ? 'dark-pagination' : '' } : false}
        scroll={{ x: 560 }}
        className={isDark ? 'dark-table' : ''}
        locale={{ emptyText: 'No deleted entries.' }}
        columns={[
          { title: 'Deleted', dataIndex: 'at', key: 'at', render: formatWhen },
          { title: 'Month', dataIndex: 'month', key: 'month', render: formatMonthLabel },
          {
            title: 'Category', key: 'category',
            render: (_, row) => <span>{row.category} <Tag color={TYPE_COLORS[row.type] || 'default'}>{row.type}</Tag></span>,
          },
          { title: 'Amount', dataIndex: 'amount', key: 'amount', align: 'right', render: formatINR },
          {
            title: '', key: 'actions', width: 150, align: 'right',
            render: (_, row) => (
              <span style={{ display: 'inline-flex', gap: 4 }}>
                <Button
                  size="small" type="text" icon={<HistoryOutlined />}
                  aria-label={`History of ${row.category} ${formatMonthLabel(row.month)}`}
                  title="History"
                  onClick={() => setHistoryEntry({ uuid: row.uuid, category: row.category, month: row.month })}
                />
                <Tooltip title={row.occupied ? `${row.category} has an entry for ${formatMonthLabel(row.month)} again. Delete or edit that one first.` : ''}>
                  <Button
                    size="small" icon={<UndoOutlined />}
                    disabled={row.occupied || (busyId !== null && busyId !== row.auditId)}
                    loading={busyId === row.auditId}
                    onClick={() => restore(row)}
                  >
                    Restore
                  </Button>
                </Tooltip>
              </span>
            ),
          },
        ]}
      />
      <EntryHistoryModal entry={historyEntry} onClose={() => setHistoryEntry(null)} />
    </div>
  );
}

/** Deleted entries with a Restore button each. The list is read when the dialog opens. */
export default function DeletedEntriesModal({ open, onClose }) {
  const isDark = useSelector(state => state.expenses.theme) === 'dark';
  const c = isDark ? DARK : { TEXT_BASE: '#1f2937', TEXT_MUTED: '#6b7280', BORDER: '#e5e7eb' };

  return (
    <Modal title="Deleted entries" open={open} onCancel={onClose} footer={null} width={720} destroyOnHidden>
      {open && <DeletedBody c={c} isDark={isDark} />}
    </Modal>
  );
}
