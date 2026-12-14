import { useSavedRow } from '../components/useSavedRow'
import { ListPage } from '../components/PageHeader'
import { useLocation } from 'react-router-dom'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal, Select, Space, Table, Tabs, Tag, message } from 'antd'
import client from '../api/client'
import { apiErrorMessage } from '../api/errors'
import { ActionBtn, DeleteBtn } from '../components/Actions'
import CustomerSearch from '../components/CustomerSearch'
import { COL, scrollTableProps } from '../components/tableLayout'
import { filterByCustomer, type CustomerSearchIdentity } from '../utils/customerSearch'
import {
  COMMISSION_STATUS_COLOR,
  COMMISSION_STATUS_LABEL,
  CURRENCY_LABEL,
  FUND_MODE_LABEL,
  fmtMoney,
} from '../api/types'

type MoneyValue = number | string

interface CommissionRow {
  id: number
  recordKey: string
  customer?: CustomerSearchIdentity | null
  order?: { orderNo?: string | null; signedCustomerName?: string | null } | null
  paymentId?: number | null
  paymentNo?: string | null
  paymentRemark?: string | null
  channelNameSnapshot?: string | null
  fundSettlementMode: string
  currency: string
  payableAmount: MoneyValue
  paidAmount: MoneyValue
  status: string
  displayStatus?: string
  suspended?: boolean
  isPaymentInstallment?: boolean
  parentStatus?: string
  parentPaidAmount?: MoneyValue
  installmentIndex?: number
}

interface CashAccountRow {
  orderId: number
  customerName: string
  customer?: CustomerSearchIdentity
  signedCustomerName?: string | null
  channelName?: string | null
  rebateStatus: string
  fundSettlementMode: string
  currency: string
  contractAmount: MoneyValue
  actualReceived: MoneyValue
  balance: MoneyValue
}

interface ListResponse<T> {
  items: T[]
  total: number
}

interface PayResponse {
  paymentNo?: string | null
  payable: MoneyValue
  offset: MoneyValue
  cashOut: MoneyValue
}

type CommissionAction = 'pay' | 'review' | 'resume' | 'suspend' | 'cancel'
const EMPTY_FILTER = '__EMPTY__'

async function requestCommissions(selectedStatus?: string, signal?: AbortSignal) {
  const { data } = await client.get<ListResponse<CommissionRow>>('/commissions', {
    params: { all: 1, status: selectedStatus },
    signal,
    noCache: true,
  })
  return data
}

async function requestCashAccounts(signal?: AbortSignal) {
  const { data } = await client.get<ListResponse<CashAccountRow>>(
    '/commissions/cash-accounts',
    { params: { all: 1 }, signal, noCache: true },
  )
  return data
}

const CONFIRMABLE_STATUS = ['PENDING_REVIEW', 'PENDING_PAYMENT']
const FINAL_STATUS = ['PAID', 'CANCELLED', 'SELF_DEDUCTED']
const REBATE_STATUS_COLOR: Record<string, string> = {
  未到账: 'default',
  未自扣: 'red',
  部分自扣: 'gold',
  已自扣: 'blue',
  未返佣: 'red',
  部分返佣: 'orange',
  已部分返佣: 'orange',
  已返佣: 'green',
  无返佣: 'green',
  已取消: 'red',
}
const rebateStatusLabel = (status: string) =>
  status === '部分返佣' ? '已部分返佣' : status
const isSelfDeducted = (r: CommissionRow) =>
  r.fundSettlementMode === 'AGENT_NET' || r.status === 'SELF_DEDUCTED'

const canConfirmPayment = (r: CommissionRow) =>
  r.fundSettlementMode === 'COMPANY_REBATE' &&
  CONFIRMABLE_STATUS.includes(r.status) &&
  Number(r.payableAmount) > Number(r.paidAmount) &&
  !r.suspended

// Keep the original settlement snapshot and its filter key for audit.
function settlementChannelLabel(name?: string | null) {
  return name === '行知学园（大连、广州）' ? '行知学园（历史分成）' : name
}

function filterValue(v: unknown) {
  return v == null || v === '' ? EMPTY_FILTER : String(v)
}

function filterText(v: unknown) {
  return v == null || v === '' ? '—' : String(v)
}

function uniqueFilters<T>(rows: T[], getValue: (row: T) => unknown, getText: (row: T) => unknown = getValue) {
  const seen = new Map<string, string>()
  rows.forEach((row) => {
    const value = filterValue(getValue(row))
    if (!seen.has(value)) seen.set(value, filterText(getText(row)))
  })
  return Array.from(seen.entries())
    .sort(([, a], [, b]) => a.localeCompare(b, 'zh-CN'))
    .map(([value, text]) => ({ value, text }))
}

