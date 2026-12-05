import React, { useEffect, useMemo, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { Upload, Table, Tag, Button, Select, Input, InputNumber, Checkbox, Radio, App, Spin, Typography, Tooltip, Modal } from 'antd';
import { InboxOutlined, RocketOutlined, DeleteOutlined, SyncOutlined, TagOutlined, TagsOutlined } from '@ant-design/icons';
import {
  parseStatementRows, groupStatementRows, statementYears, reconcileWithDatabase,
  indexLedger, classifyStatementRow, buildSyncPayload, syncProblem,
} from '../../../utils/statementParser';
import { recategoriseRows, suggestRulePattern } from '../../../utils/importRules';
import { apiFetch } from '../../../lib/apiClient';
import { DARK } from '../../../components/ThemeProvider';
import useViewport from '../../../hooks/useViewport';
import { selectCan, setUnlockPromptOpen } from '../expensesSlice';

const { Option } = Select;
const { Title, Text } = Typography;

/** The saved import rules; `failed` when they cannot be read (the statement is then matched without them). */
const fetchRules = () => apiFetch('/api/import-rules')
  .then(({ body }) => ({ list: body?.rules || [], failed: false }))
  .catch(() => ({ list: [], failed: true }));

export default function StatementReconcilerTab() {
  const { message } = App.useApp();
  const dispatch = useDispatch();
  const allCategories = useSelector(state => state.expenses.analytics.allCategories);
  const theme = useSelector(state => state.expenses.theme);
  const isDark = theme === 'dark';
  const c = isDark ? DARK : { BG_BASE: '#f9fafb', BG_CARD: '#ffffff', TEXT_BASE: '#1f2937', TEXT_MUTED: '#6b7280', BORDER: '#e5e7eb' };
  const { isMobile } = useViewport();
  const can = useSelector(selectCan);

  const knownCategories = allCategories;
  const categories = useSelector(state => state.expenses.categories);
  const categoriesLoaded = useSelector(state => state.expenses.categoriesLoaded);

  const [items, setItems] = useState([]);
  // The statement's transactions as read, before grouping; kept so that a new
  // or deleted rule can be applied without reading the file again
  const [rawRows, setRawRows] = useState([]);
  // Saved import rules: [{ id, pattern, category_id, category, type }]
  const [rules, setRules] = useState([]);
  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [rulesFailed, setRulesFailed] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [ruleDraft, setRuleDraft] = useState({ pattern: '', categoryId: null });
  const [ruleBusy, setRuleBusy] = useState(false);
  // Ledger rows for every year the statement covers; statuses are computed against these
  const [ledger, setLedger] = useState([]);
  const [activeFilter, setActiveFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  // Statement rows that match a recorded entry exactly prove it was paid
  const [markMatchedPaid, setMarkMatchedPaid] = useState(true);

  /** All ledger rows for the given years, with real amounts, or null when this tab is not unlocked. */
  const loadLedger = async (years) => {
    const results = await Promise.all(years.map(y => apiFetch(`/api/expenses?filter=${encodeURIComponent(y)}&export=true`)));
    if (results.some(r => r.body?.mode !== 'real')) return null;
    return results.flatMap(r => r.body?.data || []);
  };

  // Rules name merchants and categories, so they are only read in an unlocked tab
  useEffect(() => {
    if (!can.edit) return undefined;
    let cancelled = false;
    fetchRules().then(({ list, failed }) => {
      if (cancelled) return;
      setRules(list);
      setRulesLoaded(!failed);
      setRulesFailed(failed);
    });
    return () => { cancelled = true; };
  }, [can.edit]);

  // The rule form picks a category by id, which needs the full category list
  useEffect(() => {
    if (!categoriesLoaded) dispatch({ type: 'expenses/fetchCategories' });
  }, [categoriesLoaded, dispatch]);

  const reconcileFile = async (buffer) => {
    // A file dropped before the rules arrived (or after they failed) asks for them again
    let activeRules = rules;
    if (!rulesLoaded) {
      const { list, failed } = await fetchRules();
      setRules(list);
      setRulesLoaded(!failed);
      setRulesFailed(failed);
      activeRules = list;
    }
    const { rows, skipped } = parseStatementRows(buffer, knownCategories, activeRules);
    if (rows.length === 0) throw new Error('No transactions with an amount were found.');
    const groups = groupStatementRows(rows);
    const existing = await loadLedger(statementYears(groups));
    if (existing === null) { dispatch(setUnlockPromptOpen(true)); return; }
    setRawRows(rows);
    setLedger(existing);
    setItems(reconcileWithDatabase(groups, existing));
    const combined = rows.length !== groups.length ? ` into ${groups.length} monthly entries` : '';
    const skippedNote = skipped ? ` · ${skipped} row${skipped === 1 ? '' : 's'} without a date skipped` : '';
    const byRule = rows.filter(r => r.matchedBy === 'rule').length;
    const ruleNote = byRule ? ` · ${byRule} matched by your rules` : '';
    message.success(`Read ${rows.length} transactions${combined}${skippedNote}${ruleNote}`);
  };

  /**
   * Chooses categories again for the open statement after the rules changed.
   * Rows whose group is unchanged keep the edits made in the table.
   */
  const reapplyRules = (nextRules) => {
    if (rawRows.length === 0) return;
    const rows = recategoriseRows(rawRows, knownCategories, nextRules);
    const previous = new Map(items.map(item => [item.id, item]));
    setRawRows(rows);
    setItems(reconcileWithDatabase(groupStatementRows(rows), ledger).map(group => {
      const before = previous.get(group.id);
      return before && before.count === group.count ? { ...before, ruleCount: group.ruleCount } : group;
    }));
  };

  const clearStatement = () => { setItems([]); setRawRows([]); setLedger([]); };

  const activeCategories = useMemo(
    () => (categories || []).filter(cat => !cat.archived).sort((a, b) => a.name.localeCompare(b.name)),
    [categories]
  );

  /** Opens the rules dialog with a rule for this row filled in, ready to check and save. */
  const openRuleFor = (record) => {
    const name = String(record.category || '').trim().toLowerCase();
    const sameName = activeCategories.filter(cat => cat.name.toLowerCase() === name);
    const match = sameName.find(cat => cat.type === record.type) || sameName[0];
    setRuleDraft({ pattern: suggestRulePattern(record.description), categoryId: match?.id || null });
    setRulesOpen(true);
  };

  const saveRule = async () => {
    const pattern = ruleDraft.pattern.trim();
    if (pattern.length < 3) { message.error('Use at least 3 characters, or the rule would match almost every line.'); return; }
    if (!ruleDraft.categoryId) { message.error('Choose the category these lines belong to.'); return; }
    setRuleBusy(true);
    try {
      const { body: saved } = await apiFetch('/api/import-rules', {
        method: 'POST',
        body: JSON.stringify({ pattern, category_id: ruleDraft.categoryId }),
      });
      const next = [...rules.filter(r => r.id !== saved.id), saved].sort((a, b) => a.pattern.localeCompare(b.pattern));
      setRules(next);
      reapplyRules(next);
      setRuleDraft({ pattern: '', categoryId: null });
      message.success(`Lines containing "${saved.pattern}" now go to ${saved.category}`);
    } catch (err) {
      message.error(`Could not save the rule: ${err.message}`);
    } finally {
      setRuleBusy(false);
    }
  };

  const deleteRule = async (rule) => {
    setRuleBusy(true);
    try {
      await apiFetch(`/api/import-rules/${rule.id}`, { method: 'DELETE' });
      const next = rules.filter(r => r.id !== rule.id);
      setRules(next);
      reapplyRules(next);
    } catch (err) {
      message.error(`Could not delete the rule: ${err.message}`);
    } finally {
      setRuleBusy(false);
    }
  };

  const handleFileUpload = (file) => {
    // Comparing against the ledger needs real amounts, so unlock before reading the file
    if (!can.edit) { dispatch(setUnlockPromptOpen(true)); return false; }
    setLoading(true);
    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        await reconcileFile(e.target.result);
      } catch (err) {
        console.error(err);
        message.error(`Failed to read statement: ${err.message}`);
      } finally {
        setLoading(false);
      }
    };
    reader.onerror = () => { setLoading(false); message.error('Could not read the file.'); };
    reader.readAsArrayBuffer(file);
    return false; // prevent upload post
  };

  const handleSync = () => {
    if (!can.edit) { dispatch(setUnlockPromptOpen(true)); return; }
    const activeItems = items.filter(item => item.checked);
    const toMarkPaid = markMatchedPaid ? matchedPending : [];
    if (activeItems.length === 0 && toMarkPaid.length === 0) {
      message.error('Please select at least one transaction to sync!');
      return;
    }
    const problem = syncProblem(activeItems);
    if (problem) { message.error(problem); return; }

    // Rows sharing a month, category and type are added together and saved once, as paid
    if (activeItems.length > 0) dispatch({ type: 'expenses/bulkSync', payload: buildSyncPayload(activeItems) });
    if (toMarkPaid.length > 0) {
      dispatch({
        type: 'expenses/setPaid',
        payload: {
          items: toMarkPaid.map(r => ({ uuid: r.existingItem.uuid, paid: true })),
          notice: `Marked ${toMarkPaid.length} matched ${toMarkPaid.length === 1 ? 'entry' : 'entries'} as paid`,
        },
      });
    }
    clearStatement();
  };

  const handleFieldChange = (id, field, value) => {
    setItems(prev => prev.map(item => item.id === id ? { ...item, [field]: value } : item));
  };

  const toggleCheck = (id, checked) => {
    setItems(prev => prev.map(item => item.id === id ? { ...item, checked } : item));
  };

  const toggleAll = (checked) => {
    setItems(prev => prev.map(item => ({ ...item, checked })));
  };

  // Statuses follow inline edits: changing a row's month, category, type or amount re-checks it
  const ledgerIndex = useMemo(() => indexLedger(ledger), [ledger]);
  const rowsWithStatus = useMemo(
    () => items.map(item => ({ ...item, ...classifyStatementRow(item, ledgerIndex) })),
    [items, ledgerIndex]
  );

  // Filtered dataset for table view
  const displayItems = rowsWithStatus.filter(item => {
    if (activeFilter === 'new') return item.status === 'new';
    if (activeFilter === 'mismatch') return item.status === 'mismatch';
    if (activeFilter === 'synced') return item.status === 'synced';
    return true;
  });

  // Unticked rows that match a recorded entry which is still pending
  const matchedPending = rowsWithStatus.filter(r => r.status === 'synced' && !r.checked && r.existingItem?.uuid && !r.existingItem.paid);

  const newCount = rowsWithStatus.filter(i => i.status === 'new').length;
  const mismatchCount = rowsWithStatus.filter(i => i.status === 'mismatch').length;
  const syncedCount = rowsWithStatus.filter(i => i.status === 'synced').length;
  const checkedCount = items.filter(i => i.checked).length;

  const columns = [
    {
      title: (
        <Checkbox
          checked={displayItems.length > 0 && displayItems.every(i => i.checked)}
          indeterminate={displayItems.length > 0 && displayItems.some(i => i.checked) && !displayItems.every(i => i.checked)}
          onChange={e => toggleAll(e.target.checked)}
        />
      ),
      key: 'checked',
      width: 45,
      fixed: isMobile ? undefined : 'left',
      render: (_, record) => (
        <Checkbox
          checked={record.checked}
          onChange={e => toggleCheck(record.id, e.target.checked)}
        />
      )
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (st, record) => {
        if (st === 'new') return <Tag color="green">🟢 New</Tag>;
        if (st === 'mismatch') {
          return (
            <Tooltip title={`Recorded now: ₹${Math.round(Number(record.existingItem?.amount) || 0).toLocaleString('en-IN')}. Syncing replaces it with the statement total.`}>
              <Tag color="gold">🟡 Conflict</Tag>
            </Tooltip>
          );
        }
        return <Tag color="default">⚪ Ignored</Tag>;
      }
    },
    {
      title: 'Month',
      dataIndex: 'month',
      key: 'month',
      width: 110,
      render: (val, record) => (
        <Input
          size="small"
          value={val || ''}
          placeholder="YYYY-MM"
          status={/^\d{4}-(0[1-9]|1[0-2])$/.test(val || '') ? undefined : 'error'}
          onChange={e => handleFieldChange(record.id, 'month', e.target.value.trim())}
          style={{ width: '100%' }}
        />
      )
    },
    {
      title: 'Category',
      dataIndex: 'category',
      key: 'category',
      width: 200,
      render: (val, record) => {
        const byRule = record.ruleCount > 0;
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <Input
              size="small"
              value={val}
              onChange={e => handleFieldChange(record.id, 'category', e.target.value)}
              style={{ flex: 1, minWidth: 0 }}
            />
            <Tooltip title={byRule ? 'Matched by a saved rule. Click to add another.' : 'Remember this: add a rule for lines like this one'}>
              <Button
                size="small"
                type="text"
                aria-label="Add an import rule for this row"
                icon={<TagOutlined style={{ color: byRule ? '#10b981' : c.TEXT_MUTED }} />}
                onClick={() => openRuleFor(record)}
              />
            </Tooltip>
          </div>
        );
      }
    },
    {
      title: 'Type',
      dataIndex: 'type',
      key: 'type',
      width: 115,
      render: (val, record) => (
        <Select
          size="small"
          value={val}
          onChange={v => handleFieldChange(record.id, 'type', v)}
          style={{ width: '100%' }}
          classNames={{ popup: { root: isDark ? 'dark-dropdown' : '' } }}
        >
          <Option value="Expense">Expense</Option>
          <Option value="EMI">EMI</Option>
          <Option value="Saving">Saving</Option>
          <Option value="Income">Income</Option>
        </Select>
      )
    },
    {
      title: 'Amount (₹)',
      dataIndex: 'amount',
      key: 'amount',
      width: 120,
      render: (val, record) => (
        <InputNumber
          size="small"
          value={val}
          onChange={v => handleFieldChange(record.id, 'amount', v)}
          style={{ width: '100%' }}
        />
      )
    },
    {
      title: 'Statement Notes',
      dataIndex: 'description',
      key: 'description',
      ellipsis: { showTitle: false },
      render: (desc, record) => (
        <Tooltip title={desc} placement="topLeft">
          <span className="text-xs text-gray-400">
            {record.count > 1 && <Tag style={{ marginRight: 6, fontSize: 10, lineHeight: '16px' }}>{record.count} txns</Tag>}
            {desc}
          </span>
        </Tooltip>
      )
    }
  ];

  const panelShadow = isDark ? '0 4px 20px rgba(0,0,0,0.2)' : '0 4px 20px rgba(0,0,0,0.05)';

  return (
    <div style={{ animation: 'fadeIn 0.5s ease-out', color: c.TEXT_BASE }}>
      {/* Header: title on the left, actions on the right; wraps onto two rows on phones */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        flexWrap: 'wrap', gap: 16,
        background: isDark ? '#1f293d' : '#ffffff',
        padding: isMobile ? 16 : '24px 32px', borderRadius: 16, marginBottom: isMobile ? 16 : 24,
        boxShadow: panelShadow,
        border: `1px solid ${c.BORDER}`
      }}>
        <div style={{ flex: '1 1 260px', minWidth: 0 }}>
          <Title level={isMobile ? 4 : 2} style={{ margin: 0, color: c.TEXT_BASE, display: 'flex', alignItems: 'center', gap: 12 }}>
            <SyncOutlined spin={loading} style={{ color: '#10b981' }} />
            Smart Reconciler
          </Title>
          <Text style={{ color: c.TEXT_MUTED, fontSize: isMobile ? 13 : 16 }}>
            Upload your bank statement and our AI will automatically match it against your custom categories.
          </Text>
        </div>

        {(items.length > 0 || can.edit) && (
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', justifyContent: 'flex-end', width: isMobile ? '100%' : 'auto' }}>
            {can.edit && (
              <Button size={isMobile ? 'middle' : 'large'} icon={<TagsOutlined />} onClick={() => setRulesOpen(true)}>
                {`Rules (${rules.length})`}
              </Button>
            )}
            {items.length > 0 && (
              <>
                <Button size={isMobile ? 'middle' : 'large'} icon={<DeleteOutlined />} onClick={clearStatement}>
                  {isMobile ? 'Clear' : 'Clear Data'}
                </Button>
                <Button
                  size={isMobile ? 'middle' : 'large'}
                  type="primary"
                  icon={<RocketOutlined />}
                  onClick={handleSync}
                  style={{ background: 'linear-gradient(135deg, #10b981, #059669)', border: 'none' }}
                >
                  {isMobile ? `Sync (${checkedCount})` : `Sync & Save (${checkedCount} Selected)`}
                </Button>
              </>
            )}
          </div>
        )}
        {can.edit && rulesFailed && (
          <Text style={{ color: '#f59e0b', flexBasis: '100%' }}>
            Your saved rules could not be loaded, so statements are matched without them for now.
          </Text>
        )}
      </div>

      <Modal
        title="Import rules"
        open={rulesOpen && can.edit}
        onCancel={() => setRulesOpen(false)}
        footer={null}
        width={640}
        destroyOnHidden
      >
        <p style={{ color: c.TEXT_MUTED, marginTop: 0 }}>
          A statement line that contains the text is filed under the category. The longest matching text wins.
          Rules apply to every statement you read from now on, and to the one that is open.
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
          <Input
            value={ruleDraft.pattern}
            onChange={e => setRuleDraft(d => ({ ...d, pattern: e.target.value }))}
            onPressEnter={saveRule}
            placeholder="Text in the line, e.g. swiggy"
            maxLength={100}
            aria-label="Text to look for in a statement line"
            style={{ flex: '1 1 180px' }}
          />
          <Select
            showSearch
            optionFilterProp="label"
            value={ruleDraft.categoryId}
            onChange={v => setRuleDraft(d => ({ ...d, categoryId: v }))}
            placeholder="Category"
            aria-label="Category for matching lines"
            options={activeCategories.map(cat => ({ value: cat.id, label: `${cat.name} · ${cat.type}` }))}
            style={{ flex: '1 1 180px' }}
            classNames={{ popup: { root: isDark ? 'dark-dropdown' : '' } }}
          />
          <Button type="primary" onClick={saveRule} loading={ruleBusy}>Save rule</Button>
        </div>
        <Table
          dataSource={rules}
          rowKey="id"
          size="small"
          pagination={false}
          scroll={{ y: 320 }}
          className={isDark ? 'dark-table' : ''}
          locale={{ emptyText: 'No rules yet. Save one above, or use the tag button on a statement row.' }}
          columns={[
            { title: 'Line contains', dataIndex: 'pattern', key: 'pattern' },
            { title: 'Category', key: 'category', render: (_, rule) => `${rule.category} · ${rule.type}` },
            {
              title: '', key: 'actions', width: 48, align: 'right',
              render: (_, rule) => (
                <Button
                  size="small"
                  type="text"
                  danger
                  disabled={ruleBusy}
                  aria-label={`Delete the rule for ${rule.pattern}`}
                  icon={<DeleteOutlined />}
                  onClick={() => deleteRule(rule)}
                />
              ),
            },
          ]}
        />
      </Modal>

      <Spin spinning={loading} size="large">
        <div style={{
          background: isDark ? '#161d30' : '#ffffff',
          padding: isMobile ? 12 : 24, borderRadius: 16,
          boxShadow: panelShadow,
          border: `1px solid ${c.BORDER}`,
          minHeight: 500
        }}>

          {items.length === 0 ? (
            <div style={{ padding: isMobile ? '32px 4px' : '64px 24px', maxWidth: 600, margin: '0 auto', textAlign: 'center' }}>
              <Upload.Dragger
                beforeUpload={handleFileUpload}
                showUploadList={false}
                accept=".xlsx,.xls,.csv"
                style={{
                  background: isDark ? '#1f293d' : '#f9fafb',
                  border: `2px dashed ${isDark ? '#374151' : '#d1d5db'}`,
                  borderRadius: 16, padding: isMobile ? 20 : 48
                }}
              >
                <p className="ant-upload-drag-icon">
                  <InboxOutlined style={{ fontSize: isMobile ? 48 : 64, color: '#10b981' }} />
                </p>
                <Title level={4} style={{ color: c.TEXT_BASE, marginTop: 16 }}>
                  {isMobile ? 'Tap to choose a statement file' : 'Drag & Drop Statement File'}
                </Title>
                <Text style={{ color: c.TEXT_MUTED }}>
                  Supports Excel (.xlsx, .xls) and CSV files. Debit and credit columns are detected automatically, dates are read day-first (05/09/2026 is 5 Sep), and transactions in the same category and month are added together into one entry.
                  {!can.edit && <><br /><b>Unlock first</b>: matching against your records needs the real amounts.</>}
                </Text>
              </Upload.Dragger>
            </div>
          ) : (
            <div>
              {/* Header Metrics: filter buttons wrap; helper text hidden on phones */}
              <div style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                flexWrap: 'wrap', gap: 12,
                background: isDark ? '#1f293d' : '#f3f4f6',
                padding: isMobile ? '12px' : '16px 24px', borderRadius: 12, marginBottom: 16
              }}>
                <Radio.Group
                  value={activeFilter}
                  onChange={e => setActiveFilter(e.target.value)}
                  size={isMobile ? 'small' : 'middle'}
                  style={{ display: 'flex', flexWrap: 'wrap' }}
                >
                  <Radio.Button value="all">All ({rowsWithStatus.length})</Radio.Button>
                  <Radio.Button value="new">🟢 New ({newCount})</Radio.Button>
                  <Radio.Button value="mismatch">🟡 {isMobile ? '' : 'Conflicts '}({mismatchCount})</Radio.Button>
                  <Radio.Button value="synced">⚪ {isMobile ? '' : 'Ignored '}({syncedCount})</Radio.Button>
                </Radio.Group>

                {matchedPending.length > 0 ? (
                  <Checkbox checked={markMatchedPaid} onChange={e => setMarkMatchedPaid(e.target.checked)}>
                    <span style={{ color: c.TEXT_MUTED }}>
                      Also mark {matchedPending.length} matched {matchedPending.length === 1 ? 'entry' : 'entries'} as paid
                    </span>
                  </Checkbox>
                ) : !isMobile && (
                  <Text style={{ color: c.TEXT_MUTED }}>
                    Review and edit items inline before committing. Synced rows are saved as paid.
                  </Text>
                )}
              </div>

              {/* Reconciliation Table: scrolls horizontally when narrower than its columns */}
              <Table
                dataSource={displayItems}
                columns={columns}
                rowKey="id"
                scroll={{ x: 760 }}
                pagination={{
                  defaultPageSize: 15,
                  showSizeChanger: !isMobile,
                  simple: isMobile,
                  pageSizeOptions: ['15', '30', '50', '100', '500'],
                  showTotal: isMobile ? undefined : (total, range) => `${range[0]}-${range[1]} of ${total} items`
                }}
                size={isMobile ? 'small' : 'middle'}
                className={isDark ? 'dark-table' : ''}
                style={{ border: `1px solid ${c.BORDER}`, borderRadius: 12, overflow: 'hidden' }}
              />
            </div>
          )}
        </div>
      </Spin>
    </div>
  );
}