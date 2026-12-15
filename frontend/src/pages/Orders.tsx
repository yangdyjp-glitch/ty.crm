import { Facts, Note } from '../components/PreviewFields'
import { usePreview } from '../components/Preview'
import { PreviewData } from '../components/PreviewData'
import { OrderNoteHistory } from '../components/OrderNotes'
import type { OrderDetails } from './OrderDetail'
import type { TableProps } from 'antd'
import { PAYMENT_CONFIRM_LABEL, REFUND_STATUS_LABEL } from '../api/types'
import { useSavedRow } from '../components/useSavedRow'
import { ListPage } from '../components/PageHeader'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import axios from 'axios'
import {
  Button,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  message,
} from 'antd'
import type { TableColumnsType } from 'antd'
import dayjs from 'dayjs'
import { ActionBtn, DeleteBtn } from '../components/Actions'
import CustomerSearch from '../components/CustomerSearch'
import { COL, scrollTableProps } from '../components/tableLayout'
import client from '../api/client'
import { apiErrorMessage } from '../api/errors'
import { useAuth } from '../auth/AuthContext'
import { loadProducts, type ProductOption } from '../api/options'
import { CURRENCY_LABEL, ORDER_STATUS_LABEL, fmtDate, fmtMoney, todayDate } from '../api/types'
import { moneyIn } from '../api/money'
import { filterByCustomer } from '../utils/customerSearch'

type MoneyValue = number | string | null | undefined

interface OrderCustomer {
  id: number
  name: string
  realName?: string | null
  customerNo: string
  salesOwners?: NamedReference[]
}

interface NamedReference {
  id: number
  name: string
}

interface OrderRow {
  id: number
  orderNo: string
  signedCustomerName?: string | null
  signedAt?: string | null
  customer: OrderCustomer
  salesOwners?: NamedReference[]
  product?: (NamedReference & { category?: string | null }) | null
  currency: string
  unitPrice?: MoneyValue
  originalPrice: MoneyValue
  quantity?: number | null
  discountAmount: MoneyValue
  receivableAmount: MoneyValue
  paidAmount: MoneyValue
  unpaidAmount: MoneyValue
  status: string
}

interface OrderListResponse {
  items: OrderRow[]
  total: number
}

interface CustomerListResponse {
  items: OrderCustomer[]
  hasMore: boolean
}

interface OrderFormValues {
  profileSyncEnabled?: boolean
  customerId: number
  signedCustomerName: string
  productId: number
  signedAt?: string
  currency: string
  unitPrice: number
  quantity: number
  discountAmount?: number
  firstPaymentAmount: number
  firstPaymentPaidAt?: string
  tailPaymentAmount?: number
  remark?: string
  contractNo?: string
}

interface DeleteOrderErrorBody {
  message?: string | string[]
  blockingPayments?: string[]
  blockingRefunds?: string[]
  blockingCommissions?: string[]
}

const EMPTY_FILTER = '__EMPTY__'
const NOT_STARTED_STATUSES = ['PENDING_PAYMENT', 'PARTIAL_PAID', 'FULLY_PAID']
const ACTIVE_STATUSES = [...NOT_STARTED_STATUSES, 'IN_SERVICE']
const COMPLETED_STATUSES = ['COMPLETED']
const CLOSED_STATUSES = [...COMPLETED_STATUSES, 'REFUNDED', 'CANCELLED']
const ORDER_STATUS_COLOR: Record<string, string> = {
  PENDING_PAYMENT: 'orange',
  PARTIAL_PAID: 'gold',
  FULLY_PAID: 'green',
  IN_SERVICE: 'green',
  COMPLETED: 'green',
  REFUNDED: 'red',
  CANCELLED: 'red',
}
const ORDER_COL = {
  no: COL.no,
  date: COL.date,
  person: COL.person,
  sales: COL.person,
  project: 228,
  currency: 74,
  money: 112,
  quantity: 98,
  status: 96,
  action: 240,
} as const

function filterValue(v: unknown) {
  return v == null || v === '' ? EMPTY_FILTER : String(v)
}

function filterText(v: unknown) {
  return v == null || v === '' ? '—' : String(v)
}

