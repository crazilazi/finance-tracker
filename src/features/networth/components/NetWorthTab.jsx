import React, { useEffect, useMemo, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { Card, Button, Modal, Form, Input, InputNumber, Select, Radio, Popover, Popconfirm, Segmented, Spin, Alert, Empty, App } from 'antd';
import { PlusOutlined, EditOutlined, DeleteOutlined, WalletOutlined } from '@ant-design/icons';
import { Line } from 'react-chartjs-2';
import { Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, Tooltip as ChartTooltip, Legend, Filler } from 'chart.js';
import { apiFetch } from '../../../lib/apiClient';
import { formatMonthLabel } from '../../../utils/exportExpenses';
import { describeSeriesChart } from '../../../utils/chartSummary.mjs';
import { selectCan, setUnlockPromptOpen } from '../../expenses/expensesSlice';
import { buildNetWorth, groupsFor, groupLabel } from '../../../utils/netWorth.mjs';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, ChartTooltip, Legend, Filler);

const RANGES = [{ label: '1 year', value: 12 }, { label: '2 years', value: 24 }, { label: '5 years', value: 60 }];
const GOOD = '#10b981';
const BAD = '#ef4444';
const NET = '#6366f1';

const formatINR = (n) => (n < 0 ? '-₹' : '₹') + Math.round(Math.abs(Number(n) || 0)).toLocaleString('en-IN');
const shortINR = (v) => {
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (a >= 10000000) return `${sign}₹${(a / 10000000).toFixed(2)}Cr`;
  if (a >= 100000) return `${sign}₹${(a / 100000).toFixed(1)}L`;
  return `${sign}₹${Math.round(a / 1000)}k`;
};

/** { data } or { error }; never rejects */
const loadNetWorth = (months) => apiFetch(`/api/net-worth?months=${months}`)
  .then(({ body }) => ({ data: body }))
  .catch(err => ({ error: err.message || 'Net worth could not be loaded.' }));

/** "▲ ₹12,000 since Nov 26". `upIsGood` is false for what is owed. */
function Change({ amount, since, upIsGood = true, fmt }) {
  if (amount === null || amount === undefined) return null;
  if (amount === 0) return <span className="text-gray-400">No change since {since}</span>;
  const up = amount > 0;
  return (
    <span style={{ color: up === upIsGood ? GOOD : BAD }}>
      {up ? '▲' : '▼'} {fmt(Math.abs(amount))} <span className="text-gray-400">since {since}</span>
    </span>
  );
}

/** Records a balance for a month, and lists the ones recorded so they can be removed. */
function BalanceEditor({ account, months, hideAmounts, onSave, onRemove, children }) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(null);
  const [amount, setAmount] = useState(null);
  const latest = months[months.length - 1];
  const chosen = month || latest;

  const onOpenChange = (next) => {
    if (next) { setMonth(null); setAmount(account.current ?? null); }
    setOpen(next);
  };
  const save = () => {
    if (amount === null || amount === undefined) return;
    setOpen(false);
    onSave(account, chosen, amount);
  };
  const recorded = [...(account.balances || [])].sort((a, b) => b.month.localeCompare(a.month));

  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={onOpenChange}
      title={`${account.name} · balance`}
      content={
        <div style={{ width: 270, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <Select
              aria-label="Month of the balance" value={chosen} onChange={setMonth} style={{ width: 110 }} classNames={{ popup: { root: 'dark-dropdown' } }}
              options={[...months].reverse().map(m => ({ value: m, label: formatMonthLabel(m) }))}
            />
            <InputNumber
              autoFocus min={0} precision={0} controls={false} prefix="₹" value={amount} onChange={setAmount} onPressEnter={save}
              placeholder={account.kind === 'liability' ? 'Amount owed' : 'Value'} style={{ flex: 1 }} aria-label={`Balance of ${account.name}`}
            />
          </div>
          <div className="text-xs text-gray-400">
            {account.kind === 'liability' ? 'What you owed' : 'What it was worth'} at the end of that month. Later months keep this balance until you record another.
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button size="small" type="primary" disabled={amount === null || amount === undefined} onClick={save}>Save</Button>
          </div>
          {recorded.length > 0 && (
            <div style={{ borderTop: '1px solid rgba(128,128,128,0.25)', paddingTop: 8, maxHeight: 160, overflowY: 'auto' }}>
              <div className="text-xs text-gray-400" style={{ marginBottom: 4 }}>Recorded</div>
              {recorded.map(b => (
                <div key={b.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13 }}>
                  <span>{formatMonthLabel(b.month)}</span>
                  <span>
                    {hideAmounts || b.amount === null ? '₹•••••' : formatINR(b.amount)}
                    <Button
                      size="small" type="text" danger icon={<DeleteOutlined />}
                      aria-label={`Remove the ${formatMonthLabel(b.month)} balance of ${account.name}`}
                      onClick={() => { setOpen(false); onRemove(account, b); }}
                    />
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      }
    >
      {children}
    </Popover>
  );
}

function AccountRow({ account, months, fmt, hideAmounts, canEdit, onNeedUnlock, onSave, onRemove, onEdit, onDelete }) {
  const since = months.length > 1 ? formatMonthLabel(months[months.length - 2]) : '';
  const updateButton = (
    <Button size="small" aria-label={`Update the balance of ${account.name}`} onClick={canEdit ? undefined : onNeedUnlock}>
      {account.current === null ? 'Set balance' : 'Update'}
    </Button>
  );
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 0', borderBottom: '1px solid rgba(128,128,128,0.18)', flexWrap: 'wrap' }}>
      <div style={{ flex: '1 1 150px', minWidth: 0 }}>
        <div style={{ fontWeight: 600 }}>{account.name}</div>
        <div className="text-xs text-gray-400">{groupLabel(account.kind, account.group)}</div>
      </div>
      <div style={{ textAlign: 'right', flex: '0 0 auto' }}>
        <div style={{ fontWeight: 600 }}>{account.current === null ? <span className="text-gray-400">No balance yet</span> : fmt(account.current)}</div>
        <div className="text-xs">
          {account.carried
            ? <span className="text-gray-400">as of {formatMonthLabel(account.asOf)}</span>
            : (!hideAmounts && account.change ? <Change amount={account.change} since={since} upIsGood={account.kind === 'asset'} fmt={fmt} /> : null)}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 2, flex: '0 0 auto' }}>
        {canEdit
          ? <BalanceEditor account={account} months={months} hideAmounts={hideAmounts} onSave={onSave} onRemove={onRemove}>{updateButton}</BalanceEditor>
          : updateButton}
        <Button size="small" type="text" icon={<EditOutlined />} aria-label={`Rename ${account.name}`} onClick={() => onEdit(account)} />
        <Popconfirm
          title={`Delete ${account.name}?`}
          description="Its balances leave the history too. To close an account and keep its history, set its balance to 0 instead."
          okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => onDelete(account)}
        >
          <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label={`Delete ${account.name}`} />
        </Popconfirm>
      </div>
    </div>
  );
}

