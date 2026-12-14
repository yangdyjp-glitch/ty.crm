import { useSavedRow } from '../components/useSavedRow'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import {
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  message,
} from 'antd'
import dayjs from 'dayjs'
import { ActionBtn, DeleteBtn } from '../components/Actions'
import { COL, scrollTableProps } from '../components/tableLayout'
import client from '../api/client'
import { apiErrorMessage } from '../api/errors'
import { useAuth } from '../auth/AuthContext'
import { CURRENCY_LABEL, PAYMENT_CONFIRM_LABEL, fmtDate, fmtMoney } from '../api/types'
import { moneyIn } from '../api/money'
import { filterByCustomer, type CustomerSearchIdentity } from '../utils/customerSearch'

type MoneyValue = number | string
type PaymentConfirmStatus = 'PENDING' | 'CONFIRMED' | 'PROBLEM'

interface ChannelSummary {
  name?: string | null
}

interface CustomerSummary extends CustomerSearchIdentity {
  id: number
  name: string
  channelNameSnapshot?: string | null
  channel?: ChannelSummary | null
  acquisitionChannel?: ChannelSummary | null
}

interface OrderSummary {
  id: number
  orderNo: string
  signedCustomerName?: string | null
  receivableAmount: MoneyValue
  paidAmount: MoneyValue
  unpaidAmount: MoneyValue
  status?: string
  customer?: { name?: string | null } | null
}

interface PaymentRow {
  id: number
  paymentNo: string
  createdAt: string
  confirmedAt?: string | null
  confirmStatus: PaymentConfirmStatus
  customer?: CustomerSummary | null
  order?: OrderSummary | null
  amount: MoneyValue
  currency: string
  method?: string | null
  remark?: string | null
}

interface OrderListResponse {
  items: OrderSummary[]
  total: number
}

interface CreatePaymentFormValues {
  orderId: number
  amount: number
}

interface EditPaymentFormValues {
  amount: number
  method?: string
  remark?: string
}

const EMPTY_FILTER = '__EMPTY__'

async function requestPayments(signal?: AbortSignal) {
  const { data } = await client.get<PaymentRow[]>('/payments', { signal })
  return data
}

