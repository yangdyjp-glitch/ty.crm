import { Link, useSearchParams } from 'react-router-dom'
import PageHead from '../components/PageHeader'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Card, Col, Row, Segmented, Table, Tag, type TableColumnsType } from 'antd'
import client from '../api/client'
import { apiErrorMessage } from '../api/errors'
import { CURRENCY_LABEL, CUSTOMER_STATUS_LABEL, CUSTOMER_STATUS_STYLE, fmtMoney, ORDER_STATUS_LABEL, fmtDate } from '../api/types'
import { moneyIn, moneyOut } from '../api/money'
import { COL, smallTableProps } from '../components/tableLayout'
import { sortChannelLeadStats } from '../utils/channelSort'

type TrendPoint = { date: string; label: string; leads: number; signed: number }
type TrendRange = 15 | 30
type MoneyField = 'receivableAmount' | 'paidAmount'
type MoneyByCurrencyRow = {
  currency: string
  _sum?: Partial<Record<MoneyField, number | string | null>>
}
type LeadCountRow = {
  key?: string
  productId?: number
  ownerUserId?: number
  name: string
  type?: string
  category?: string | null
  customerCount?: number
  signedCount: number
  sharedCustomerCount?: number
  sharedSignedCount?: number
}
type StatusCountRow = { mainStatus: string; _count: number }
type ReferralSummaryRow = {
  currency: string
  collectionStatus: string
  _count: number
  _sum?: { commissionAmount?: number | string | null }
}

type DashboardData =
  | {
      role: 'ADMIN'
      counts: {
        custTotal: number
        newToday: number
        newMonth: number
        signedMonth: number
        problem: number
        pendingReview: number
        pendingPay: number
      }
      leadStats: {
        channels: LeadCountRow[]
        products: LeadCountRow[]
        sales: LeadCountRow[]
      }
      trend: TrendPoint[]
    }
  | {
      role: 'SALES'
      counts: { myCustomers: number; overdue: number; signedMonth: number }
      byCurrency: { orders: MoneyByCurrencyRow[] }
    }
  | {
      role: 'BUSINESS_SUPERVISOR'
      counts: {
        registeredTotal: number
        registeredMonth: number
        myCustomers: number
        overdue: number
        signedMonth: number
      }
      byCurrency: { orders: MoneyByCurrencyRow[] }
      byStatus: StatusCountRow[]
    }
  | { role: 'DOWNSTREAM_SALES'; referrals: ReferralSummaryRow[] }
  | { role: 'MARKET'; counts: { total: number; newMonth: number }; byStatus: StatusCountRow[] }


function SectionTitle({ eyebrow, title }: { eyebrow: string; title: string }) {
  return <h2 className="crm-section-title" title={eyebrow}>{title}</h2>
}

function Stat({ title, value, unit, color }: { title: string; value: ReactNode; unit?: string; color: string }) {
  return (
    <Card className="crm-stat" size="small">
      <div className="crm-stat-label">{title}</div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 4, flexWrap: 'wrap' }}>
        <span className="crm-stat-value" style={{ color }}>{value}</span>
        {unit && <span className="crm-stat-unit">{unit}</span>}
      </div>
    </Card>
  )
}

function MoneyByCurrency({
  rows,
  fields,
}: {
  rows: MoneyByCurrencyRow[]
  fields: [MoneyField, string, ('in' | 'out')?][]
}) {
  return (
    <Table<MoneyByCurrencyRow>
      {...smallTableProps}
      pagination={false}
      rowKey={(r) => r.currency}
      dataSource={rows || []}
      columns={[
        { title: '币种', dataIndex: 'currency', width: COL.currency, render: (c) => <b>{CURRENCY_LABEL[c] || c}</b> },
        ...fields.map(([key, title, tone]) => ({
          title,
          width: COL.money,
          align: 'right' as const,
          render: (_: unknown, r: MoneyByCurrencyRow) => {
            const val = r._sum?.[key]
            return tone === 'in' ? moneyIn(val) : tone === 'out' ? moneyOut(val) : fmtMoney(val)
          },
        })),
      ]}
    />
  )
}

type ChannelCustomer = { id: number; customerNo: string; realName?: string | null; name: string }
type ChannelRecord = (ChannelCustomer & { createdAt: string; mainStatus: string }) | {
  id: number; orderNo: string; signedAt: string; signedCustomerName?: string | null
  status: string; product: { name: string }; customer: ChannelCustomer
}