export default function NetWorthTab() {
  const { message } = App.useApp();
  const dispatch = useDispatch();
  const can = useSelector(selectCan);
  const hideAmounts = useSelector(s => s.expenses.hideAmounts);
  const isDark = useSelector(s => s.expenses.theme) === 'dark';

  const [monthCount, setMonthCount] = useState(12);
  const [state, setState] = useState(null);
  const [accountModal, setAccountModal] = useState(null); // null | { account } | { kind }
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const formKind = Form.useWatch('kind', form);

  // Read again when the range changes or the tab is unlocked or locked
  useEffect(() => {
    let live = true;
    loadNetWorth(monthCount).then(result => { if (live) setState(result); });
    return () => { live = false; };
  }, [monthCount, can.mode]);

  const data = state?.data;
  const hidden = hideAmounts || data?.mode === 'hidden';
  const view = useMemo(() => (data ? buildNetWorth(data) : null), [data]);
  const fmt = (n) => (hidden || n === null || n === undefined ? '₹•••••' : formatINR(n));
  const needUnlock = () => dispatch(setUnlockPromptOpen(true));

  /** Resolves to true when the change was saved, false when it was refused */
  const afterWrite = (request, done) => request
    .then(() => {
      if (done) message.success(done);
      return loadNetWorth(monthCount).then(setState).then(() => true);
    })
    .catch(err => {
      if (err.status === 423) needUnlock();
      message.error(err.message || 'That could not be saved.');
      return false;
    });

  const saveBalance = (account, month, amount) => afterWrite(
    apiFetch(`/api/net-worth/accounts/${account.id}/balances`, { method: 'POST', body: JSON.stringify({ month, amount }) }),
    `${account.name}: ${formatINR(amount)} for ${formatMonthLabel(month)}`,
  );
  const removeBalance = (account, balance) => afterWrite(
    apiFetch(`/api/net-worth/balances/${balance.id}`, { method: 'DELETE' }),
    `${account.name}: ${formatMonthLabel(balance.month)} balance removed`,
  );
  const deleteAccount = (account) => (can.edit
    ? afterWrite(apiFetch(`/api/net-worth/accounts/${account.id}`, { method: 'DELETE' }), `${account.name} deleted`)
    : needUnlock());

  const openAdd = (kind) => {
    if (!can.config) { needUnlock(); return; }
    form.resetFields();
    form.setFieldsValue({ kind, group: 'other' });
    setAccountModal({ kind });
  };
  const openEdit = (account) => {
    if (!can.config) { needUnlock(); return; }
    form.resetFields();
    form.setFieldsValue({ name: account.name, kind: account.kind, group: account.group });
    setAccountModal({ account });
  };
  const submitAccount = async () => {
    let values;
    try { values = await form.validateFields(); } catch { return; }
    const editing = accountModal?.account;
    const opening = values.balance;
    setSaving(true);
    // The dialog stays open when the save is refused (a name already in use, say), so nothing typed is lost
    const saved = await afterWrite(
      editing
        ? apiFetch(`/api/net-worth/accounts/${editing.id}`, { method: 'PUT', body: JSON.stringify({ name: values.name, group: values.group }) })
        : apiFetch('/api/net-worth/accounts', { method: 'POST', body: JSON.stringify({ name: values.name, kind: values.kind, group: values.group }) })
          .then(({ body }) => (opening !== null && opening !== undefined && can.edit
            ? apiFetch(`/api/net-worth/accounts/${body.id}/balances`, { method: 'POST', body: JSON.stringify({ month: data.currentMonth, amount: opening }) })
            : null)),
      editing ? `${values.name} saved` : `${values.name} added`,
    );
    setSaving(false);
    if (saved) setAccountModal(null);
  };

  if (!state) return <div style={{ textAlign: 'center', padding: 48 }}><Spin /></div>;
  if (state.error) return <Alert type="error" showIcon title={state.error} />;
  if (!data.available) {
    return (
      <Alert
        type="info" showIcon
        title="Net worth needs a database update that has not been applied yet"
        description="Run node scripts/migrate-to-sql.js (migration 012). Nothing else in the app depends on it."
      />
    );
  }

  const months = data.months;
  const assets = view.accounts.filter(a => a.kind === 'asset');
  const liabilities = view.accounts.filter(a => a.kind === 'liability');
  const nothingYet = view.accounts.length === 0;
  const tracked = view.firstTracked >= 0 ? view.series.slice(view.firstTracked) : [];
  const prevMonth = months.length > 1 ? formatMonthLabel(months[months.length - 2]) : '';

  const axis = isDark ? '#9ca3af' : '#64748b';
  const chartData = {
    labels: tracked.map(s => formatMonthLabel(s.month)),
    datasets: [
      { label: 'Net worth', data: tracked.map(s => s.net), borderColor: NET, backgroundColor: 'rgba(99,102,241,0.12)', fill: true, tension: 0.25, pointRadius: tracked.length > 24 ? 0 : 2, borderWidth: 2.5 },
      { label: 'Assets', data: tracked.map(s => s.assets), borderColor: GOOD, backgroundColor: GOOD, tension: 0.25, pointRadius: 0, borderWidth: 1.5 },
      { label: 'Liabilities', data: tracked.map(s => s.liabilities), borderColor: BAD, backgroundColor: BAD, tension: 0.25, pointRadius: 0, borderWidth: 1.5 },
    ],
  };
  const chartOptions = {
    responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { labels: { color: axis, boxWidth: 12, font: { size: 11 } } },
      tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${formatINR(ctx.raw)}` } },
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: axis, font: { size: 10 }, maxTicksLimit: 12 } },
      y: { grid: { color: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.06)' }, ticks: { color: axis, font: { size: 10 }, callback: shortINR } },
    },
  };

  const rowProps = { months, fmt, hideAmounts: hidden, canEdit: can.edit, onNeedUnlock: needUnlock, onSave: saveBalance, onRemove: removeBalance, onEdit: openEdit, onDelete: deleteAccount };
  const tile = (label, value, color, sub) => (
    <div className="p-3 rounded-lg" style={{ background: 'rgba(128,128,128,0.08)', flex: '1 1 180px' }}>
      <div className="text-xs text-gray-400" style={{ textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color }}>{value}</div>
      {sub && <div className="text-xs" style={{ marginTop: 2 }}>{sub}</div>}
    </div>
  );
  const section = (title, kind, rows, total, extra) => (
    <Card
      className="bg-dark-card border-dark-border text-white shadow-xl"
      title={<span>{title} <span className="text-xs text-gray-400 font-normal">· {fmt(total)}</span></span>}
      extra={<Button size="small" icon={<PlusOutlined />} onClick={() => openAdd(kind)}>Add</Button>}
      style={{ flex: '1 1 360px', minWidth: 0 }}
    >
      {rows.length === 0 && !extra && <div className="text-sm text-gray-400">{kind === 'asset' ? 'No assets yet.' : 'No liabilities.'}</div>}
      {rows.map(a => <AccountRow key={a.id} account={a} {...rowProps} />)}
      {extra}
    </Card>
  );

  return (
    <div className="flex flex-col gap-6">
      <Card className="bg-dark-card border-dark-border text-white shadow-xl">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 18, fontWeight: 700 }}><WalletOutlined /> Net worth</div>
            <div className="text-xs text-gray-400">What you own minus what you owe, as of {formatMonthLabel(data.currentMonth)}</div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Segmented options={RANGES} value={monthCount} aria-label="Period shown" onChange={(value) => { setState(null); setMonthCount(value); }} />
            <Button type="primary" icon={<PlusOutlined />} onClick={() => openAdd('asset')}>Add account</Button>
          </div>
        </div>
        {nothingYet ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <span className="text-gray-400">
                Add what you own (bank accounts, mutual funds, PF, property, gold) and anything you owe that is not in the Loans tab,
                then record each one&apos;s balance. Update a balance whenever it changes; months in between keep the last one.
                {view.loans.length > 0 && ' Your loans from the Loans tab are counted already.'}
              </span>
            }
          />
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
            {tile('Net worth', fmt(view.totals.net), view.totals.net < 0 ? BAD : undefined, hidden ? null : (
              <span style={{ display: 'flex', flexDirection: 'column' }}>
                <Change amount={view.change.month} since={prevMonth} fmt={fmt} />
                {view.change.rangeFrom && view.change.rangeFrom !== months[months.length - 2] && (
                  <Change amount={view.change.range} since={formatMonthLabel(view.change.rangeFrom)} fmt={fmt} />
                )}
              </span>
            ))}
            {tile('Assets', fmt(view.totals.assets), GOOD)}
            {tile('Liabilities', fmt(view.totals.liabilities), view.totals.liabilities > 0 ? BAD : undefined)}
          </div>
        )}
      </Card>

      {!nothingYet && (
        <Card className="bg-dark-card border-dark-border text-white shadow-xl" title="Over time">
          {hidden ? (
            <div className="text-sm text-gray-400">Unlock to see amounts and the chart.</div>
          ) : tracked.length < 2 ? (
            <div className="text-sm text-gray-400">The chart starts once there are balances for two months. Record last month&apos;s balances to see it now.</div>
          ) : (
            <div style={{ height: 300 }}>
              <Line data={chartData} options={chartOptions} aria-label={describeSeriesChart('Net worth, assets and liabilities over time', chartData, { unit: ['month', 'months'] })} />
            </div>
          )}
        </Card>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}>
        {section('Assets', 'asset', assets, view.totals.assets)}
        {section('Liabilities', 'liability', liabilities, view.totals.liabilities, view.loans.length > 0 && (
          <div>
            {view.loans.map(loan => (
              <div key={loan.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 0', borderBottom: '1px solid rgba(128,128,128,0.18)' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{loan.name}</div>
                  <div className="text-xs text-gray-400">From the Loans tab, worked out from its schedule</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontWeight: 600 }}>{fmt(hidden ? null : loan.current)}</div>
                  <div className="text-xs">{!hidden && loan.change ? <Change amount={loan.change} since={prevMonth} upIsGood={false} fmt={fmt} /> : null}</div>
                </div>
              </div>
            ))}
            <div className="text-xs text-gray-400" style={{ marginTop: 8 }}>
              A home loan counts here without the home. Add the property under Assets for the full picture.
            </div>
          </div>
        ))}
      </div>

      <Modal
        open={!!accountModal}
        title={accountModal?.account ? `Edit ${accountModal.account.name}` : 'Add account'}
        okText={accountModal?.account ? 'Save' : 'Add'}
        onOk={submitAccount}
        confirmLoading={saving}
        onCancel={() => setAccountModal(null)}
        destroyOnHidden
        className="dark-modal"
      >
        <Form form={form} name="net-worth-account" layout="vertical" requiredMark={false}>
          <Form.Item name="kind" label="This is something I">
            <Radio.Group
              disabled={!!accountModal?.account}
              onChange={() => form.setFieldsValue({ group: 'other' })}
              options={[{ value: 'asset', label: 'own (asset)' }, { value: 'liability', label: 'owe (liability)' }]}
            />
          </Form.Item>
          <Form.Item name="name" label="Name" rules={[{ required: true, whitespace: true, message: 'Give it a name' }, { max: 100 }]}>
            <Input placeholder={formKind === 'liability' ? 'e.g. HDFC credit card' : 'e.g. SBI savings, PPF, Flat in Pune'} maxLength={100} />
          </Form.Item>
          <Form.Item name="group" label="Type">
            <Select classNames={{ popup: { root: 'dark-dropdown' } }} options={groupsFor(formKind).map(g => ({ value: g.key, label: g.label }))} />
          </Form.Item>
          {!accountModal?.account && can.edit && (
            <Form.Item name="balance" label={formKind === 'liability' ? 'Owed now (optional)' : 'Worth now (optional)'} extra={`Recorded for ${formatMonthLabel(data.currentMonth)}. You can add earlier months afterwards.`}>
              <InputNumber min={0} precision={0} controls={false} prefix="₹" style={{ width: '100%' }} />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </div>
  );
}
