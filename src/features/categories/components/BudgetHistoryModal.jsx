import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { Modal, Table, Button, Spin, Alert, Popover, InputNumber, Segmented, Select, App } from 'antd';
import { apiFetch } from '../../../lib/apiClient';
import { formatMonthLabel } from '../../../utils/exportExpenses';
import { setUnlockPromptOpen } from '../../expenses/expensesSlice';
import { DARK, LIGHT } from '../../../components/ThemeProvider';
import { buildBudgetRows, budgetTotals, rowSummary, categoriesWithoutBudget } from '../../../utils/budgetHistory.mjs';

// Text colours; the light ones are darker so they stay readable on white
const STATUS_COLORS = {
  dark: { over: '#f87171', near: '#fbbf24', ok: '#34d399' },
  light: { over: '#b91c1c', near: '#b45309', ok: '#047857' },
};
const STATUS_WORD = { over: 'over budget', near: 'close to the budget', ok: 'within budget', none: 'no budget' };
const RANGES = [{ label: '6 months', value: 6 }, { label: '12 months', value: 12 }, { label: '24 months', value: 24 }];
const formatINR = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');

/** { data } or { error }; never rejects */
const loadHistory = (months) => apiFetch(`/api/budgets/history?months=${months}`)
  .then(({ body }) => ({ data: body }))
  .catch(err => ({ error: err.message || 'Budget history could not be loaded.', status: err.status }));

/** What was spent against the budget of one month; a click sets the budget from that month on. */
function BudgetCell({ row, cell, c, colors, onSave, onRemove }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(null);
  const month = formatMonthLabel(cell.month);
  const color = colors[cell.status] || c.TEXT_MUTED;

  const onOpenChange = (next) => {
    if (next) setAmount(cell.budget ?? null);
    setOpen(next);
  };
  const save = () => {
    setOpen(false);
    const next = amount > 0 ? amount : null;
    if (next === (cell.budget ?? null)) return;
    onSave(row, cell.month, next);
  };
  const label = cell.budget
    ? `${row.name}, ${month}${cell.current ? ' so far' : ''}: spent ${formatINR(cell.spent)} of ${formatINR(cell.budget)}, ${STATUS_WORD[cell.status]}`
    : `${row.name}, ${month}: spent ${formatINR(cell.spent)}, no budget`;

  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={onOpenChange}
      title={`${row.name} · budget from ${month}`}
      content={
        <div style={{ width: 260, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <InputNumber
            autoFocus min={0} precision={0} controls={false} prefix="₹" value={amount} onChange={setAmount} onPressEnter={save}
            placeholder="No budget" style={{ width: '100%' }} aria-label={`Budget of ${row.name} from ${month}`}
          />
          <div style={{ fontSize: 12, color: c.TEXT_MUTED }}>
            Applies from {month} until the next change. Months before it keep their budget. Leave it empty for no budget.
          </div>
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            {cell.step && (
              <Button size="small" danger onClick={() => { setOpen(false); onRemove(row, cell); }}>Remove this change</Button>
            )}
            <Button size="small" type="primary" onClick={save}>Save</Button>
          </div>
        </div>
      }
    >
      <button
        type="button" aria-label={label} title="Set the budget from this month on"
        style={{ background: 'none', border: 0, padding: '2px 4px', cursor: 'pointer', textAlign: 'right', width: '100%', color: 'inherit', font: 'inherit', borderRadius: 4 }}
      >
        <div style={{ color, fontWeight: 600 }}>{formatINR(cell.spent)}</div>
        <div style={{ fontSize: 11, color: c.TEXT_MUTED, textDecoration: cell.step ? 'underline dotted' : 'none' }}>
          {cell.budget ? `of ${formatINR(cell.budget)}` : cell.step ? 'budget ended' : 'no budget'}
        </div>
      </button>
    </Popover>
  );
}

/**
 * A first budget for a category that is not in the table yet: which category,
 * from which month, how much. The Budget column of Categories does the same
 * for the current month, but that column is hidden on narrow screens.
 */
function AddBudget({ candidates, months, c, isDark, onAdd }) {
  const [categoryId, setCategoryId] = useState(null);
  const [month, setMonth] = useState(null);
  const [amount, setAmount] = useState(null);
  const fromMonth = month || months[months.length - 1];
  const category = candidates.find(x => x.id === categoryId);
  const ready = !!category && amount > 0;

  const add = () => {
    if (!ready) return;
    onAdd(category, fromMonth, amount);
    setCategoryId(null);
    setAmount(null);
  };
  const popup = isDark ? { popup: { root: 'dark-dropdown' } } : undefined;

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 12 }}>
      <span style={{ color: c.TEXT_MUTED }}>Add a budget:</span>
      <Select
        showSearch optionFilterProp="label" placeholder="Category" aria-label="Category to budget"
        value={categoryId} onChange={setCategoryId} style={{ flex: '1 1 180px', minWidth: 160, maxWidth: 280 }} classNames={popup}
        options={candidates.map(x => ({ value: x.id, label: `${x.icon ? `${x.icon} ` : ''}${x.name} · ${x.type}` }))}
        notFoundContent="Every category has a budget"
      />
      <span style={{ color: c.TEXT_MUTED }}>from</span>
      <Select
        aria-label="Month the budget starts" value={fromMonth} onChange={setMonth} style={{ width: 110 }} classNames={popup}
        options={[...months].reverse().map(m => ({ value: m, label: formatMonthLabel(m) }))}
      />
      <InputNumber
        min={0} precision={0} controls={false} prefix="₹" placeholder="Per month" aria-label="Budget per month"
        value={amount} onChange={setAmount} onPressEnter={add} style={{ width: 140 }}
      />
      <Button type="primary" disabled={!ready} onClick={add}>Add</Button>
    </div>
  );
}