function channelCount(kind: 'customers' | 'orders') {
  return (value: number, row: LeadCountRow) => row.key ? (
    <Link to={'?' + new URLSearchParams({ channel: row.key, kind })}
      aria-label={row.type + ' · ' + row.name + (kind === 'customers' ? '客户线索 ' : '签约订单 ') + value}
      style={{ textDecoration: 'underline', textUnderlineOffset: 3, padding: '6px 0 6px 12px' }}>
      {value}
    </Link>
  ) : value
}

function ChannelRecords({ row, kind }: { row: LeadCountRow; kind: 'customers' | 'orders' }) {
  const [params, setParams] = useSearchParams()
  const page = Number(params.get('page') || 1)
  const [data, setData] = useState<{ total: number; items: ChannelRecord[] }>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const orders = kind === 'orders'
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setData(undefined)
    void client.get<{ total: number; items: ChannelRecord[] }>('/reports/channel-records', {
      params: { channel: row.key, kind, page }, noCache: true, signal: controller.signal,
    }).then(response => { if (!controller.signal.aborted) setData(response.data) })
      .catch(err => { if (!controller.signal.aborted) setError(apiErrorMessage(err, '渠道明细加载失败')) })
    return () => controller.abort()
  }, [row.key, kind, page, retry])
  const count = data?.total ?? (orders ? row.signedCount : row.customerCount)
  const customerLink = (_: unknown, record: ChannelRecord) => {
    const c = 'customer' in record ? record.customer : record
    return <Link to={'/customers/' + c.id}>{('signedCustomerName' in record && record.signedCustomerName) || c.realName || c.name}</Link>
  }
  const columns: TableColumnsType<ChannelRecord> = orders ? [
    { title: '订单号', dataIndex: 'orderNo', render: (no, r) => <Link to={'/orders/' + r.id}>{no}</Link> },
    { title: '签约姓名', render: customerLink },
    { title: '项目', dataIndex: ['product', 'name'] },
    { title: '签约时间', dataIndex: 'signedAt', render: fmtDate },
    { title: '状态', dataIndex: 'status', render: v => ORDER_STATUS_LABEL[v] || v },
  ] : [
    { title: '客户编号', dataIndex: 'customerNo' },
    { title: '客户姓名', render: customerLink },
    { title: '客户称呼', dataIndex: 'name' },
    { title: '登记时间', dataIndex: 'createdAt', render: fmtDate },
    { title: '状态', dataIndex: 'mainStatus', render: v => CUSTOMER_STATUS_LABEL[v] || v },
  ]
  return <>
    <PageHead title={orders ? '签约订单' : '客户线索'} />
    <Card title={row.type + ' · ' + row.name + ' · ' + count + (orders ? ' 单' : ' 位')}
      extra={<Link to="/">返回数据总览</Link>}>
      {error ? <Alert type="error" message={error} action={<Button onClick={() => setRetry(n => n + 1)}>重试</Button>} /> :
        <Table<ChannelRecord> rowKey="id" loading={!data} dataSource={data?.items} columns={columns}
          pagination={{ pageSize: 25, current: page, total: count, showSizeChanger: false,
            onChange: n => setParams({ channel: row.key!, kind, page: String(n) }) }} />}
    </Card>
  </>
}

function LeadCountTable({
  rows,
  rowKey,
  nameTitle,
  extraColumns = [],
  showCustomerCount = true,
  showSharedCounts = false,
}: {
  rows: LeadCountRow[]
  rowKey: (r: LeadCountRow) => string | number
  nameTitle: string
  extraColumns?: TableColumnsType<LeadCountRow>
  showCustomerCount?: boolean
  showSharedCounts?: boolean
}) {
  return (
    <Table<LeadCountRow>
      {...smallTableProps}
      pagination={false}
      rowKey={rowKey}
      dataSource={rows || []}
      columns={[
        ...extraColumns,
        { title: nameTitle, dataIndex: 'name', width: COL.name },
        ...(showCustomerCount
          ? [{ title: '客户线索数', dataIndex: 'customerCount', width: COL.count, align: 'right' as const, render: channelCount('customers') }]
          : []),
        { title: '签约数', dataIndex: 'signedCount', width: COL.count, align: 'right', render: channelCount('orders') },
        ...(showSharedCounts ? [
          { title: '其中共同客户', dataIndex: 'sharedCustomerCount', width: COL.count, align: 'right' as const },
          { title: '其中共同签约', dataIndex: 'sharedSignedCount', width: COL.count, align: 'right' as const },
        ] : []),
      ]}
    />
  )
}

