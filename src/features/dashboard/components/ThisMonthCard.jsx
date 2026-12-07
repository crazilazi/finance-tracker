import React, { useMemo, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { Card, Button, InputNumber, Progress, Tag, Collapse, Spin, Tooltip, Popconfirm } from 'antd';
import { LeftOutlined, RightOutlined, CheckCircleFilled, PlusOutlined, ThunderboltOutlined, SettingOutlined, CheckOutlined } from '@ant-design/icons';
import { setSummaryMonth, setCurrentPage, selectCan, setUnlockPromptOpen } from '../../expenses/expensesSlice';
import PaidTag from '../../../components/ui/PaidTag';
import { formatPaidDate } from '../../../utils/paidLabel';

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function labelFor(month, short = false) {
  if (!month) return '';
  const [y, m] = month.split('-');
  return `${(short ? SHORT : MONTHS)[parseInt(m, 10) - 1]} ${y}`;
}

function shift(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

const TYPE_COLORS = { Expense: 'red', EMI: 'blue', Saving: 'green', Income: 'cyan' };

/**
 * "This month" checklist. Shows which usual categories are recorded for the
 * selected month, lets the user add the missing ones with a pre-filled amount,
 * or fill them all in one click. Recorded entries carry a one-tap paid /
 * pending toggle, pending first, with "Mark all paid" for the month.
 *
 * compact: single-line banner (used above the Data Table); hidden when nothing is missing.
 */
export default function ThisMonthCard({ compact = false }) {
  const dispatch = useDispatch();
  const summary = useSelector(s => s.expenses.summary);
  const loading = useSelector(s => s.expenses.summaryLoading);
  const month = useSelector(s => s.expenses.summaryMonth);
  const hideAmounts = useSelector(s => s.expenses.hideAmounts);
  const [drafts, setDrafts] = useState({});
  const can = useSelector(selectCan);

  const fmt = (n) => hideAmounts ? '₹•••••' : '₹' + Math.round(n || 0).toLocaleString('en-IN');

  // Fresh suggested amounts whenever a new summary arrives. Adjusted during
  // render (not in an effect) when the summary object changes.
  const [seenSummary, setSeenSummary] = useState(null);
  if (summary !== seenSummary) {
    setSeenSummary(summary);
    if (summary) {
      const next = {};
      summary.items.forEach(i => { if (!i.recorded) next[i.categoryId] = i.suggestedAmount ?? null; });
      setDrafts(next);
    }
  }

  const missing = useMemo(() => (summary?.items || []).filter(i => !i.recorded), [summary]);

  // Every row recorded this month: usual categories and any others ("extras")
  const recordedRows = useMemo(() => {
    if (!summary) return [];
    const usual = summary.items.filter(i => i.recorded && i.uuid).map(i => ({
      key: i.uuid, uuid: i.uuid, category: i.category, icon: i.icon, type: i.type,
      amount: i.amount, budget: i.budget, paid: !!i.paid, paidAt: i.paidAt,
    }));
    const extras = summary.extras.map(e => ({
      key: e.uuid, uuid: e.uuid, category: e.category, icon: null, type: e.type,
      amount: e.amount, budget: null, paid: !!e.paid, paidAt: e.paidAt,
    }));
    return [...usual, ...extras];
  }, [summary]);
  const pendingRows = recordedRows.filter(r => !r.paid);
  const paidRows = recordedRows.filter(r => r.paid);

  const draftTotal = missing.reduce((s, i) => s + (Number(drafts[i.categoryId]) || 0), 0);
  const fillable = missing.filter(i => Number(drafts[i.categoryId]) > 0);

  const addOne = (item) => {
    if (!can.create) { dispatch(setUnlockPromptOpen(true)); return; }
    const amount = Number(drafts[item.categoryId]);
    if (!(amount >= 0)) return;
    dispatch({ type: 'expenses/fillMonth', payload: { month, items: [{ category: item.category, amount, type: item.type }] } });
  };

  const fillAll = () => {
    if (!can.create) { dispatch(setUnlockPromptOpen(true)); return; }
    if (fillable.length === 0) return;
    dispatch({
      type: 'expenses/fillMonth',
      payload: { month, items: fillable.map(i => ({ category: i.category, amount: Number(drafts[i.categoryId]), type: i.type })) },
    });
  };

  const openUnlock = () => dispatch(setUnlockPromptOpen(true));

  const togglePaid = (row, paid) => {
    if (!can.status) { openUnlock(); return; }
    dispatch({ type: 'expenses/setPaid', payload: { items: [{ uuid: row.uuid, paid }] } });
  };

  const markAllPaid = () => {
    if (!can.status) { openUnlock(); return; }
    if (pendingRows.length === 0) return;
    dispatch({
      type: 'expenses/setPaid',
      payload: {
        items: pendingRows.map(r => ({ uuid: r.uuid, paid: true })),
        notice: `Marked ${pendingRows.length} ${labelFor(month, true)} ${pendingRows.length === 1 ? 'entry' : 'entries'} as done · Ctrl+Z to undo`,
      },
    });
  };

  const renderRecordedRow = (row) => {
    const overBudget = row.budget && row.amount !== null && row.amount > row.budget;
    return (
      <div key={row.key} style={{
        display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10,
        background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)',
      }}>
        <span style={{ width: 22, textAlign: 'center', flexShrink: 0 }}>{row.icon || '•'}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {row.category} <Tag color={TYPE_COLORS[row.type] || 'default'} style={{ marginLeft: 4, fontSize: 10, lineHeight: '16px' }}>{row.type}</Tag>
          </div>
          <div className="text-gray-500" style={{ fontSize: 11 }}>
            <span style={{ color: overBudget ? '#f87171' : undefined }}>{fmt(row.amount)}</span>
            {row.budget ? ` of ${fmt(row.budget)} budget` : ''}
            {row.paid && row.paidAt ? ` · ${formatPaidDate(row.paidAt)}` : ''}
          </div>
        </div>
        <PaidTag type={row.type} paid={row.paid} paidAt={row.paidAt} onToggle={(p) => togglePaid(row, p)} locked={!can.status} onLocked={openUnlock} />
      </div>
    );
  };

  // ── Compact banner ────────────────────────────────────────────────────────
  if (compact) {
    if (!summary || summary.missingCount === 0) return null;
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10,
        padding: '10px 14px', marginBottom: 12, borderRadius: 12,
        background: 'rgba(99,102,241,0.08)', border: '1px solid rgba(99,102,241,0.25)',
      }}>
        <div style={{ fontSize: 13 }}>
          <b>{labelFor(month, true)}</b>: {summary.missingCount} of {summary.usualCount} usual entries still missing
          {summary.missingSuggestedTotal > 0 && <span className="text-gray-400"> · suggested {fmt(summary.missingSuggestedTotal)}</span>}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button size="small" onClick={() => dispatch(setCurrentPage('dashboard'))}>Review</Button>
          <Button size="small" type="primary" icon={<ThunderboltOutlined />} onClick={fillAll} disabled={fillable.length === 0}>
            Fill all
          </Button>
        </div>
      </div>
    );
  }

  // ── Full card ─────────────────────────────────────────────────────────────
  const pct = summary && summary.usualCount > 0 ? Math.round((summary.recordedCount / summary.usualCount) * 100) : 0;
  const complete = summary && summary.usualCount > 0 && summary.missingCount === 0;

  return (
    <Card
      className="bg-dark-card border-dark-border text-white shadow-xl"
      title={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button size="small" type="text" icon={<LeftOutlined />} onClick={() => dispatch(setSummaryMonth(shift(month, -1)))} />
            <span style={{ fontWeight: 700 }}>📅 {labelFor(month)}</span>
            <Button size="small" type="text" icon={<RightOutlined />} onClick={() => dispatch(setSummaryMonth(shift(month, 1)))} />
          </div>
          {summary && summary.usualCount > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, fontWeight: 500 }}>
              <span className="text-gray-400">{summary.recordedCount} / {summary.usualCount} usual entries</span>
              <Progress percent={pct} size="small" showInfo={false} strokeColor={complete ? '#10b981' : '#6366f1'} style={{ width: 120, margin: 0 }} />
              <span className="text-gray-400">Total {fmt(summary.monthTotal)}</span>
            </div>
          )}
          {summary && summary.recordedRows > 0 && (
            <span style={{ fontSize: 12, fontWeight: 500, color: summary.pendingCount === 0 ? '#34d399' : '#9ca3af' }}>
              {summary.pendingCount === 0 ? <CheckCircleFilled style={{ marginRight: 4 }} /> : null}
              Paid {summary.paidCount} of {summary.recordedRows}
            </span>
          )}
        </div>
      }
    >
      {!summary && loading && <div style={{ textAlign: 'center', padding: 24 }}><Spin /></div>}

      {summary && summary.usualCount === 0 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <div className="text-gray-400 text-sm">
            No usual categories yet. Categories recorded in 4 of the last 6 months appear here automatically,
            or mark any category as <b>recurring</b> to pin it.
          </div>
          <Button icon={<SettingOutlined />} onClick={() => dispatch(setCurrentPage('categories'))}>Manage categories</Button>
        </div>
      )}

      {summary && summary.usualCount > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: recordedRows.length > 0 ? 12 : 0, opacity: loading ? 0.6 : 1, transition: 'opacity 0.2s' }}>
          {complete ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: '#34d399', fontWeight: 600 }}>
              <CheckCircleFilled /> All usual entries are recorded for {labelFor(month)}.
              {summary.extras.length > 0 && <span className="text-gray-400 font-normal">+ {summary.extras.length} other entries</span>}
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span className="text-xs font-bold uppercase tracking-wider text-gray-400">Missing ({missing.length})</span>
                <Button
                  type="primary"
                  size="small"
                  icon={<ThunderboltOutlined />}
                  onClick={fillAll}
                  disabled={fillable.length === 0}
                  style={{ background: 'linear-gradient(135deg, #6366f1, #8b5cf6)', border: 'none' }}
                >
                  Fill all missing{fillable.length > 0 ? ` (${fmt(draftTotal)})` : ''}
                </Button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))', gap: 8 }}>
                {missing.map(item => (
                  <div key={item.categoryId} style={{
                    display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10,
                    background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)',
                  }}>
                    <span style={{ width: 22, textAlign: 'center', flexShrink: 0 }}>{item.icon || '•'}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {item.category} <Tag color={TYPE_COLORS[item.type] || 'default'} style={{ marginLeft: 4, fontSize: 10, lineHeight: '16px' }}>{item.type}</Tag>
                      </div>
                      <div className="text-gray-500" style={{ fontSize: 11 }}>
                        {item.lastAmount !== null ? `last ${fmt(item.lastAmount)} (${labelFor(item.lastMonth, true)})` : 'no history'}
                        {item.isRecurring && ' · recurring'}
                      </div>
                    </div>
                    <InputNumber
                      size="small"
                      min={0}
                      value={drafts[item.categoryId]}
                      onChange={v => setDrafts(d => ({ ...d, [item.categoryId]: v }))}
                      onPressEnter={() => addOne(item)}
                      style={{ width: 104 }}
                      controls={false}
                      formatter={v => (v === undefined || v === null || v === '' ? '' : `₹${Number(v).toLocaleString('en-IN')}`)}
                      parser={v => String(v).replace(/[^\d.]/g, '')}
                    />
                    <Tooltip title="Add for this month">
                      <Button size="small" type="primary" ghost icon={<PlusOutlined />} onClick={() => addOne(item)} disabled={!(Number(drafts[item.categoryId]) >= 0)} />
                    </Tooltip>
                  </div>
                ))}
              </div>
            </>
          )}

        </div>
      )}

      {summary && recordedRows.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, opacity: loading ? 0.6 : 1, transition: 'opacity 0.2s' }}>
          {pendingRows.length > 0 ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span className="text-xs font-bold uppercase tracking-wider text-gray-400">
                  To pay ({pendingRows.length})
                  {summary.pendingOutflow > 0 && <span className="font-normal normal-case tracking-normal"> · {fmt(summary.pendingOutflow)}</span>}
                </span>
                <Popconfirm
                  title={`Mark all ${pendingRows.length} as done?`}
                  description={`Every pending ${labelFor(month, true)} entry is marked paid (income as received). Ctrl+Z undoes it.`}
                  onConfirm={markAllPaid}
                  okText="Mark all"
                  cancelText="Cancel"
                  disabled={!can.status}
                >
                  <Button size="small" icon={<CheckOutlined />} onClick={!can.status ? openUnlock : undefined}>Mark all paid</Button>
                </Popconfirm>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))', gap: 8 }}>
                {pendingRows.map(renderRecordedRow)}
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#34d399', fontSize: 13, fontWeight: 600 }}>
              <CheckCircleFilled /> Everything recorded for {labelFor(month)} is paid.
            </div>
          )}

          {paidRows.length > 0 && (
            <Collapse
              size="small"
              ghost
              items={[{
                key: 'paid',
                label: <span className="text-xs text-gray-400">Paid · {paidRows.length}</span>,
                children: (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))', gap: 8 }}>
                    {paidRows.map(renderRecordedRow)}
                  </div>
                ),
              }]}
            />
          )}
        </div>
      )}
    </Card>
  );
}