function uniqueFilters<Row>(
  rows: Row[],
  getValue: (row: Row) => unknown,
  getText: (row: Row) => unknown = getValue,
) {
  const seen = new Map<string, string>()
  rows.forEach((row) => {
    const value = filterValue(getValue(row))
    if (!seen.has(value)) seen.set(value, filterText(getText(row)))
  })
  return Array.from(seen.entries())
    .sort(([, a], [, b]) => a.localeCompare(b, 'zh-CN'))
    .map(([value, text]) => ({ value, text }))
}

function signedMonthValue(order: OrderRow) {
  return order.signedAt ? dayjs(order.signedAt).format('YYYY-MM') : EMPTY_FILTER
}

function monthFilters(rows: OrderRow[]) {
  const values = Array.from(new Set(rows.map(signedMonthValue)))
  return values
    .sort((a, b) => {
      if (a === EMPTY_FILTER) return 1
      if (b === EMPTY_FILTER) return -1
      return b.localeCompare(a)
    })
    .map((value) => ({ value, text: value === EMPTY_FILTER ? '未填写' : value }))
}

function orderQuantity(order: OrderRow) {
  return Number(order.quantity) || 1
}

function orderUnitPrice(order: OrderRow) {
  return order.unitPrice != null
    ? Number(order.unitPrice)
    : Number(order.originalPrice || 0) / orderQuantity(order)
}

function calcOriginalPrice(unitPrice: unknown, quantity: unknown) {
  return (Number(unitPrice) || 0) * (Number(quantity) || 1)
}