function TrendChart({ rows }: { rows: TrendPoint[] }) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [chartWidth, setChartWidth] = useState(960)
  const data = rows || []

  useEffect(() => {
    const node = wrapRef.current
    if (!node) return

    const syncWidth = () => {
      const next = Math.round(node.clientWidth)
      if (next > 0) setChartWidth(next)
    }

    syncWidth()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncWidth)
      return () => window.removeEventListener('resize', syncWidth)
    }

    const observer = new ResizeObserver(syncWidth)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  if (!data.length) return <div style={{ color: '#9ca3af', padding: 24 }}>暂无数据</div>

  const width = chartWidth
  const height = 318
  const left = 56
  const right = 28
  const top = 30
  const bottom = data.length > 18 ? 68 : 50
  const plotW = width - left - right
  const plotH = height - top - bottom
  const maxRaw = Math.max(1, ...data.flatMap((d) => [d.leads || 0, d.signed || 0]))
  const rawStep = maxRaw / 4
  const stepPower = Math.pow(10, Math.floor(Math.log10(rawStep)))
  const stepRatio = rawStep / stepPower
  const stepUnit = stepRatio <= 1.5 ? 1 : stepRatio <= 2 ? 2 : stepRatio <= 2.5 ? 2.5 : stepRatio <= 5 ? 5 : 10
  const tickStep = maxRaw <= 4 ? 1 : stepUnit * stepPower
  const maxValue = maxRaw <= 4 ? 4 : tickStep * Math.ceil(maxRaw / tickStep)
  const slotWidth = plotW / data.length
  const groupWidth = Math.min(38, slotWidth * 0.72)
  const barGap = Math.min(4, groupWidth * 0.14)
  const barWidth = Math.max(1.5, (groupWidth - barGap) / 2)
  const xAt = (index: number) => left + slotWidth * (index + 0.5)
  const yAt = (value: number) => top + plotH - (plotH * value) / maxValue
  const gridStep = data.length <= 15 ? 1 : 5
  const yTicks = Array.from({ length: Math.floor(maxValue / tickStep) + 1 }, (_, i) => maxValue - i * tickStep)
  const formatTick = (value: number) => Number(value.toFixed(2)).toLocaleString('zh-CN')
  const tiltXLabels = data.length > 18

  return (
    <div ref={wrapRef} style={{ width: '100%', minHeight: 314, padding: '8px 14px 16px' }}>
      <svg viewBox={`0 0 ${width} ${height}`} style={{ display: 'block', width: '100%', height }}>
        <defs>
          <linearGradient id="trendLeadBar" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#a85d7b" />
            <stop offset="100%" stopColor="#773453" />
          </linearGradient>
          <linearGradient id="trendSignedBar" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#d4a52c" />
            <stop offset="100%" stopColor="#906019" />
          </linearGradient>
        </defs>
        <rect x={left} y={top} width={plotW} height={plotH} rx="10" fill="#fcf9fa" />
        <text x={left} y={18} fill="#64748b" fontSize="12">客户数量</text>
        {yTicks.map((tick) => {
          const y = yAt(tick)
          return (
            <g key={tick}>
              <line x1={left} y1={y} x2={width - right} y2={y} stroke={tick === 0 ? '#d4bb63' : '#ece3e7'} strokeWidth="1" vectorEffect="non-scaling-stroke" />
              <text x={left - 10} y={y + 4} textAnchor="end" fill="#7c8797" fontSize="12">{formatTick(tick)}</text>
            </g>
          )
        })}
        {data.map((d, i) => (
          (i % gridStep === 0 || i === data.length - 1) && (
            <line
              key={`grid-${d.date}`}
              x1={xAt(i)}
              y1={top}
              x2={xAt(i)}
              y2={height - bottom}
              stroke="#f3ebef"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          )
        ))}
        {data.map((d, i) => (
          <g key={d.date}>
            <rect
              x={xAt(i) - barGap / 2 - barWidth}
              y={yAt(d.leads || 0)}
              width={barWidth}
              height={top + plotH - yAt(d.leads || 0)}
              fill="url(#trendLeadBar)"
            >
              <title>{`${d.label} 线索数量：${d.leads || 0}`}</title>
            </rect>
            <rect
              x={xAt(i) + barGap / 2}
              y={yAt(d.signed || 0)}
              width={barWidth}
              height={top + plotH - yAt(d.signed || 0)}
              fill="url(#trendSignedBar)"
            >
              <title>{`${d.label} 签单数量：${d.signed || 0}`}</title>
            </rect>
            <text
              x={xAt(i)}
              y={height - (tiltXLabels ? 28 : 18)}
              textAnchor={tiltXLabels ? 'end' : 'middle'}
              fill="#7c8797"
              fontSize={tiltXLabels ? '10' : '11'}
              transform={tiltXLabels ? `rotate(-42 ${xAt(i)} ${height - 28})` : undefined}
            >
              {d.label}
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}

export default function Dashboard() {
  const [params] = useSearchParams()
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [trendDays, setTrendDays] = useState<TrendRange>(30)
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    void client.get<DashboardData>('/reports/dashboard', { noCache: true, signal: controller.signal })
      .then((response) => {
        if (!active) return
        setData(response.data)
        setLoadError('')
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return
        setData(null)
        setLoadError(apiErrorMessage(error, '数据总览加载失败'))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [reloadKey])

  const retry = () => {
    setLoadError('')
    setLoading(true)
    setReloadKey((current) => current + 1)
  }

  if (loading) {
    return (
      <div style={{ minHeight: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
        <div className="desk-loading" role="status">正在加载…</div>
        <span>正在加载数据总览…</span>
      </div>
    )
  }
  if (loadError) {
    return (
      <Alert
        type="error"
        showIcon
        message="数据总览加载失败"
        description={loadError}
        action={<Button size="small" onClick={retry}>重试</Button>}
      />
    )
  }
  if (!data) {
    return (
      <Alert
        type="warning"
        showIcon
        message="暂无可显示的数据"
        action={<Button size="small" onClick={retry}>重新加载</Button>}
      />
    )
  }

  if (data.role === 'ADMIN') {
    const c = data.counts
    const trendRows = (data.trend || []).slice(-trendDays)
    const channelLeadStats = sortChannelLeadStats(data.leadStats?.channels)
    const channel = channelLeadStats.find(row => row.key === params.get('channel'))
    const kind = params.get('kind')
    if (channel && (kind === 'orders' || kind === 'customers')) {
      return <ChannelRecords key={channel.key + kind} row={channel} kind={kind} />
    }
    const cards: [string, number, string, string][] = [
      ['客户总数', c.custTotal, '位', '#773453'],
      ['今日新增', c.newToday, '', '#773453'],
      ['本月新增', c.newMonth, '', '#773453'],
      ['本月签约', c.signedMonth, '单', '#906019'],
      ['待审核分成', c.pendingReview, '', '#996123'],
      ['待确认收款', c.pendingPay, '', '#167153'],
      ['问题客户', c.problem, '', '#ef4444'],
    ]
    return (
      <div>
        <PageHead eyebrow="总览 · OVERVIEW" title="数据总览" />
        <div className="crm-metrics">
          {cards.map(([t, v, unit, color]) => (
            <div key={t}>
              <Stat title={t} value={v} unit={unit} color={color} />
            </div>
          ))}
        </div>
        <SectionTitle eyebrow="TREND" title={`线索与签单趋势（近${trendDays}天）`} />
        <Card size="small" styles={{ body: { padding: 0, overflow: 'hidden' } }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', padding: '14px 16px 8px', borderBottom: '1px solid #e6e0e3' }}>
            <div style={{ display: 'flex', gap: 18, alignItems: 'center', color: '#334155', fontSize: 13 }}>
              <span><i style={{ display: 'inline-block', width: 12, height: 12, background: '#773453', marginRight: 7, verticalAlign: 'middle' }} />线索数量</span>
              <span><i style={{ display: 'inline-block', width: 12, height: 12, background: '#906019', marginRight: 7, verticalAlign: 'middle' }} />签单数量</span>
            </div>
            <Segmented
              size="small"
              value={trendDays}
              onChange={(value) => setTrendDays(value as TrendRange)}
              options={[
                { label: '近30天', value: 30 },
                { label: '近15天', value: 15 },
              ]}
            />
          </div>
          <TrendChart rows={trendRows} />
        </Card>
        <SectionTitle eyebrow="CHANNELS" title="按渠道统计客户线索" />
        <Card size="small">
          <LeadCountTable
            rows={channelLeadStats}
            rowKey={(r) => r.key ?? r.name}
            nameTitle="渠道"
            extraColumns={[{ title: '类型', dataIndex: 'type', width: COL.type }]}
          />
        </Card>
        <SectionTitle eyebrow="PRODUCTS" title="按产品统计客户线索" />
        <Card size="small">
          <LeadCountTable
            rows={data.leadStats?.products}
            rowKey={(r) => r.productId ?? r.name}
            nameTitle="产品"
            extraColumns={[{ title: '类别', dataIndex: 'category', width: COL.type, render: (v: string) => v || '—' }]}
            showCustomerCount={false}
          />
        </Card>
        <SectionTitle eyebrow="SALES" title="按销售统计客户线索" />
        <Card size="small">
          <LeadCountTable
            rows={data.leadStats?.sales}
            rowKey={(r) => r.ownerUserId ?? r.name}
            nameTitle="销售"
            showSharedCounts
          />
        </Card>
      </div>
    )
  }

  if (data.role === 'SALES') {
    const c = data.counts
    return (
      <div>
        <PageHead eyebrow="总览 · OVERVIEW" title="我的业绩" />
        <Row gutter={[14, 10]}>
          <Col xs={12} lg={8}><Stat title="我的客户" value={c.myCustomers} unit="位" color="#773453" /></Col>
          <Col xs={12} lg={8}><Stat title="逾期未跟进" value={c.overdue} color="#ef4444" /></Col>
          <Col xs={12} lg={8}><Stat title="本月签约" value={c.signedMonth} unit="单" color="#773453" /></Col>
        </Row>
        <SectionTitle eyebrow="FINANCE" title="我的订单金额（分币种）" />
        <Card size="small">
          <MoneyByCurrency rows={data.byCurrency?.orders} fields={[['receivableAmount', '应收'], ['paidAmount', '已收', 'in']]} />
        </Card>
      </div>
    )
  }

  if (data.role === 'BUSINESS_SUPERVISOR') {
    const c = data.counts
    const cards: [string, number, string, string][] = [
      ['我登记的线索', c.registeredTotal, '位', '#773453'],
      ['本月登记', c.registeredMonth, '', '#773453'],
      ['负责客户', c.myCustomers, '位', '#773453'],
      ['逾期未跟进', c.overdue, '', '#ef4444'],
      ['本月签约', c.signedMonth, '单', '#906019'],
    ]
    return (
      <div>
        <PageHead eyebrow="总览 · OVERVIEW" title="营业主管总览" />
        <div className="crm-metrics">
          {cards.map(([t, v, unit, color]) => (
            <div key={t}>
              <Stat title={t} value={v} unit={unit} color={color} />
            </div>
          ))}
        </div>
        <SectionTitle eyebrow="FINANCE" title="负责订单金额（分币种）" />
        <Card size="small">
          <MoneyByCurrency rows={data.byCurrency?.orders} fields={[['receivableAmount', '应收'], ['paidAmount', '已收', 'in']]} />
        </Card>
        <SectionTitle eyebrow="STATUS" title="登记线索按状态分布" />
        <Card size="small">
          {data.byStatus.map((s) => (
            <Tag key={s.mainStatus} style={{ ...CUSTOMER_STATUS_STYLE[s.mainStatus], marginBottom: 8, fontSize: 14, padding: '2px 10px' }}>
              {CUSTOMER_STATUS_LABEL[s.mainStatus]}：{s._count}
            </Tag>
          ))}
        </Card>
      </div>
    )
  }

  if (data.role === 'DOWNSTREAM_SALES') {
    return (
      <div>
        <PageHead eyebrow="总览 · OVERVIEW" title="我的转介绍收佣" />
        <Card size="small">
          <Table<ReferralSummaryRow>
            {...smallTableProps}
            pagination={false}
            rowKey={(r) => r.currency + r.collectionStatus}
            dataSource={data.referrals || []}
            columns={[
              { title: '币种', dataIndex: 'currency', width: COL.currency, render: (c) => <b>{CURRENCY_LABEL[c]}</b> },
              { title: '状态', dataIndex: 'collectionStatus', width: COL.status, render: (s) => (s === 'COLLECTED' ? '已收款' : '待收款') },
              { title: '笔数', dataIndex: '_count', width: COL.count },
              { title: '金额', width: COL.money, align: 'right', render: (_, r) => fmtMoney(r._sum?.commissionAmount) },
            ]}
          />
        </Card>
      </div>
    )
  }

  const c = data.counts
  return (
    <div>
      <PageHead eyebrow="总览 · OVERVIEW" title="我登记的线索" />
      <Row gutter={[14, 10]}>
        <Col xs={12} lg={8}><Stat title="我登记的客户" value={c.total} unit="位" color="#773453" /></Col>
        <Col xs={12} lg={8}><Stat title="本月登记" value={c.newMonth} color="#773453" /></Col>
      </Row>
      <SectionTitle eyebrow="STATUS" title="按状态分布" />
      <Card size="small">
        {data.byStatus.map((s) => (
          <Tag key={s.mainStatus} style={{ ...CUSTOMER_STATUS_STYLE[s.mainStatus], marginBottom: 8, fontSize: 14, padding: '2px 10px' }}>
            {CUSTOMER_STATUS_LABEL[s.mainStatus]}：{s._count}
          </Tag>
        ))}
      </Card>
    </div>
  )
}
