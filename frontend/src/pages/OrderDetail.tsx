import { useSavedRow } from '../components/useSavedRow'
import PageHeader from '../components/PageHeader'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useParams, useNavigate } from 'react-router-dom'
import { Alert, Button, Card, Form, Input, InputNumber, Table, Tag, message } from 'antd'
import client from '../api/client'
import { OrderProfile } from '../components/OrderProfile'
import { AddOrderNote, OrderNoteHistory, type OrderNote } from '../components/OrderNotes'
import { useAuth } from '../auth/AuthContext'
import { apiErrorMessage } from '../api/errors'
import {
  CURRENCY_LABEL,
  ORDER_STATUS_LABEL,
  PAYMENT_CONFIRM_LABEL,
  REFUND_STATUS_LABEL,
  fmtDate,
  fmtMoney,
} from '../api/types'
import { moneyIn, moneyOut } from '../api/money'
import { COL, smallTableProps } from '../components/tableLayout'

type MoneyValue = string | number

interface PaymentRecord {
  id: number
  paymentNo: string
  createdAt: string
  confirmedAt: string | null
  amount: MoneyValue
  confirmStatus: string
  remark: string | null
}

interface RefundRecord {
  id: number
  refundNo: string
  appliedAt: string
  createdAt: string
  completedAt: string | null
  nominalAmount: MoneyValue
  status: string
}

export interface OrderDetails {
  orderNo: string
  signedCustomerName?: string | null
  currency: string
  status: string
  unitPrice: MoneyValue | null
  quantity: number | null
  originalPrice: MoneyValue
  discountAmount: MoneyValue
  contractNo: string | null
  signedAt: string
  remark: string | null
  notes?: OrderNote[]
  receivableAmount: MoneyValue
  paidAmount: MoneyValue
  unpaidAmount: MoneyValue
  refundAmount: MoneyValue
  customer: { name: string; customerNo: string }
  salesOwners: { id: number; name: string }[]
  product: { name: string; category?: string | null }
  payments: PaymentRecord[]
  refunds: RefundRecord[]
}

interface OrderFormValues {
  unitPrice: MoneyValue
  quantity: number
  discountAmount?: MoneyValue
  contractNo?: string
  signedAt?: string
  remark?: string
}

function orderQuantity(order: OrderDetails) {
  return Number(order.quantity) || 1
}

function orderUnitPrice(order: OrderDetails) {
  return order.unitPrice != null ? Number(order.unitPrice) : Number(order.originalPrice || 0) / orderQuantity(order)
}

function calcOriginalPrice(unitPrice: unknown, quantity: unknown) {
  return (Number(unitPrice) || 0) * (Number(quantity) || 1)
}