export default function Orders() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'ADMIN'
  const nav = useNavigate()
  const [listParams, setListParams] = useSearchParams()
  const activeTab = listParams.get('tab') === 'completed' ? 'completed' : 'active'
  const includeTerminated = listParams.get('includeTerminated') === '1'
  const openOrder = (id: number) => nav({ pathname: `/orders/${id}`, search: listParams.toString() })
  const [data, setData] = useState<OrderListResponse>({ items: [], total: 0 })
  const [search, setSearch] = useState('')
  const feedback = useSavedRow()
  const [loading, setLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)
  const [open, setOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [pendingServiceIds, setPendingServiceIds] = useState<number[]>([])
  const [form] = Form.useForm<OrderFormValues>()
  const [modal, modalContext] = Modal.useModal()
  const [customers, setCustomers] = useState<OrderCustomer[]>([])
  const [lookup, setLookup] = useState('')
  const [searching, setSearching] = useState(false)
  const [afterId, setAfterId] = useState<number>()
  const [nextCustomerId, setNextCustomerId] = useState<number>()
  const [lookupFailed, setLookupFailed] = useState(false)
  const [retryLookup, setRetryLookup] = useState(0)
  const [products, setProducts] = useState<ProductOption[]>([])
  const productId = Form.useWatch('productId', form)
  const teachingOrder = products.find(p => p.id === productId)?.category === '授课'
  const fp = Form.useWatch('firstPaymentAmount', form)
  const tp = Form.useWatch('tailPaymentAmount', form)
  const up = Form.useWatch('unitPrice', form)
  const qty = Form.useWatch('quantity', form)
  const dc = Form.useWatch('discountAmount', form)
  const selectedCustomerId = Form.useWatch('customerId', form)
  const originalPrice = calcOriginalPrice(up, qty)
  const receivable = originalPrice - (Number(dc) || 0)
  const paySum = (Number(fp) || 0) + (Number(tp) || 0)
  const payMismatch = originalPrice > 0 && paySum !== receivable

  const reload = () => {
    setLoading(true)
    setReloadKey((key) => key + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    client
      .get<OrderListResponse>('/orders', {
        params: { all: 1 },
        noCache: true,
        signal: controller.signal,
      })
      .then((response) => {
        if (active) setData(response.data)
      })
      .catch((error: unknown) => {
        if (active) message.error(apiErrorMessage(error, '订单数据加载失败'))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [reloadKey])

  function changeLookup(value: string) {
    if (value === lookup) return
    setLookup(value)
    setAfterId(undefined)
    setNextCustomerId(undefined)
    setLookupFailed(false)
    setSearching(true)
    // Keep the chosen customer available to the form while a different search is in flight.
    const selected = form.getFieldValue('customerId')
    setCustomers(rows => rows.filter(row => row.id === selected))
  }

  function loadMoreCustomers() {
    if (searching || !nextCustomerId || lookupFailed) return
    setSearching(true)
    setAfterId(nextCustomerId)
  }

  useEffect(() => {
    if (!open) return
    const ctrl = new AbortController()
    const timer = setTimeout(async () => {
      setSearching(true)
      try {
        const { data } = await client.get<CustomerListResponse>('/customers', {
          params: { search: lookup.trim() || undefined, pageSize: 30, afterId },
          signal: ctrl.signal, noCache: true,
        })
        if (ctrl.signal.aborted) return
        const selected = form.getFieldValue('customerId')
        setCustomers(prev => {
          const retained = afterId ? prev : prev.filter(row => row.id === selected)
          const byId = new Map(retained.map(row => [row.id, row]))
          for (const row of data.items) byId.set(row.id, row)
          return Array.from(byId.values())
        })
        setNextCustomerId(data.hasMore ? data.items.at(-1)?.id : undefined)
        setLookupFailed(false)
      } catch (err) {
        if (ctrl.signal.aborted) return
        setLookupFailed(true)
        message.error(apiErrorMessage(err, '读取客户失败'))
      } finally {
        if (!ctrl.signal.aborted) setSearching(false)
      }
    }, lookup && !afterId ? 200 : 0)
    return () => { clearTimeout(timer); ctrl.abort() }
  }, [form, open, lookup, afterId, retryLookup])

  const openCreate = async () => {
    form.resetFields()
    form.setFieldsValue({ currency: 'JPY', quantity: 1, signedAt: todayDate(), firstPaymentPaidAt: todayDate() })
    setLookup('')
    setAfterId(undefined)
    setNextCustomerId(undefined)
    setLookupFailed(false)
    setSearching(false)
    setCustomers([])
    setProducts(await loadProducts().catch(()=>[]))
    setOpen(true)
  }

  const applyProductDefaults = (productId: number) => {
    const product = products.find((p) => p.id === productId)
    if (!product) return
    form.setFieldsValue({
      unitPrice: product.standardPrice != null ? Number(product.standardPrice) : undefined,
      currency: product.currency || form.getFieldValue('currency'),
    })
  }

  const submit = async () => {
    const v = await form.validateFields()
    const customer = customers.find(c=>c.id===v.customerId)
    if(!customer){message.error('请重新选择客户');return}
    setSubmitting(true)
    try {
      const expectedRealName = customer.realName ?? customer.name
      const signedCustomerName = v.signedCustomerName.trim()
      if (signedCustomerName !== expectedRealName && !await modal.confirm({
        title: '确认签约姓名',
        content: `客户「${customer.name}」的真实姓名将由「${expectedRealName}」改为「${signedCustomerName}」，本单将使用新姓名。`,
        okText: '确认并签约', cancelText: '返回核对',
      })) return
      const { data: created } = await client.post<{id?: number}>('/orders', {
        ...v,
        expectedRealName, signedCustomerName,
        quantity: Number(v.quantity) || 1,
        originalPrice: calcOriginalPrice(v.unitPrice, v.quantity),
      })
      feedback.confirm(created?.id)
      message.success('已创建订单')
      setOpen(false)
      if (activeTab === 'completed') setListParams({})
      reload()
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '创建失败'))
      if (axios.isAxiosError(error) && error.response?.status === 409) {
        try {
          const { data } = await client.get<CustomerListResponse>('/customers', { params: { search: customer.customerNo, pageSize:30 }, noCache: true })
          const latest = data.items.find((c) => c.id === v.customerId)
          setCustomers(rows => latest
            ? rows.map(row => row.id === latest.id ? latest : row)
            : rows.filter(row => row.id !== v.customerId))
          form.setFieldsValue({ customerId: latest?.id, signedCustomerName: latest?.realName ?? latest?.name })
        } catch {
          setCustomers(rows => rows.filter(row => row.id !== v.customerId))
          form.setFieldsValue({ customerId: undefined, signedCustomerName: undefined })
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  const act = async (id: number, action: 'start-service' | 'complete-service') => {
    if (pendingServiceIds.includes(id)) return
    setPendingServiceIds((ids) => [...ids, id])
    try {
      const { data: updated } = await client.post<{ status: string }>(`/orders/${id}/${action}`)
      setData((current) => ({
        ...current,
        items: current.items.map((order) => order.id === id ? { ...order, status: updated.status } : order),
      }))
      feedback.confirm(id)
      message.success(action === 'complete-service' ? '订单已移入「已完成服务」' : '已开始服务')
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '更新服务状态失败'))
    } finally {
      setPendingServiceIds((ids) => ids.filter((pending) => pending !== id))
      // Reconcile other changes and lost responses without blocking the whole table.
      setReloadKey((key) => key + 1)
    }
  }

  const doDelete = async (id: number) => {
    try {
      await client.delete(`/orders/${id}`)
      message.success('已删除订单')
      reload()
    } catch (error: unknown) {
      const detail = axios.isAxiosError<DeleteOrderErrorBody>(error)
        ? error.response?.data
        : undefined
      if (detail?.blockingPayments?.length || detail?.blockingRefunds?.length || detail?.blockingCommissions?.length) {
        Modal.error({
          title: '无法删除订单',
          content: (
            <div>
              <p>{apiErrorMessage(error, '该订单存在关联财务记录')}</p>
              {!!detail.blockingPayments?.length && <p>已到账收款：{detail.blockingPayments.join('、')}</p>}
              {!!detail.blockingRefunds?.length && <p>已退款：{detail.blockingRefunds.join('、')}</p>}
              {!!detail.blockingCommissions?.length && <p>已结算分成：{detail.blockingCommissions.join('、')}</p>}
            </div>
          ),
        })
      } else {
        message.error(apiErrorMessage(error, '删除失败'))
      }
    }
  }

  const visibleOrders = useMemo(() => filterByCustomer(data.items, search), [data.items, search])
  const signedMonthFilters = useMemo(() => monthFilters(data.items), [data.items])
  const productFilters = useMemo(
    () => uniqueFilters(data.items, (r) => r.product?.id, (r) => r.product?.name),
    [data.items],
  )
  const salesFilters = useMemo(
    () => uniqueFilters(data.items.flatMap((r) => r.salesOwners?.length ? r.salesOwners : [{ id: 0, name: '未分配' }]), (r) => r.id, (r) => r.name),
    [data.items],
  )
  const currencyFilters = useMemo(
    () => uniqueFilters(data.items, (r) => r.currency, (r) => CURRENCY_LABEL[r.currency] || r.currency),
    [data.items],
  )
  const statusFilters = useMemo(
    () => uniqueFilters(data.items, (r) => r.status, (r) => ORDER_STATUS_LABEL[r.status] || r.status),
    [data.items],
  )

  const columns = (statuses: string[]): TableColumnsType<OrderRow> => [
    { title: '订单号', dataIndex: 'orderNo', width: ORDER_COL.no, render: (orderNo: string, order) => <a onClick={() => openOrder(order.id)}>{orderNo}</a> },
    {
      title: '时间',
      dataIndex: 'signedAt',
      width: ORDER_COL.date,
      filters: signedMonthFilters,
      filterSearch: signedMonthFilters.length >= 9,
      onFilter: (value, order) => signedMonthValue(order) === value,
      render: fmtDate,
    },
    { title: '签约姓名', width: ORDER_COL.person, render: (_value: unknown, order) => <a onClick={() => nav(`/customers/${order.customer.id}`)}>{order.signedCustomerName ?? order.customer.name}</a> },
    {
      title: '销售人员', key:'owners',
      width: ORDER_COL.sales,
      filters: salesFilters,
      filterSearch: true,
      onFilter: (value, order) => value === '0' ? !order.salesOwners?.length : !!order.salesOwners?.some((owner) => String(owner.id) === value),
      render: (_value: unknown, order) => order.salesOwners?.map((owner) => owner.name).join('、') || '未分配',
    },
    {
      title: '项目', key:'product',
      width: ORDER_COL.project,
      filters: productFilters,
      filterSearch: true,
      onFilter: (value, order) => filterValue(order.product?.id) === value,
      render: (_value: unknown, order) => order.product?.name,
    },
    {
      title: '币种',
      dataIndex: 'currency',
      width: ORDER_COL.currency,
      filters: currencyFilters,
      onFilter: (value, order) => filterValue(order.currency) === value,
      render: (c: string) => CURRENCY_LABEL[c],
    },
    { title: '单价', dataIndex: 'unitPrice', width: ORDER_COL.money, render: (_value: unknown, order) => fmtMoney(orderUnitPrice(order)), align: 'right' },
    { title: '数量', dataIndex: 'quantity', width: ORDER_COL.quantity, render: (_value: unknown, order) =>
      order.product?.category === '授课' ? orderQuantity(order) + ' 课时' : orderQuantity(order), align: 'right' },
    { title: '优惠', dataIndex: 'discountAmount', width: ORDER_COL.money, render: fmtMoney, align: 'right' as const },
    { title: '应收', dataIndex: 'receivableAmount', width: ORDER_COL.money, render: fmtMoney, align: 'right' as const },
    { title: '已收', dataIndex: 'paidAmount', width: ORDER_COL.money, render: moneyIn, align: 'right' as const },
    { title: '未收', dataIndex: 'unpaidAmount', width: ORDER_COL.money, render: fmtMoney, align: 'right' as const },
    {
      // Each status group keeps its own column filter selection.
      key: `status-${statuses.join('-')}`,
      title: '确认状态',
      dataIndex: 'status',
      width: ORDER_COL.status,
      filters: statuses.length > 1 ? statusFilters.filter((option) => statuses.includes(option.value)) : undefined,
      onFilter: (value, order) => filterValue(order.status) === value,
      render: (s: string) => <Tag color={ORDER_STATUS_COLOR[s]}>{ORDER_STATUS_LABEL[s]}</Tag>,
    },
    {
      title: '操作',
      width: ORDER_COL.action,
      render: (_value: unknown, order) => (
        <Space>
          <ActionBtn tone="view" onClick={() => openOrder(order.id)}>详情</ActionBtn>
          {NOT_STARTED_STATUSES.includes(order.status) && (
            <ActionBtn tone="confirm" disabled={pendingServiceIds.includes(order.id)} onClick={() => act(order.id, 'start-service')}>开始服务</ActionBtn>
          )}
          {order.status === 'IN_SERVICE' && (
            <ActionBtn tone="confirm" disabled={pendingServiceIds.includes(order.id)} onClick={() => act(order.id, 'complete-service')}>完成服务</ActionBtn>
          )}
          {isAdmin && (
            <DeleteBtn
              onConfirm={() => doDelete(order.id)}
              title="确认删除该订单？未确认的收款及未执行的退款会一并删除；如存在已到账、已退款或已结算分成记录，系统将阻止删除。"
            />
          )}
        </Space>
      ),
    },
  ]

  const scope = activeTab === 'completed' ? (includeTerminated ? CLOSED_STATUSES : COMPLETED_STATUSES) : ACTIVE_STATUSES
  type Filters = Parameters<NonNullable<TableProps<OrderRow>['onChange']>>[1]
  const [columnFilters, setColumnFilters] = useState<Record<string, Filters>>({})
  const selectedFilters = columnFilters[activeTab] || {}
  const activeColumns = columns(scope)
  // Apply the same column predicates as the table when stepping through records.
  const filteredOrders = visibleOrders.filter(row => scope.includes(row.status) && activeColumns.every(col => {
    if (!('onFilter' in col) || !col.onFilter) return true
    const options = selectedFilters[String(col.key ?? ('dataIndex' in col ? col.dataIndex : ''))]
    return !options?.length || options.some(value => col.onFilter!(value,row))
  }))
  const preview = usePreview({
    heading: '订单详情', rows: filteredOrders, id: row => row.id,
    describe: row => ({
      title: row.signedCustomerName ?? row.customer.name,
      subtitle: row.orderNo + ' · ' + (CURRENCY_LABEL[row.currency] ?? row.currency),
      badge: ORDER_STATUS_LABEL[row.status],
      tabs: [
        { label:'收款概况', body:<>
          <Facts values={[
            ['应收',fmtMoney(row.receivableAmount)],['已收',fmtMoney(row.paidAmount)],
            ['未收',fmtMoney(row.unpaidAmount)],['优惠',fmtMoney(row.discountAmount)],
            ['销售人员',row.salesOwners?.map(owner=>owner.name).join('、') || '未分配'],['签约日期',fmtDate(row.signedAt)],
          ]} />
          <Note label="签约项目">{row.product?.name || '—'} · 数量 {row.quantity ?? 1}</Note>
        </> },
        { label:'收退款记录', body:<PreviewData<OrderDetails> key={row.id} url={'/orders/'+row.id}>
          {info => <>
            {info.payments?.length || info.refunds?.length ? <div className="peek-log">
              {info.payments?.map(p => <section key={'p'+p.id}>
                <small>{p.paymentNo} · {fmtDate(p.confirmedAt || p.createdAt)}</small>
                <p>收款 {fmtMoney(p.amount)} · {PAYMENT_CONFIRM_LABEL[p.confirmStatus] ?? p.confirmStatus}</p>
                {p.remark && <p>{p.remark}</p>}
              </section>)}
              {info.refunds?.map(r => <section key={'r'+r.id}>
                <small>{r.refundNo} · {fmtDate(r.completedAt || r.appliedAt || r.createdAt)}</small>
                <p>退款名义额 {fmtMoney(r.nominalAmount)} · {REFUND_STATUS_LABEL[r.status] ?? r.status}</p>
              </section>)}
            </div> : '暂无收退款记录'}
            {info.remark && <Note label="签约说明">{info.remark}</Note>}
            <Note label="订单备注">{info.notes?.length
              ? <OrderNoteHistory orderId={String(row.id)} notes={info.notes} />
              : '暂无备注'}</Note>
          </>}
        </PreviewData> },
      ],
      action: <button type="button" onClick={() => openOrder(row.id)}>查看完整订单</button>,
    }),
  })
  const orderTable = (statuses: string[]) => {
    const active = statuses === scope
    const group = statuses === ACTIVE_STATUSES ? 'active' : 'completed'
    return <div {...(active ? preview.frame : {})}>
      <Table<OrderRow>
        {...scrollTableProps}
        scroll={{ ...scrollTableProps.scroll, x: 'max-content' }}
        className="orders-list-table"
        rowKey="id"
        onRow={row => ({tabIndex:0, 'data-peek-key':row.id})}
        onChange={(_,filters) => setColumnFilters(prev => ({...prev,[group]:filters}))}
        rowClassName={row => [feedback.highlight(row.id),preview.selected(row.id)].join(' ')}
        loading={loading}
        columns={columns(statuses)}
        dataSource={visibleOrders.filter(order => statuses.includes(order.status))}
      />
      {active && preview.panel}
    </div>
  }

  return (
    <ListPage title="订单 / 签约" count={loading ? null : visibleOrders.filter(o => scope.includes(o.status)).length + ' 单'}
      scope={activeTab === 'completed' ? '已完成服务' : '未开始／服务中'}
      actions={<Button type="primary" onClick={openCreate}>签约（新建订单）</Button>}>
      {modalContext}
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setListParams(key === 'completed' ? { tab: 'completed' } : {})}
        tabBarExtraContent={<Space>{preview.toggle}<CustomerSearch value={search} onChange={setSearch} /></Space>}
        items={[
          { key: 'active', label: '未开始／服务中', children: orderTable(ACTIVE_STATUSES) },
          {
            key: 'completed',
            label: '已完成服务',
            children: (
              <>
                <Checkbox
                  style={{ marginBottom: 12 }}
                  checked={includeTerminated}
                  onChange={(event) => setListParams(event.target.checked
                    ? { tab: 'completed', includeTerminated: '1' }
                    : { tab: 'completed' }, { replace: true })}
                >
                  同时显示已退款、已取消的订单
                </Checkbox>
                {orderTable(includeTerminated ? CLOSED_STATUSES : COMPLETED_STATUSES)}
              </>
            ),
          },
        ]}
      />
      <Modal title="签约（首款必填 / 尾款选填）" open={open} onCancel={() => setOpen(false)} onOk={submit} confirmLoading={submitting} okText={submitting ? '处理中…' : '确定'} maskClosable={false} cancelButtonProps={{ disabled: submitting }} destroyOnClose>
        <Form form={form} layout="vertical" initialValues={{ currency: 'JPY', profileSyncEnabled: false }}>
          <Form.Item name="customerId" label="客户" rules={[{ required: true }]}>
            <Select
              showSearch
              filterOption={false} loading={searching} onSearch={changeLookup} placeholder="输入客户姓名或编号查找"
              onPopupScroll={event => {
                const list = event.currentTarget
                if (list.scrollHeight - list.scrollTop - list.clientHeight < 60) loadMoreCustomers()
              }}
              popupRender={menu => <>
                {menu}
                {(nextCustomerId || lookupFailed) && <Button type="link" block loading={searching}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => lookupFailed ? setRetryLookup(n => n + 1) : loadMoreCustomers()}>
                  {lookupFailed ? '重试读取客户' : '加载更多客户'}
                </Button>}
              </>}
              options={customers.map((c) => ({ value: c.id, label: [c.name, c.realName !== c.name && c.realName, c.customerNo].filter(Boolean).join(' · ') }))}
              onChange={(id) => {
                changeLookup('')
                const c = customers.find((item) => item.id === id)
                form.setFieldValue('signedCustomerName', c?.realName ?? c?.name)
              }}
            />
          </Form.Item>
          <Form.Item name="signedCustomerName" label="签约客户真实姓名" rules={[{ required: true, whitespace: true, message: '请输入签约客户真实姓名' }]}>
            <Input disabled={!selectedCustomerId} />
          </Form.Item>
          <Form.Item label="签约销售">
            {customers.find((customer) => customer.id === selectedCustomerId)?.salesOwners?.map((owner) => <Tag key={owner.id}>{owner.name}</Tag>) || '未分配'}
          </Form.Item>
          <Form.Item name="productId" label="项目" rules={[{ required: true }]}>
            <Select
              showSearch
              optionFilterProp="label"
              onChange={applyProductDefaults}
              options={products.map((p) => ({ value: p.id, label: p.name }))}
            />
          </Form.Item>
          <Form.Item name="signedAt" label="签单时间">
            <Input type="date" />
          </Form.Item>
          <Space wrap>
            <Form.Item name="currency" label="币种" rules={[{ required: true }]}>
              <Select style={{ width: 100 }} options={[{ value: 'JPY', label: '日元' }, { value: 'CNY', label: '人民币' }]} />
            </Form.Item>
            <Form.Item name="unitPrice" label="单价" rules={[{ required: true }]}>
              <InputNumber min={0} controls={false} style={{ width: 140 }} />
            </Form.Item>
            <Form.Item name="quantity" label={teachingOrder ? '签约课时' : '数量'} rules={[{ required: true }]}>
              <InputNumber min={1} precision={0} controls={false} style={{ width: 90 }} />
            </Form.Item>
            <Form.Item label="应缴金额">
              <InputNumber value={originalPrice} disabled controls={false} style={{ width: 140 }} />
            </Form.Item>
            <Form.Item name="discountAmount" label="优惠">
              <InputNumber min={0} controls={false} style={{ width: 100 }} />
            </Form.Item>
          </Space>
          <Form.Item name="firstPaymentAmount" label="首款金额（必填，待确认）" rules={[{ required: true }]}>
            <InputNumber min={0} controls={false} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="firstPaymentPaidAt" label="首款时间">
            <Input type="date" />
          </Form.Item>
          <Form.Item name="tailPaymentAmount" label="尾款金额（选填，待确认）">
            <InputNumber min={0} controls={false} style={{ width: '100%' }} />
          </Form.Item>
          {payMismatch && (
            <div style={{ color: '#dc2626', marginBottom: 8 }}>
              提示：首款+尾款（{paySum.toLocaleString()}）≠ 应收（{receivable.toLocaleString()}），请在下方填写差异说明。
            </div>
          )}
          <Form.Item
            name="remark"
            label="说明（首款+尾款≠应收时必填）"
            rules={[
              {
                validator: (_, value) => {
                  const rcv = calcOriginalPrice(form.getFieldValue('unitPrice'), form.getFieldValue('quantity')) - (Number(form.getFieldValue('discountAmount')) || 0)
                  const sum = (Number(form.getFieldValue('firstPaymentAmount')) || 0) + (Number(form.getFieldValue('tailPaymentAmount')) || 0)
                  if (sum !== rcv && !value) return Promise.reject(new Error('首款+尾款与应收不一致，请填写差异说明'))
                  return Promise.resolve()
                },
              },
            ]}
          >
            <Input.TextArea rows={2} placeholder="如：分期收款、尾款待定、优惠后差额等" />
          </Form.Item>
          <Form.Item name="contractNo" label="合同编号"><Input /></Form.Item>
          <Form.Item name="profileSyncEnabled" valuePropName="checked">
            <Checkbox>将这张订单同步到 S Profile</Checkbox>
          </Form.Item>
        </Form>
      </Modal>
    </ListPage>
  )
}
