import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Form, Input, InputNumber, Modal, Select, Switch, Table, message } from 'antd'
import { CheckOutlined, CloseOutlined } from '@ant-design/icons'
import axios from 'axios'
import client from '../api/client'
import { canEditCustomerField, customerFieldLabels, type CustomerField, customerPatch, customerValues, type CustomerPatch, type CustomerValues, type EditableCustomer, type SourceCategory } from '../api/customerEdit'
import { apiErrorMessage } from '../api/errors'
import { loadAcqChannels, loadChannelOptions, loadUserOptions, type AcquisitionChannelOption, type ChannelOption, type UserOption } from '../api/options'
import { CUSTOMER_STATUS_LABEL, FUND_MODE_LABEL, INTENTION_LABEL, ORDER_STATUS_LABEL, SALES_STAGE_LABEL, SOURCE_LABEL, fmtMoney } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import './customer-editor.css'

interface ChannelReview {
  code: 'CHANNEL_REVIEW_REQUIRED'
  message: string
  fingerprint: string
  rows: Array<{
    orderNo: string
    status: string
    currency: string
    received: number
    oldMode: string
    newMode: string
    oldCommission: number | null
    newCommission: number | null
  }>
}

interface EditorProps {
  customer: EditableCustomer
  field?: CustomerField
  onPhase?: (value: 'clean' | 'dirty' | 'saving') => void
  onCancel: () => void
  onSaved: () => void | Promise<void>
  onStale: () => void
}

const labels = (items: Record<string, string>) => Object.entries(items).map(([value, label]) => ({ value, label }))
const named = (items: { id: number; name: string }[]) => items.map(item => ({ value: item.id, label: item.name }))
const search = { optionFilterProp: 'label' }