export default function OrderDetail() {
  const { id } = useParams()
  const { user } = useAuth()
  const isAdmin = user?.role === 'ADMIN'
  const feedback = useSavedRow()
  const orderId = id ?? ''
  const nav = useNavigate()
  const { search, state } = useLocation()
  const fromCustomerOrders = state?.fromCustomerOrders === true
  const [orders, setOrders] = useState<Record<string, OrderDetails>>({})
  const [loadErrors, setLoadErrors] = useState<Record<string, string>>({})
  const [reloadKey, setReloadKey] = useState(0)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm<OrderFormValues>()
  const orderRequests = useRef(new Map<string, number>())
  const mountedRef = useRef(true)
  const o = orders[orderId] ?? null
  const loadError = loadErrors[orderId]
  const unitPrice = Form.useWatch('unitPrice', form)
  const quantity = Form.useWatch('quantity', form)
  const currentOriginalPrice = calcOriginalPrice(unitPrice, quantity)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadOrder = useCallback(async (signal?: AbortSignal) => {
    if (!orderId) return
    const requestId = (orderRequests.current.get(orderId) ?? 0) + 1
    orderRequests.current.set(orderId, requestId)
    const { data } = await client.get<OrderDetails>(`/orders/${orderId}`, {
      noCache: true,
      signal,
    })
    if (mountedRef.current && !signal?.aborted && requestId === orderRequests.current.get(orderId)) {
      setOrders((current) => ({ ...current, [orderId]: data }))
      setLoadErrors((current) => {
        if (!(orderId in current)) return current
        const next = { ...current }
        delete next[orderId]
        return next
      })
      form.setFieldsValue({
        unitPrice: orderUnitPrice(data),
        quantity: orderQuantity(data),
        discountAmount: Number(data.discountAmount),
        contractNo: data.contractNo ?? undefined,
        signedAt: fmtDate(data.signedAt),
        remark: data.remark ?? undefined,
      })
    }
  }, [form, orderId])

  useEffect(() => {
    if (!orderId) return
    const controller = new AbortController()
    void loadOrder(controller.signal).catch((error: unknown) => {
      if (mountedRef.current && !controller.signal.aborted) {
        setLoadErrors((current) => ({
          ...current,
          [orderId]: apiErrorMessage(error, '订单详情加载失败'),
        }))
      }
    })
    return () => controller.abort()
  }, [loadOrder, orderId, reloadKey])

  const retry = () => {
    setLoadErrors((current) => {
      if (!(orderId in current)) return current
      const next = { ...current }
      delete next[orderId]
      return next
    })
    setReloadKey((current) => current + 1)
  }

  const save = async () => {
    const v = await form.validateFields()
    setSaving(true)
    try {
      const { data } = await client.patch<OrderDetails>(`/orders/${orderId}`, {
        ...v,
        quantity: Number(v.quantity) || 1,
        originalPrice: calcOriginalPrice(v.unitPrice, v.quantity),
      })
      if (!mountedRef.current) return
      feedback.confirm(orderId)
      message.success('已保存')
      setOrders((current) => ({ ...current, [orderId]: data }))
    } catch (error: unknown) {
      if (mountedRef.current) message.error(apiErrorMessage(error, '保存失败'))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  if (!orderId) {
    return <Alert type="error" showIcon message="订单地址无效" description="缺少订单编号，无法加载详情。" />
  }
  if (!o && loadError) {
    return (
      <Alert
        type="error"
        showIcon
        message="订单详情加载失败"
        description={loadError}
        action={<Button size="small" onClick={retry}>重试</Button>}
      />
    )
  }
  if (!o) {
    return (
      <div style={{ minHeight: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
        <div className="desk-loading" role="status">正在加载…</div>
        <span>正在加载订单详情…</span>
      </div>
    )
  }

  const returnToList = () => {
    const params = new URLSearchParams(search)
    if (o.status === 'REFUNDED' || o.status === 'CANCELLED') {
      params.set('tab', 'completed')
      params.set('includeTerminated', '1')
    } else if (o.status === 'COMPLETED') {
      params.set('tab', 'completed')
    }
    nav({ pathname: '/orders', search: params.toString() })
  }

  return (
    <div className="crm-record">
      {loadError && (
        <Alert
          type="error"
          showIcon
          message="订单详情刷新失败"
          description={loadError}
          action={<Button size="small" onClick={retry}>重试</Button>}
          style={{ marginBottom: 12 }}
        />
      )}
      <PageHeader title={<>订单 {o.orderNo}</>} scope={<Tag>{ORDER_STATUS_LABEL[o.status]}</Tag>}
        snapshot={false} actions={<>
          <Button onClick={fromCustomerOrders ? () => nav(-1) : returnToList}>
            ← {fromCustomerOrders ? '返回客户订单' : '返回订单列表'}
          </Button>
          {isAdmin && <Button type="primary" onClick={save} loading={saving}>保存</Button>}
        </>} />
      <Card className={`crm-order-fields ${feedback.highlight(orderId)}`} style={{ marginBottom: 16 }}>
        <Form form={form} layout="vertical" disabled={!isAdmin}>
          <div className="contract-parties">
            <Form.Item label="签约姓名">
              <Input value={`${o.signedCustomerName ?? o.customer?.name}（${o.customer?.customerNo}）`} disabled style={{ width: 240 }} />
            </Form.Item>
            <Form.Item label="项目">
              <Input value={o.product?.name} disabled style={{ width: 200 }} />
            </Form.Item>
            <Form.Item label="签约销售">
              <span>{o.salesOwners?.map((owner) => owner.name).join('、') || '未分配'}</span>
            </Form.Item>
            <Form.Item label="币种">
              <Input value={CURRENCY_LABEL[o.currency]} disabled style={{ width: 100 }} />
            </Form.Item>
          </div>
          <div className="contract-values">
            <Form.Item name="unitPrice" label="单价" rules={[{ required: true }]}>
              <InputNumber min={0} controls={false} style={{ width: 160 }} />
            </Form.Item>
            <Form.Item name="quantity" label={o.product.category === '授课' ? '签约课时' : '数量'} rules={[{ required: true }]}>
              <InputNumber min={1} precision={0} controls={false} style={{ width: 100 }} />
            </Form.Item>
            <Form.Item label="应缴金额">
              <InputNumber value={currentOriginalPrice} disabled controls={false} style={{ width: 160 }} />
            </Form.Item>
            <Form.Item name="discountAmount" label="优惠">
              <InputNumber min={0} controls={false} style={{ width: 120 }} />
            </Form.Item>
            <Form.Item name="contractNo" label="合同编号">
              <Input style={{ width: 180 }} />
            </Form.Item>
            <Form.Item name="signedAt" label="签单时间">
              <Input type="date" style={{ width: 160 }} />
            </Form.Item>
          </div>
          <Form.Item name="remark" label="签约说明">
            <Input.TextArea autoSize={{ minRows: 1, maxRows: 5 }} />
          </Form.Item>
          <dl className="contract-totals">
            <div><dt>应收</dt><dd>{fmtMoney(o.receivableAmount)}</dd></div>
            <div><dt>已收</dt><dd>{fmtMoney(o.paidAmount)}</dd></div>
            <div><dt>未收</dt><dd>{fmtMoney(o.unpaidAmount)}</dd></div>
            <div><dt>退款</dt><dd>{fmtMoney(o.refundAmount)}</dd></div>
          </dl>
        </Form>
        {o.notes && (isAdmin || o.notes.length > 0) && <section aria-label="订单备注">
          <div className="order-notes-heading">
            <strong>订单备注</strong>
            {isAdmin && <AddOrderNote key={orderId} orderId={orderId} orderNo={o.orderNo} disabled={saving} onAdded={note => {
              setOrders(current => {
                const order = current[orderId]
                const notes = [note, ...(order.notes ?? []).filter(row => row.id !== note.id)]
                return { ...current, [orderId]: { ...order, notes } }
              })
            }} />}
          </div>
          <OrderNoteHistory orderId={orderId} notes={o.notes} />
        </section>}
      </Card>

      <OrderProfile key={orderId} id={Number(orderId)} />
      <Card title="收款记录" size="small" style={{ marginBottom: 16 }}>
        <Table
          {...smallTableProps}
          rowKey="id"
          pagination={false}
          dataSource={o.payments || []}
          columns={[
            { title: '收款号', dataIndex: 'paymentNo', width: COL.no },
            { title: '登记时间', dataIndex: 'createdAt', width: COL.date, render: fmtDate },
            { title: '到账时间', dataIndex: 'confirmedAt', width: COL.date, render: (t: string | null, r: PaymentRecord) => (r.confirmStatus === 'CONFIRMED' ? (t ? fmtDate(t) : '日期未填') : '—') },
            { title: '金额', dataIndex: 'amount', width: COL.money, render: moneyIn, align: 'right' },
            { title: '状态', dataIndex: 'confirmStatus', width: COL.status, render: (s: string) => PAYMENT_CONFIRM_LABEL[s] },
            { title: '备注', dataIndex: 'remark', width: COL.note },
          ]}
        />
      </Card>

      <Card title="退款记录" size="small">
        <Table
          {...smallTableProps}
          rowKey="id"
          pagination={false}
          dataSource={o.refunds || []}
          columns={[
            { title: '退款号', dataIndex: 'refundNo', width: COL.no },
            { title: '登记时间', dataIndex: 'appliedAt', width: COL.date, render: (t: string | null, r: RefundRecord) => fmtDate(t ?? r.createdAt) },
            { title: '退款完成时间', dataIndex: 'completedAt', width: COL.date, render: (t: string | null, r: RefundRecord) => r.status === 'REFUNDED' ? (t ? fmtDate(t) : '日期未填') : '—' },
            { title: '名义额', dataIndex: 'nominalAmount', width: COL.money, render: moneyOut, align: 'right' },
            { title: '状态', dataIndex: 'status', width: COL.status, render: (s: string) => REFUND_STATUS_LABEL[s] },
          ]}
        />
      </Card>
    </div>
  )
}