function paymentChannelName(r: PaymentRow) {
  return r.customer?.channelNameSnapshot || r.customer?.channel?.name || r.customer?.acquisitionChannel?.name || '—'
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

function arrivalMonthValue(r: PaymentRow) {
  if (r.confirmStatus !== 'CONFIRMED') return EMPTY_FILTER
  return r.confirmedAt ? dayjs(r.confirmedAt).format('YYYY-MM') : '__CONFIRMED_WITHOUT_DATE__'
}

function monthFilters<T>(rows: T[], getValue: (row: T) => string) {
  const values = Array.from(new Set(rows.map(getValue)))
  return values
    .sort((a, b) => {
      if (a === EMPTY_FILTER) return 1
      if (b === EMPTY_FILTER) return -1
      return b.localeCompare(a)
    })
    .map((value) => ({ value, text: value === EMPTY_FILTER ? '未到账' : value === '__CONFIRMED_WITHOUT_DATE__' ? '已到账（日期未填）' : value }))
}

export default function Payments({ search, createButtonContainer }: {
  search: string
  createButtonContainer: HTMLDivElement | null
}) {
  const { user } = useAuth()
  const isAdmin = user?.role === 'ADMIN'
  const nav = useNavigate()
  const [rows, setRows] = useState<PaymentRow[]>([])
  const feedback = useSavedRow()
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [form] = Form.useForm<CreatePaymentFormValues>()
  const [orders, setOrders] = useState<OrderSummary[]>([])
  const [editTarget, setEditTarget] = useState<PaymentRow | null>(null)
  const [editForm] = Form.useForm<EditPaymentFormValues>()
  const requestIdRef = useRef(0)

  const load = () => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    void requestPayments()
      .then((data) => {
        if (requestId === requestIdRef.current) setRows(data)
      })
      .catch((error: unknown) => {
        if (requestId === requestIdRef.current) {
          message.error(apiErrorMessage(error, '收款数据加载失败'))
        }
      })
      .finally(() => {
        if (requestId === requestIdRef.current) setLoading(false)
      })
  }

  useEffect(() => {
    const controller = new AbortController()
    const requestId = ++requestIdRef.current
    void requestPayments(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted && requestId === requestIdRef.current) setRows(data)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && requestId === requestIdRef.current) {
          message.error(apiErrorMessage(error, '收款数据加载失败'))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === requestIdRef.current) setLoading(false)
      })
    return () => controller.abort()
  }, [])

  const openCreate = async () => {
    form.resetFields()
    const { data } = await client.get<OrderListResponse>('/orders', { params: { all: 1 } })
    setOrders(data.items.filter((order) => !['REFUNDED', 'CANCELLED'].includes(order.status ?? '')))
    setOpen(true)
  }

  const submit = async () => {
    const v = await form.validateFields()
    setSubmitting(true)
    try {
      const { data: created } = await client.post<{id?: number}>('/payments', v)
      feedback.confirm(created?.id)
      message.success('已录入收款（待管理员确认）')
      setOpen(false)
      load()
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '操作失败'))
    } finally {
      setSubmitting(false)
    }
  }

  const confirm = async (id: number) => {
    await client.post(`/payments/${id}/confirm`)
    feedback.confirm(id)
    message.success('已确认到账')
    load()
  }

  const openEdit = (r: PaymentRow) => {
    setEditTarget(r)
    editForm.setFieldsValue({
      amount: Number(r.amount),
      method: r.method ?? undefined,
      remark: r.remark ?? undefined,
    })
  }
  const submitEdit = async () => {
    const v = await editForm.validateFields()
    setSubmitting(true)
    try {
      await client.patch(`/payments/${editTarget!.id}`, v)
      feedback.confirm(editTarget?.id)
      message.success('已修改')
      setEditTarget(null)
      load()
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '操作失败'))
    } finally {
      setSubmitting(false)
    }
  }
  const doDelete = async (id: number) => {
    try {
      await client.delete(`/payments/${id}`)
      message.success('已删除')
      load()
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '删除失败'))
    }
  }

  const visiblePayments = useMemo(() => filterByCustomer(rows, search), [rows, search])
  const currencyFilters = useMemo(
    () => uniqueFilters(rows, (r) => r.currency, (r) => CURRENCY_LABEL[r.currency] || r.currency),
    [rows],
  )
  const confirmStatusFilters = useMemo(
    () => uniqueFilters(rows, (r) => r.confirmStatus, (r) => PAYMENT_CONFIRM_LABEL[r.confirmStatus] || r.confirmStatus),
    [rows],
  )
  const channelFilters = useMemo(
    () => uniqueFilters(rows, paymentChannelName),
    [rows],
  )
  const arrivalMonthFilters = useMemo(
    () => monthFilters(rows, arrivalMonthValue),
    [rows],
  )

  return (
    <div>
      {createButtonContainer && createPortal(
        <Button type="primary" onClick={openCreate}>录入收款</Button>,
        createButtonContainer,
      )}
      <Table
        {...scrollTableProps}
        className="payments-list-table full-height-list-table"
        rowKey="id"
        rowClassName={row => feedback.highlight(row.id)}
        loading={loading}
        dataSource={visiblePayments}
        columns={[
          { title: '收款号', dataIndex: 'paymentNo', width: COL.no },
          { title: '登记时间', dataIndex: 'createdAt', width: COL.date, render: fmtDate },
          {
            title: '到账时间',
            dataIndex: 'confirmedAt',
            width: COL.date,
            filters: arrivalMonthFilters,
            filterSearch: arrivalMonthFilters.length >= 9,
            onFilter: (value, r) => arrivalMonthValue(r) === value,
            render: (t: string, r: PaymentRow) => (r.confirmStatus === 'CONFIRMED' ? (t ? fmtDate(t) : '日期未填') : '—'),
          },
          { title: '签约姓名', width: COL.person, render: (_, r) => <a onClick={() => nav(`/customers/${r.customer?.id}`)}>{r.order?.signedCustomerName ?? r.customer?.name}</a> },
          {
            title: '渠道',
            width: COL.channel,
            filters: channelFilters,
            filterSearch: true,
            onFilter: (value, r) => filterValue(paymentChannelName(r)) === value,
            render: (_, r) => paymentChannelName(r),
          },
          { title: '金额', dataIndex: 'amount', width: COL.money, render: moneyIn, align: 'right' },
          {
            title: '币种',
            dataIndex: 'currency',
            width: COL.currency,
            filters: currencyFilters,
            onFilter: (value, r) => filterValue(r.currency) === value,
            render: (c) => CURRENCY_LABEL[c],
          },
          {
            title: '确认状态',
            dataIndex: 'confirmStatus',
            width: COL.status,
            filters: confirmStatusFilters,
            onFilter: (value, r) => filterValue(r.confirmStatus) === value,
            render: (s) => <Tag color={s === 'CONFIRMED' ? 'green' : s === 'PROBLEM' ? 'red' : 'orange'}>{PAYMENT_CONFIRM_LABEL[s]}</Tag>,
          },
          {
            title: '操作',
            width: COL.actionWide,
            render: (_, r) =>
              r.confirmStatus === 'CONFIRMED' ? (
                <Space wrap>
                  <Tooltip title="该收款已确认到账，后端为保护订单金额与返佣核算，不允许删除">
                    <span>
                      <DeleteBtn disabled onConfirm={() => doDelete(r.id)}>不可删除</DeleteBtn>
                    </span>
                  </Tooltip>
                </Space>
              ) : (
                <Space wrap>
                  {isAdmin && <ActionBtn tone="confirm" onClick={() => confirm(r.id)}>确认到账</ActionBtn>}
                  <ActionBtn tone="edit" onClick={() => openEdit(r)}>修改</ActionBtn>
                  <DeleteBtn onConfirm={() => doDelete(r.id)} title="确认删除这条收款？" />
                </Space>
              ),
          },
        ]}
      />
      <Modal title="录入收款" open={open} onCancel={() => setOpen(false)} onOk={submit} confirmLoading={submitting} okText={submitting ? '处理中…' : '确定'} maskClosable={false} cancelButtonProps={{ disabled: submitting }} destroyOnClose>
        <Form form={form} layout="vertical">
          <Form.Item name="orderId" label="订单" rules={[{ required: true }]}>
            <Select
              showSearch
              optionFilterProp="label"
              options={orders.map((o) => ({ value: o.id, label: `${o.orderNo} ${o.signedCustomerName ?? o.customer?.name ?? ''} 未收${fmtMoney(o.unpaidAmount)}` }))}
            />
          </Form.Item>
          <Form.Item name="amount" label="收款金额" rules={[{ required: true }]}>
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title="修改收款（仅待确认可改）" open={!!editTarget} onCancel={() => setEditTarget(null)} onOk={submitEdit} confirmLoading={submitting} okText={submitting ? '处理中…' : '确定'} maskClosable={false} cancelButtonProps={{ disabled: submitting }} destroyOnClose>
        {editTarget && (
          <Form form={editForm} layout="vertical">
            <div style={{ marginBottom: 12, color: '#6b7280', fontSize: 13 }}>
              订单 {editTarget.order?.orderNo}；应收 {fmtMoney(editTarget.order?.receivableAmount)} / 已收 {fmtMoney(editTarget.order?.paidAmount)} / 未收 {fmtMoney(editTarget.order?.unpaidAmount)}
            </div>
            <Form.Item name="amount" label="收款金额" rules={[{ required: true }]}>
              <InputNumber min={0} controls={false} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="method" label="收款方式"><Input /></Form.Item>
            <Form.Item
              name="remark"
              label="备注 / 差异说明"
              rules={[
                {
                  validator: (_, value) => {
                    const amt = Number(editForm.getFieldValue('amount'))
                    const unpaid = Number(editTarget.order?.unpaidAmount ?? 0)
                    if (amt !== unpaid && !value) {
                      return Promise.reject(new Error('实收与应收余额不一致，请填写差异说明'))
                    }
                    return Promise.resolve()
                  },
                },
              ]}
            >
              <Input.TextArea rows={2} placeholder="若实收与应收余额不一致，请说明原因" />
            </Form.Item>
          </Form>
        )}
      </Modal>
    </div>
  )
}