function HistoryBody({ c, isDark }) {
  const { message } = App.useApp();
  const dispatch = useDispatch();
  const [monthCount, setMonthCount] = useState(12);
  const [state, setState] = useState(null);
  const categories = useSelector(s => s.expenses.categories);
  const colors = isDark ? STATUS_COLORS.dark : STATUS_COLORS.light;
  const wrapRef = useRef(null);

  useEffect(() => {
    let live = true;
    loadHistory(monthCount).then(result => { if (live) setState(result); });
    return () => { live = false; };
  }, [monthCount]);

  const data = state?.data;
  const rows = useMemo(() => (data ? buildBudgetRows(data.categories, data.months, data.currentMonth) : []), [data]);
  const totals = useMemo(() => (data ? budgetTotals(rows, data.months) : []), [rows, data]);
  const candidates = useMemo(() => categoriesWithoutBudget(categories, rows), [categories, rows]);

  // Months run left to right, so a table wider than the dialog starts at its
  // right end, on the latest months. Only when the range changes: after a
  // budget change the table stays where it was.
  const firstMonth = data?.months?.[0];
  useEffect(() => {
    const scroller = wrapRef.current?.querySelector('.ant-table-content');
    if (scroller) scroller.scrollLeft = scroller.scrollWidth;
  }, [firstMonth]);

  // After a change: read the history again, and refresh the budget shown everywhere else
  const afterWrite = (request, done) => request
    .then(() => {
      message.success(done);
      dispatch({ type: 'expenses/refreshAll' });
      return loadHistory(monthCount).then(setState);
    })
    .catch(err => {
      if (err.status === 423) dispatch(setUnlockPromptOpen(true));
      message.error(err.message || 'The budget could not be changed.');
    });

  const save = (row, month, amount) => afterWrite(
    apiFetch('/api/budgets', { method: 'POST', body: JSON.stringify({ category_id: row.id, month, amount }) }),
    amount ? `${row.name}: ${formatINR(amount)} from ${formatMonthLabel(month)}` : `${row.name}: no budget from ${formatMonthLabel(month)}`,
  );
  const remove = (row, cell) => afterWrite(
    apiFetch(`/api/budgets/${cell.step.id}`, { method: 'DELETE' }),
    `${row.name}: change in ${formatMonthLabel(cell.month)} removed`,
  );

  if (!state) return <div style={{ textAlign: 'center', padding: 32 }}><Spin /></div>;
  if (state.error) return <Alert type="error" showIcon title={state.error} />;
  if (!data.available) {
    return (
      <Alert
        type="info" showIcon
        title="Budget history needs a database update that has not been applied yet"
        description="Run node scripts/migrate-to-sql.js (migration 011). Budgets keep working as before until then."
      />
    );
  }

  const columns = [
    {
      title: 'Category', key: 'category', fixed: 'left', width: 160,
      render: (_, row) => (
        <div>
          <div style={{ fontWeight: 600, opacity: row.archived ? 0.6 : 1 }}>{row.icon ? `${row.icon} ` : ''}{row.name}</div>
          <div style={{ fontSize: 11, color: row.overMonths ? colors.over : c.TEXT_MUTED }}>{rowSummary(row)}</div>
        </div>
      ),
    },
    ...data.months.map((month, i) => ({
      title: month === data.currentMonth
        ? <span>{formatMonthLabel(month)}<br /><span style={{ fontSize: 11, fontWeight: 400 }}>so far</span></span>
        : formatMonthLabel(month),
      key: month, align: 'right', width: 92,
      render: (_, row) => <BudgetCell row={row} cell={row.cells[i]} c={c} colors={colors} onSave={save} onRemove={remove} />,
    })),
  ];

  return (
    <div ref={wrapRef}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
        <p style={{ color: c.TEXT_MUTED, margin: 0, flex: '1 1 420px' }}>
          What each category spent against the budget it had that month. Changing a budget in Categories applies from the
          current month on, so earlier months keep theirs. Click a month to set the budget from that month on.
        </p>
        <Segmented
          options={RANGES} value={monthCount} aria-label="Months shown"
          onChange={(value) => { setState(null); setMonthCount(value); }}
        />
      </div>
      <Table
        dataSource={rows}
        columns={columns}
        rowKey="id"
        size="small"
        pagination={false}
        scroll={{ x: 'max-content' }}
        className={isDark ? 'dark-table' : ''}
        locale={{ emptyText: 'No category had a budget in these months. Add one below.' }}
        summary={() => (rows.length < 2 ? null : (
          <Table.Summary.Row>
            <Table.Summary.Cell index={0}><strong>All budgeted</strong></Table.Summary.Cell>
            {totals.map((t, i) => (
              <Table.Summary.Cell key={t.month} index={i + 1} align="right">
                <div style={{ padding: '2px 4px' }}>
                  <div style={{ color: colors[t.status] || c.TEXT_MUTED, fontWeight: 600 }}>{t.budget ? formatINR(t.spent) : '—'}</div>
                  <div style={{ fontSize: 11, color: c.TEXT_MUTED }}>{t.budget ? `of ${formatINR(t.budget)}` : ''}</div>
                </div>
              </Table.Summary.Cell>
            ))}
          </Table.Summary.Row>
        ))}
      />
      <AddBudget candidates={candidates} months={data.months} c={c} isDark={isDark} onAdd={save} />
      <p style={{ color: c.TEXT_MUTED, fontSize: 12, margin: '12px 0 0' }}>
        <span style={{ color: colors.ok }}>Green</span> is within budget, <span style={{ color: colors.near }}>amber</span> is 80% or more,
        {' '}<span style={{ color: colors.over }}>red</span> is over. A dotted underline marks a month where the budget changed.
        Budgets set before this view existed are shown from the category&apos;s first entry, because their earlier values were never recorded.
      </p>
    </div>
  );
}

/** Spent against budget, month by month, for every category that has had a budget. Read when the dialog opens. */
export default function BudgetHistoryModal({ open, onClose }) {
  const isDark = useSelector(state => state.expenses.theme) === 'dark';
  const c = isDark ? DARK : LIGHT;

  return (
    <Modal title="Budget history" open={open} onCancel={onClose} footer={null} width={1320} destroyOnHidden>
      {open && <HistoryBody c={c} isDark={isDark} />}
    </Modal>
  );
}