export default function Commissions() {
  const location=useLocation()
  const pending=new URLSearchParams(location.search).get('tab')==='pending'
  return <CommissionList key={location.key} pending={pending} />
}

function CommissionList({pending}:{pending:boolean}) {
  const [activeTab, setActiveTab] = useState(pending?'settlement':'cash')
  const [search, setSearch] = useState('')
  const [data, setData] = useState<ListResponse<CommissionRow>>({ items: [], total: 0 })
  const [status, setStatus] = useState<string|undefined>(pending?'PENDING_REVIEW':undefined)
  const feedback = useSavedRow()
  const [loading, setLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)
  const [cashData, setCashData] = useState<ListResponse<CashAccountRow>>({ items: [], total: 0 })
  const [cashLoading, setCashLoading] = useState(true)
  const [cashReloadKey, setCashReloadKey] = useState(0)
  const settlementRequestId = useRef(0)
  const cashRequestId = useRef(0)

  const load = () => {
    setLoading(true)
    setReloadKey((key) => key + 1)
  }

  const loadCash = () => {
    // Invalidate even when payment finishes after the user switches tabs.
    setCashLoading(true)
    setCashReloadKey((key) => key + 1)
  }

  useEffect(() => {
    if (activeTab !== 'settlement') return
    const controller = new AbortController()
    const requestId = ++settlementRequestId.current
    void requestCommissions(status, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted && requestId === settlementRequestId.current) {
          setData(response)
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && requestId === settlementRequestId.current) {
          message.error(apiErrorMessage(error, '分成数据加载失败'))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === settlementRequestId.current) {
          setLoading(false)
        }
      })
    return () => controller.abort()
  }, [activeTab, reloadKey, status])

  useEffect(() => {
    if (activeTab !== 'cash') return
    const controller = new AbortController()
    const requestId = ++cashRequestId.current
    void requestCashAccounts(controller.signal)
      .then((response) => {
        if (!controller.signal.aborted && requestId === cashRequestId.current) {
          setCashData(response)
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && requestId === cashRequestId.current) {
          message.error(apiErrorMessage(error, '现金账目加载失败'))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === cashRequestId.current) {
          setCashLoading(false)
        }
      })
    return () => controller.abort()
  }, [activeTab, cashReloadKey])

  const changeStatus = (nextStatus?: string) => {
    if (nextStatus === status) return
    setLoading(true)
    setStatus(nextStatus)
  }

  const act = async (row: CommissionRow, action: CommissionAction) => {
    try {
      const endpoint =
        action === 'pay' && row.paymentId
          ? `/commissions/${row.id}/pay-installment/${row.paymentId}`
          : `/commissions/${row.id}/${action}`
      const { data: res } = await client.post<PayResponse>(endpoint)
      feedback.confirm(row.recordKey)
      if (action === 'pay') {
        const paymentText = res.paymentNo ? `（${res.paymentNo}）` : ''
        message.success(`已确认支付${paymentText}：应付 ${fmtMoney(res.payable)}，往来抵扣 ${fmtMoney(res.offset)}，实付现金 ${fmtMoney(res.cashOut)}`)
        loadCash()
      } else {
        message.success('已更新')
      }
      load()
    } catch (e: unknown) {
      message.error(apiErrorMessage(e, '操作失败'))
    }
  }

  const doRemove = async (id: number) => {
    try {
      await client.delete(`/commissions/${id}`)
      message.success('已删除')
      load()
      loadCash()
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '删除失败'))
    }
  }

  const visibleCommissions = useMemo(() => filterByCustomer(data.items, search), [data.items, search])
  const visibleAccounts = useMemo(() => filterByCustomer(cashData.items, search), [cashData.items, search])
  const settlementChannelFilters = useMemo(
    () => uniqueFilters(data.items, (r) => r.channelNameSnapshot, (r) => settlementChannelLabel(r.channelNameSnapshot)),
    [data.items],
  )
  const settlementFundModeFilters = useMemo(
    () => uniqueFilters(data.items, (r) => r.fundSettlementMode, (r) => FUND_MODE_LABEL[r.fundSettlementMode] || r.fundSettlementMode),
    [data.items],
  )
  const settlementCurrencyFilters = useMemo(
    () => uniqueFilters(data.items, (r) => r.currency, (r) => CURRENCY_LABEL[r.currency] || r.currency),
    [data.items],
  )
  const cashChannelFilters = useMemo(
    () => uniqueFilters(cashData.items, (r) => r.channelName, (r) => settlementChannelLabel(r.channelName)),
    [cashData.items],
  )
  const cashRebateStatusFilters = useMemo(
    () => uniqueFilters(
      cashData.items,
      (r) => r.rebateStatus,
      (r) => rebateStatusLabel(r.rebateStatus),
    ),
    [cashData.items],
  )
  const cashFundModeFilters = useMemo(
    () => uniqueFilters(cashData.items, (r) => r.fundSettlementMode, (r) => FUND_MODE_LABEL[r.fundSettlementMode] || r.fundSettlementMode),
    [cashData.items],
  )
  const cashCurrencyFilters = useMemo(
    () => uniqueFilters(cashData.items, (r) => r.currency, (r) => CURRENCY_LABEL[r.currency] || r.currency),
    [cashData.items],
  )

  const settlementTable = (
    <>
      <Space style={{ marginBottom: 16 }}>
        <Select
          aria-label="按结算状态筛选" popupMatchSelectWidth={218}
          className="crm-filter-trigger" classNames={{ popup: { root: 'crm-filter-menu' } }} listItemHeight={36} listHeight={324}
          allowClear
          placeholder="状态筛选"
          style={{ width: 160 }}
          value={status}
          onChange={changeStatus}
          options={Object.entries(COMMISSION_STATUS_LABEL).map(([k, v]) => ({ value: k, label: v }))}
        />
      </Space>
      <Table
        {...scrollTableProps}
        className="settlement-list-table full-height-list-table"
        rowKey="recordKey"
        rowClassName={row => feedback.highlight(row.recordKey)}
        loading={loading}
        dataSource={visibleCommissions}
        columns={[
          { title: '客户', width: COL.person, render: (_, r) => r.customer?.name },
          {
            title: '订单 / 收款',
            width: COL.no,
            render: (_, r) => (
              <div>
                <div>{r.order?.orderNo}</div>
                {r.paymentId && (
                  <div style={{ color: '#6b7280', fontSize: 12 }}>
                    {r.paymentRemark || '分笔收款'} · {r.paymentNo}
                  </div>
                )}
              </div>
            ),
          },
          {
            title: '渠道(快照)',
            dataIndex: 'channelNameSnapshot',
            render: settlementChannelLabel,
            width: COL.channel,
            filters: settlementChannelFilters,
            filterSearch: true,
            onFilter: (value, r) => filterValue(r.channelNameSnapshot) === value,
          },
          {
            title: '资金模式',
            dataIndex: 'fundSettlementMode',
            width: COL.mode,
            filters: settlementFundModeFilters,
            onFilter: (value, r) => filterValue(r.fundSettlementMode) === value,
            render: (m) => FUND_MODE_LABEL[m],
          },
          {
            title: '币种',
            dataIndex: 'currency',
            width: COL.currency,
            filters: settlementCurrencyFilters,
            onFilter: (value, r) => filterValue(r.currency) === value,
            render: (c: string) => CURRENCY_LABEL[c] || c,
          },
          { title: '应付', dataIndex: 'payableAmount', width: COL.money, render: fmtMoney, align: 'right' },
          { title: '已付', dataIndex: 'paidAmount', width: COL.money, render: fmtMoney, align: 'right' },
          {
            title: '状态',
            width: COL.status,
            render: (_, r) => (
              <Space>
                <Tag color={COMMISSION_STATUS_COLOR[r.displayStatus ?? r.status]}>{COMMISSION_STATUS_LABEL[r.displayStatus ?? r.status]}</Tag>
                {r.suspended && <Tag color="red">挂起</Tag>}
              </Space>
            ),
          },
          {
            title: '操作',
            width: COL.actionWide,
            render: (_, r) => {
              if (isSelfDeducted(r) || r.displayStatus === 'NO_COMMISSION') {
                const displayStatus = r.displayStatus ?? r.status
                return <Tag color={COMMISSION_STATUS_COLOR[displayStatus]}>{COMMISSION_STATUS_LABEL[displayStatus]}</Tag>
              }

              if (r.isPaymentInstallment) {
                const parentIsFinal = FINAL_STATUS.includes(r.parentStatus ?? '')
                const showParentActions = r.installmentIndex === 0 && !parentIsFinal
                return (
                  <Space wrap>
                    {canConfirmPayment(r) && <ActionBtn tone="confirm" onClick={() => act(r, 'pay')}>确认支付</ActionBtn>}
                    {r.status === 'NOT_DUE' && <Tag>待对应收款到账</Tag>}
                    {r.status === 'PAID' && <Tag color="success">该笔已支付</Tag>}
                    {showParentActions &&
                      (r.suspended ? (
                        <ActionBtn tone="confirm" onClick={() => act(r, 'resume')}>解除挂起</ActionBtn>
                      ) : (
                        <ActionBtn tone="reject" onClick={() => act(r, 'suspend')}>挂起</ActionBtn>
                      ))}
                    {showParentActions && (
                      <ActionBtn
                        tone="reject"
                        onClick={() =>
                          Modal.confirm({ title: '确认取消该订单的全部分笔返佣？', onOk: () => act(r, 'cancel') })
                        }
                      >
                        取消
                      </ActionBtn>
                    )}
                    {showParentActions && <DeleteBtn disabled={Number(r.parentPaidAmount) > 0} onConfirm={() => doRemove(r.id)}>{Number(r.parentPaidAmount) > 0 ? '不可删除' : '删除'}</DeleteBtn>}
                  </Space>
                )
              }

              return (
                <Space wrap>
                  {canConfirmPayment(r) && <ActionBtn tone="confirm" onClick={() => act(r, 'pay')}>确认支付</ActionBtn>}
                  {!FINAL_STATUS.includes(r.status) &&
                    (r.suspended ? (
                      <ActionBtn tone="confirm" onClick={() => act(r, 'resume')}>解除挂起</ActionBtn>
                    ) : (
                      <ActionBtn tone="reject" onClick={() => act(r, 'suspend')}>挂起</ActionBtn>
                    ))}
                  {!FINAL_STATUS.includes(r.status) && (
                    <ActionBtn
                      tone="reject"
                      onClick={() =>
                        Modal.confirm({ title: '确认取消该分成？', onOk: () => act(r, 'cancel') })
                      }
                    >
                      取消
                    </ActionBtn>
                  )}
                  <DeleteBtn disabled={Number(r.paidAmount) > 0 || r.status === 'PAID'} onConfirm={() => doRemove(r.id)}>{Number(r.paidAmount) > 0 || r.status === 'PAID' ? '不可删除' : '删除'}</DeleteBtn>
                </Space>
              )
            },
          },
        ]}
      />
    </>
  )

  const cashTable = (
    <Table
      {...scrollTableProps}
      className="cash-accounts-table full-height-list-table"
      rowKey="orderId"
      loading={cashLoading}
      dataSource={visibleAccounts}
      columns={[
        { title: '客户名称', dataIndex: 'customerName', width: COL.person },
        {
          title: '渠道',
          dataIndex: 'channelName',
          render: settlementChannelLabel,
          width: COL.channel,
          filters: cashChannelFilters,
          filterSearch: true,
          onFilter: (value, r) => filterValue(r.channelName) === value,
        },
        {
          title: '返佣状态',
          dataIndex: 'rebateStatus',
          width: COL.status,
          filters: cashRebateStatusFilters,
          onFilter: (value, r) => filterValue(r.rebateStatus) === value,
          render: (s: string) => (
            <Tag color={REBATE_STATUS_COLOR[s]}>{rebateStatusLabel(s)}</Tag>
          ),
        },
        {
          title: '资金模式',
          dataIndex: 'fundSettlementMode',
          width: COL.mode,
          filters: cashFundModeFilters,
          onFilter: (value, r) => filterValue(r.fundSettlementMode) === value,
          render: (m: string) => FUND_MODE_LABEL[m],
        },
        {
          title: '币种',
          dataIndex: 'currency',
          width: COL.currency,
          filters: cashCurrencyFilters,
          onFilter: (value, r) => filterValue(r.currency) === value,
          render: (c: string) => CURRENCY_LABEL[c] || c,
        },
        { title: '合同金额', dataIndex: 'contractAmount', width: COL.money, render: fmtMoney, align: 'right' },
        { title: '实际入账', dataIndex: 'actualReceived', width: COL.money, render: fmtMoney, align: 'right' },
        { title: '当前结余', dataIndex: 'balance', width: COL.money, render: fmtMoney, align: 'right' },
      ]}
    />
  )

  return (
    <ListPage title="分成 / 账目" scope={activeTab === 'cash' ? '现金账目' : '分成结算'}
      count={(activeTab === 'cash' ? cashLoading : loading) ? null : (activeTab === 'cash' ? visibleAccounts.length : visibleCommissions.length) + ' 条'}>
    <Tabs
      activeKey={activeTab}
      tabBarExtraContent={<CustomerSearch value={search} onChange={setSearch} />}
      onChange={(key) => {
        if (key === 'cash') setCashLoading(true)
        else setLoading(true)
        setActiveTab(key)
      }}
      items={[
        { key: 'cash', label: '现金账目', children: cashTable },
        { key: 'settlement', label: '分成结算', children: settlementTable },
      ]}
    />
    </ListPage>
  )
}