export function CustomerEditor({ customer, field, onPhase, onCancel, onSaved, onStale }: EditorProps) {
  // Keep the version that populated this form even if a background refresh finishes.
  const [editCust] = useState(customer)
  const [form] = Form.useForm<CustomerValues>()
  const [source, setSource] = useState(editCust.sourceCategory)
  const [channels, setChannels] = useState<ChannelOption[]>([])
  const [acq, setAcq] = useState<AcquisitionChannelOption[]>([])
  const [people, setPeople] = useState<UserOption[]>([])
  const [optionsLoading, setOptionsLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const [optionsFailed, setOptionsFailed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [review, setReview] = useState<{ preview: ChannelReview; payload: CustomerPatch; target: string }>()
  const [changeReason, setChangeReason] = useState('')
  const { user } = useAuth()
  const admin = user?.role === 'ADMIN'
  const canRename = canEditCustomerField(user?.role, 'name')
  const editChannel = field === 'sourceCategory' || field === 'channelId'
  const needChannels = !field || editChannel
  const needPeople = field === 'salesUserIds' || field === 'downstreamSalesUserId' ||
    (field === 'problemHandlerId' && user?.role !== 'SALES')
  const pending = useRef(false)

  useEffect(() => {
    let active = true
    const users = !needPeople ? Promise.resolve([] as UserOption[]) : loadUserOptions(admin ? undefined : 'SALES')
    void Promise.allSettled([needChannels ? loadChannelOptions() : [], needChannels ? loadAcqChannels() : [], users]).then(([third, own, staff]) => {
      if (!active) return
      if (third.status === 'fulfilled') setChannels(third.value)
      if (own.status === 'fulfilled') setAcq(own.value)
      if (staff.status === 'fulfilled') setPeople(staff.value)
      setOptionsFailed([third, own, staff].some(result => result.status === 'rejected'))
      setOptionsLoading(false)
    })
    return () => { active = false }
  }, [admin, needPeople, needChannels, attempt])

  const sales = people.filter(person => ['SALES', 'BUSINESS_SUPERVISOR'].includes(person.role))
  const handlers = user?.role === 'SALES' ? [user] : people
  const personal = source === 'SELF'
  const channelType = source === 'INDIVIDUAL_THIRD_PARTY' ? 'INDIVIDUAL' : 'ENTERPRISE'
  const original = personal ? editCust.acquisitionChannel : editCust.channel
  const changeSource = (value: SourceCategory) => {
    setSource(value)
    form.setFieldsValue({
      channelId: value === editCust.sourceCategory ? editCust.channel?.id : null,
      acquisitionChannelId: value === editCust.sourceCategory ? editCust.acquisitionChannel?.id : null,
    })
  }
  const submit = (values: CustomerValues) => {
    const patch = customerPatch(editCust, values)
    if (Object.keys(patch).length === 1) { onCancel(); return }
    void saveEdit(patch)
  }

  const saveEdit = async (payload: CustomerPatch) => {
    if (pending.current) return
    pending.current = true
    onPhase?.('saving')
    setSubmitting(true)
    try {
      await client.patch(`/customers/${editCust.id}`, payload)
      message.success('已修改')
      setReview(undefined)
      await onSaved()
    } catch (error: unknown) {
      onPhase?.('dirty')
      const preview = axios.isAxiosError<ChannelReview>(error) && error.response?.data
      if (preview && preview.code === 'CHANNEL_REVIEW_REQUIRED') {
        const name = payload.sourceCategory === 'SELF'
          ? acq.find(a => a.id === payload.acquisitionChannelId)?.name
          : channels.find(c => c.id === payload.channelId)?.name
        setChangeReason('')
        setReview({ preview, payload, target: [SOURCE_LABEL[payload.sourceCategory ?? source], name].filter(Boolean).join(' · ') })
        return
      }
      message.error(apiErrorMessage(error, '操作失败'))
      if (axios.isAxiosError(error) && error.response?.status === 409) {
        setReview(undefined)
        onStale()
      }
    } finally {
      pending.current = false
      setSubmitting(false)
    }
  }

  const control = (key: CustomerField) => {
    const label = customerFieldLabels[key]
    const focus = { 'aria-label': label, autoFocus: field === key }
    const dropdown = { ...focus, defaultOpen: field === key }
    switch (key) {
      case 'sourceCategory': return <Select {...dropdown} onChange={changeSource} options={labels(SOURCE_LABEL)} />
      case 'channelId': return <Select {...dropdown} showSearch={search} loading={optionsLoading} placeholder="请选择渠道"
        labelRender={({ label, value }) => label ?? (original?.id === value ? original.name : value)}
        options={named(personal ? acq : channels.filter(item => item.channelType === channelType))} />
      case 'mainStatus': return <Select {...dropdown} options={labels(CUSTOMER_STATUS_LABEL)} />
      case 'intentionLevel': return <Select {...dropdown} allowClear options={labels(INTENTION_LABEL)} />
      case 'salesStage': return <Select {...dropdown} allowClear options={labels(SALES_STAGE_LABEL)} />
      case 'salesUserIds': return <Select {...dropdown} mode="multiple" showSearch={search} allowClear maxCount={20}
        loading={optionsLoading} placeholder="未分配" options={named(sales)}
        labelRender={({ label, value }) => label ?? editCust.salesOwners.find(s => s.id === value)?.name ?? value} />
      case 'downstreamSalesUserId': return <Select {...dropdown} allowClear showSearch={search} loading={optionsLoading}
        placeholder="未分配" options={named(people.filter(p => p.role === 'DOWNSTREAM_SALES'))}
        labelRender={({ label, value }) => label ?? editCust.downstreamSalesName ?? value} />
      case 'problemHandlerId': return <Select {...dropdown} showSearch={search} allowClear loading={optionsLoading}
        options={named(handlers)} labelRender={({ label, value }) => label ?? editCust.problemHandlerName ?? value} />
      case 'discoveredAt': return <Input {...focus} type="date" />
      case 'nextFollowUpAt': return <Input {...focus} type="datetime-local" />
      case 'score': return <InputNumber {...focus} precision={0} style={{ width: '100%' }} />
      case 'hasProblem': return <Switch {...focus} checkedChildren="是" unCheckedChildren="否" />
      case 'remark':
      case 'problemNote': return <Input.TextArea {...focus} autoSize={{ minRows: 2, maxRows: 6 }}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault()
            form.submit()
          }
        }} />
      default: return <Input {...focus} type={key === 'phone' ? 'tel' : 'text'}
        disabled={submitting || (key === 'name' && !canRename)}
        onBlur={event => {
          if (!field || pending.current || event.currentTarget.form?.contains(event.relatedTarget)) return
          if (!form.isFieldsTouched()) { onCancel(); return }
          onPhase?.('saving')
          form.submit()
        }} />
    }
  }
  const item = (key: CustomerField) => {
    const channel = key === 'channelId'
    const isName = key === 'name' || key === 'realName'
    const required = channel ? source !== editCust.sourceCategory || !!original
      : isName || key === 'sourceCategory' || key === 'mainStatus'
    const label = channel ? personal ? '获取渠道' : '第三方渠道' : customerFieldLabels[key]
    return <Form.Item key={channel ? source : key} name={channel && personal ? 'acquisitionChannelId' : key}
      label={field ? undefined : label} valuePropName={key === 'hasProblem' ? 'checked' : 'value'}
      rules={isName ? [{ required: true, whitespace: true, message: '请输入' + label }]
        : required ? [{ required: true, message: '请选择' + label }] : []}>
      {control(key)}
    </Form.Item>
  }
  const formBody = (
    <Form form={form} name="customer-edit" layout="vertical" disabled={submitting}
      className={field ? 'customer-inline-form' : 'crm-customer-editor'}
      initialValues={customerValues(editCust)} onFinish={submit} scrollToFirstError
      onValuesChange={() => onPhase?.('dirty')} onFinishFailed={() => onPhase?.('dirty')}
      onKeyDown={event => {
        if (field && event.key === 'Escape' && !event.nativeEvent.isComposing && !pending.current && !review) {
          event.stopPropagation()
          onCancel()
        }
      }}>
      {optionsFailed && <Alert showIcon type="warning" title="部分选项加载失败"
        action={<Button size="small" onClick={() => { setOptionsLoading(true); setAttempt(n => n + 1) }}>重试</Button>} />}
      {field ? <div className="customer-inline-row">
        {editChannel ? <>{item('sourceCategory')}{item('channelId')}</> : item(field)}
        <div className="customer-inline-actions" onMouseDown={event => event.preventDefault()}>
          <Button type="primary" htmlType="submit" title="保存" aria-label="保存" size="small"
            loading={submitting} icon={<CheckOutlined />} />
          <Button title="取消" aria-label="取消" size="small" disabled={submitting}
            icon={<CloseOutlined />} onClick={onCancel} />
        </div>
      </div> : <div className="customer-edit-grid">
        {item('name')}{item('realName')}{item('sourceCategory')}{item('channelId')}
        {item('discoveredAt')}{item('mainStatus')}{item('intentionLevel')}
      </div>}
    </Form>
  )
  return (
    <>
      {field ? formBody : <Modal open centered title={`修改客户 · ${editCust.customerNo}`} width={540}
        onCancel={() => { if (!submitting && !review) onCancel() }} onOk={() => form.submit()}
        confirmLoading={submitting} okText="保存修改" cancelText="取消" mask={{ closable: false }}
        closable={!submitting} keyboard={!submitting} cancelButtonProps={{ disabled: submitting }}>
        {formBody}
      </Modal>}
      {review && (
        <Modal open centered title="核对历史订单的渠道变更" width={680}
          mask={{ closable: false }} closable={!submitting} keyboard={!submitting}
          onCancel={() => setReview(undefined)} cancelText="返回修改" cancelButtonProps={{ disabled: submitting }}
          confirmLoading={submitting} okText="确认更正渠道" okButtonProps={{ disabled: !changeReason.trim() }}
          onOk={() => saveEdit({ ...review.payload, channelPreviewFingerprint: review.preview.fingerprint, channelChangeReason: changeReason.trim() })}>
          <p><strong>{editCust.name}</strong> · {editCust.customerNo}</p>
          <p>{[SOURCE_LABEL[editCust.sourceCategory], editCust.channel?.name || editCust.acquisitionChannel?.name].filter(Boolean).join(' · ')} → <strong>{review.target}</strong></p>
          <Alert showIcon type="warning" title={review.preview.message}
            description={`本次涉及该客户的 ${review.preview.rows.length} 笔订单。已收金额和服务状态保持不变，未结算分成将按新渠道重新计算或取消，原分成审核结果失效。`} />
          <Table size="small" rowKey="orderNo" pagination={false} scroll={{ x: 540, y: 260 }}
            style={{ margin: '16px 0' }} dataSource={review.preview.rows} columns={[
              { title: '订单', render: (_, r) => <>{r.orderNo}<br />{ORDER_STATUS_LABEL[r.status] || r.status}</> },
              { title: '已收金额', render: (_, r) => <>{r.currency} {fmtMoney(r.received)}</> },
              { title: '结算方式', render: (_, r) => r.oldMode === r.newMode ? FUND_MODE_LABEL[r.oldMode]
                : <>{FUND_MODE_LABEL[r.oldMode]}<br />→ {FUND_MODE_LABEL[r.newMode]}</> },
              { title: '应付分成（同币种）', render: (_, r) =>
                <>{r.oldCommission == null ? '无' : fmtMoney(r.oldCommission)} → {r.newCommission == null ? '无' : fmtMoney(r.newCommission)}</> },
            ]} />
          <label htmlFor="channel-change-reason">更正原因（必填，记入修改记录）</label>
          <Input.TextArea id="channel-change-reason" maxLength={200} rows={2} showCount
            value={changeReason} onChange={event => setChangeReason(event.target.value)} disabled={submitting} />
        </Modal>
      )}
    </>
  )
}
