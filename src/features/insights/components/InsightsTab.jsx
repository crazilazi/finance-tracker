import React, { useState, useEffect } from 'react';
import { useSelector } from 'react-redux';
import { Card, Row, Col, Tag, Spin } from 'antd';
import {
  SafetyOutlined,
  WarningOutlined,
  ThunderboltOutlined,
  PercentageOutlined,
  RiseOutlined,
  HistoryOutlined,
  StockOutlined,
  PieChartOutlined
} from '@ant-design/icons';
import { computeInsights } from '../../../utils/insights';
import { flaggedCardNames } from '../../../utils/cardCategory';
import BoldText from '../../../components/ui/BoldText';
import { apiFetch } from '../../../lib/apiClient';

export default function InsightsTab() {
  // { mode, rows }: rows fetched for a given privacy mode. A result for a
  // different mode is stale and shows the spinner until the refetch lands.
  const [loaded, setLoaded] = useState(null);
  const hideAmounts = useSelector(state => state.expenses.hideAmounts);
  const privacyMode = useSelector(state => state.expenses.privacy.mode);
  const categories = useSelector(state => state.expenses.categories);

  useEffect(() => {
    // Full dataset in the current privacy mode. apiFetch attaches the unlock
    // grant, so an unlocked tab computes on real rows; re-run on lock/unlock.
    let cancelled = false;
    apiFetch('/api/expenses?export=true')
      .then(({ body }) => { if (!cancelled) setLoaded({ mode: privacyMode, rows: body?.data || [] }); })
      .catch(() => { if (!cancelled) setLoaded({ mode: privacyMode, rows: [] }); });
    return () => { cancelled = true; };
  }, [privacyMode]);

  const rawData = loaded && loaded.mode === privacyMode ? loaded.rows : null;

  if (rawData === null) {
    return <div className="text-center text-gray-400 py-20"><Spin size="large" /> <p className="mt-4">Crunching numbers for insights...</p></div>;
  }

  if (rawData.length === 0) {
    return <div className="text-center text-gray-400 py-10">No data available to calculate insights.</div>;
  }

  // Card categories: a statement or due day on the category, or a card-like name.
  const {
    topCatName, topCatAmt, topCatPct, trajectoryDiff, mostVolatileCat, maxStdDev,
    savingsRate: overallSavingsRate, savingsBase, cardSpend: ccSpend, cardRatio: ccRatio,
    emiSpend, emiRatio, maxSpikePct, maxSpikeMonth, bufferMonths,
  } = computeInsights(rawData, { cardCategories: flaggedCardNames(categories) });

  const trajectoryDir = trajectoryDiff > 0 ? 'increase' : 'decrease';

  let savingsTagColor = 'red';
  let savingsStatus = 'Low';
  if (overallSavingsRate >= 15) {
    savingsTagColor = 'green';
    savingsStatus = 'Excellent';
  } else if (overallSavingsRate >= 10) {
    savingsTagColor = 'gold';
    savingsStatus = 'Healthy';
  }

  const formatINR = (num) => hideAmounts ? '₹•••••' : '₹' + Math.round(num).toLocaleString('en-IN');

  const insightsList = [
    {
      title: 'Top Category Spend',
      icon: <PieChartOutlined className="text-xl text-indigo-400" />,
      body: `Your single largest cumulative expense is **${topCatName}**, which totals **${formatINR(topCatAmt)}**.`,
      tag: `${topCatPct.toFixed(1)}% of total outflow`,
      color: 'blue'
    },
    {
      title: 'Spending Trajectory',
      icon: <RiseOutlined className="text-xl text-purple-400" />,
      body: `Your monthly outflow has **${trajectoryDir}d** by **${Math.abs(trajectoryDiff).toFixed(1)}%** comparing the second half of the data against the first half.`,
      tag: trajectoryDiff > 0 ? 'Upward Trend' : 'Downward Trend',
      color: trajectoryDiff > 0 ? 'red' : 'green'
    },
    {
      title: 'Savings Benchmark',
      icon: <SafetyOutlined className="text-xl text-green-400" />,
      body: savingsBase === 'income'
        ? `You have saved **${overallSavingsRate.toFixed(1)}%** of all the income you recorded.`
        : `Your savings are **${overallSavingsRate.toFixed(1)}%** of all tracked cash outflows. Record income to see this as a share of income.`,
      tag: `${savingsStatus} (${overallSavingsRate.toFixed(0)}%)`,
      color: savingsTagColor
    },
    {
      title: 'Volatility Indicator',
      icon: <WarningOutlined className="text-xl text-yellow-400" />,
      body: `The category with the most volatile monthly variance is **${mostVolatileCat}** with a standard deviation of **${formatINR(maxStdDev)}**.`,
      tag: 'High Variance',
      color: 'orange'
    },
    {
      title: 'Credit Card Ratio',
      icon: <PercentageOutlined className="text-xl text-cyan-400" />,
      body: `Your credit card bills make up **${ccRatio.toFixed(1)}%** of your total outflows, totaling **${formatINR(ccSpend)}**.`,
      tag: ccRatio > 25 ? 'High Usage' : 'Moderate Usage',
      color: ccRatio > 25 ? 'red' : 'green'
    },
    {
      title: 'Debt EMI Load',
      icon: <StockOutlined className="text-xl text-red-400" />,
      body: `Loans and EMIs constitute **${emiRatio.toFixed(1)}%** of your monthly cash flow, totaling **${formatINR(emiSpend)}**.`,
      tag: emiRatio > 35 ? 'Heavy Load' : 'Stable Load',
      color: emiRatio > 35 ? 'red' : 'green'
    },
    {
      title: 'Max Historical Spike',
      icon: <ThunderboltOutlined className="text-xl text-yellow-500" />,
      body: `The largest month-over-month spending surge occurred in **${maxSpikeMonth}**, jumping by **${maxSpikePct.toFixed(0)}%** vs the previous month.`,
      tag: 'Spike Detected',
      color: 'red'
    },
    {
      title: 'Financial Liquidity Buffer',
      icon: <HistoryOutlined className="text-xl text-teal-400" />,
      body: `Your total accumulated savings can support **${bufferMonths.toFixed(1)} months** of your average monthly spend in case of emergencies.`,
      tag: `${bufferMonths.toFixed(1)} Mo Cover`,
      color: bufferMonths >= 3 ? 'green' : 'gold'
    }
  ];

  return (
    <Row gutter={[16, 16]}>
      {insightsList.map((ins, idx) => (
        <Col xs={24} sm={12} xl={6} key={idx}>
          <Card
            className="bg-dark-card border-dark-border text-white shadow-xl h-full flex flex-col justify-between hover:border-indigo-500/50 transition-colors duration-300"
            styles={{ body: { display: 'flex', flexDirection: 'column', height: '100%', justifyContent: 'space-between', padding: 20 } }}
          >
            <div>
              <div className="flex items-center gap-3 mb-3">
                <div className="bg-white/5 p-2 rounded-xl flex items-center justify-center leading-none">
                  {ins.icon}
                </div>
                <h4 className="text-sm font-bold text-gray-100 m-0">{ins.title}</h4>
              </div>
              <p className="text-xs text-gray-300 leading-relaxed font-medium mb-4">
                <BoldText text={ins.body} strongClassName="text-white" />
              </p>
            </div>
            <div>
              <Tag color={ins.color} className="font-bold border-none text-[10px] uppercase tracking-wider py-0.5 px-2 rounded">
                {ins.tag}
              </Tag>
            </div>
          </Card>
        </Col>
      ))}
    </Row>
  );
}
