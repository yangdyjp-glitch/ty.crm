import { useEffect, useState } from 'react'
import { Alert, Button, Form, Input, InputNumber, Modal, Select, Switch, Table, message } from 'antd'
import axios from 'axios'
import client from '../api/client'
import { customerPatch, customerValues, type CustomerPatch, type CustomerValues, type EditableCustomer, type SourceCategory } from '../api/customerEdit'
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
  compact?: boolean
  onCancel: () => void
  onSaved: () => void
  onStale: () => void
}

const labels = (items: Record<string, string>) => Object.entries(items).map(([value, label]) => ({ value, label }))
const named = (items: { id: number; name: string }[]) => items.map(item => ({ value: item.id, label: item.name }))
const search = { optionFilterProp: 'label' }

export function CustomerEditor({ customer, compact, onCancel, onSaved, onStale }: EditorProps) {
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
  const canRename = admin || user?.role === 'BUSINESS_SUPERVISOR'
  const canAssign = canRename || user?.role === 'MARKET'
  const canFollow = canRename || user?.role === 'SALES'

  useEffect(() => {
    let active = true
    const users = compact || !canAssign ? Promise.resolve([] as UserOption[]) : loadUserOptions(admin ? undefined : 'SALES')
    void Promise.allSettled([loadChannelOptions(), loadAcqChannels(), users]).then(([third, own, staff]) => {
      if (!active) return
      if (third.status === 'fulfilled') setChannels(third.value)
      if (own.status === 'fulfilled') setAcq(own.value)
      if (staff.status === 'fulfilled') setPeople(staff.value)
      setOptionsFailed([third, own, staff].some(result => result.status === 'rejected'))
      setOptionsLoading(false)
    })
    return () => { active = false }
  }, [admin, canAssign, compact, attempt])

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
    if (submitting) return
    setSubmitting(true)
    try {
      await client.patch(`/customers/${editCust.id}`, payload)
      message.success('已修改')
      setReview(undefined)
      onSaved()
    } catch (error: unknown) {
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
      setSubmitting(false)
    }
  }

  return (
    <>
      <Modal open centered title={`修改客户 · ${editCust.customerNo}`} width={compact ? 540 : 800}
        onCancel={() => { if (!submitting && !review) onCancel() }} onOk={() => form.submit()}
        confirmLoading={submitting} okText="保存修改" cancelText="取消" mask={{ closable: false }}
        closable={!submitting} keyboard={!submitting} cancelButtonProps={{ disabled: submitting }}>
        {optionsFailed && <Alert showIcon type="warning" message="部分渠道或人员选项加载失败，其他资料仍可保存"
          action={<Button size="small" onClick={() => { setOptionsLoading(true); setAttempt(n => n + 1) }}>重试</Button>} />}
        <Form form={form} className="crm-customer-editor" name="customer-edit" layout="vertical" disabled={submitting}
          initialValues={customerValues(editCust)} onFinish={submit} scrollToFirstError>
          {!compact && <h3>基本资料</h3>}
          <div className="customer-edit-grid">
            <Form.Item name="name" label="客户称呼" rules={[{ required: true, whitespace: true, message: '请输入客户称呼' }]}>
              <Input disabled={!canRename || submitting} />
            </Form.Item>
            <Form.Item name="realName" label="真实姓名" rules={[{ required: true, whitespace: true, message: '请输入真实姓名' }]}><Input /></Form.Item>
            {!compact && <>
              <Form.Item name="nickname" label="昵称"><Input /></Form.Item>
              <Form.Item name="phone" label="电话"><Input type="tel" /></Form.Item>
              <Form.Item name="wechat" label="微信"><Input /></Form.Item>
              <Form.Item name="email" label="邮箱"><Input /></Form.Item>
              <Form.Item name="countryRegion" label="国家 / 地区"><Input /></Form.Item>
              <Form.Item name="educationLevel" label="学历"><Input /></Form.Item>
              <Form.Item name="targetStage" label="目标阶段"><Input /></Form.Item>
              <Form.Item name="targetStartTime" label="目标入学时间"><Input /></Form.Item>
            </>}
          </div>
          {!compact && <h3>来源与负责人</h3>}
          <div className="customer-edit-grid">
            <Form.Item name="sourceCategory" label="来源" rules={[{ required: true, message: '请选择来源' }]}>
              <Select onChange={changeSource} options={labels(SOURCE_LABEL)} />
            </Form.Item>
            <Form.Item key={source} name={personal ? 'acquisitionChannelId' : 'channelId'}
              label={personal ? '获取渠道' : '第三方渠道'}
              rules={[{ required: source !== editCust.sourceCategory || !!original, message: '请选择渠道' }]}>
              <Select showSearch={search} loading={optionsLoading} placeholder="请选择渠道"
                labelRender={({ label, value }) => label ?? (original?.id === value ? original.name : value)}
                options={named(personal ? acq : channels.filter(item => item.channelType === channelType))} />
            </Form.Item>
            <Form.Item name="discoveredAt" label="登记日期"><Input type="date" /></Form.Item>
            {!compact && canAssign && <>
              <Form.Item name="marketOwnerName" label="市场负责人"><Input /></Form.Item>
              <Form.Item name="salesUserIds" label="负责销售">
                <Select mode="multiple" showSearch={search} allowClear maxCount={20} loading={optionsLoading}
                  placeholder="未分配" options={named(sales)}
                  labelRender={({ label, value }) => label ?? editCust.salesOwners.find(s => s.id === value)?.name ?? value} />
              </Form.Item>
              {admin && <Form.Item name="downstreamSalesUserId" label="下游销售">
                <Select allowClear showSearch={search} loading={optionsLoading} placeholder="未分配"
                  options={named(people.filter(p => p.role === 'DOWNSTREAM_SALES'))}
                  labelRender={({ label, value }) => label ?? editCust.downstreamSalesName ?? value} />
              </Form.Item>}
            </>}
          </div>
          {!compact && <h3>销售与跟进</h3>}
          <div className="customer-edit-grid">
            <Form.Item name="mainStatus" label="客户状态" rules={[{ required: true, message: '请选择状态' }]}>
              <Select options={labels(CUSTOMER_STATUS_LABEL)} />
            </Form.Item>
            <Form.Item name="intentionLevel" label="意向"><Select allowClear options={labels(INTENTION_LABEL)} /></Form.Item>
            {!compact && canFollow && <>
              <Form.Item name="salesStage" label="销售阶段"><Select allowClear options={labels(SALES_STAGE_LABEL)} /></Form.Item>
              <Form.Item name="score" label="客户评分"><InputNumber precision={0} style={{ width: '100%' }} /></Form.Item>
              <Form.Item name="nextFollowUpAt" label="下次跟进"><Input type="datetime-local" /></Form.Item>
              <Form.Item name="hasProblem" label="有问题" valuePropName="checked"><Switch /></Form.Item>
              <Form.Item name="problemHandlerId" label="问题处理人">
                <Select showSearch={search} allowClear loading={optionsLoading} options={named(handlers)}
                  labelRender={({ label, value }) => label ?? editCust.problemHandlerName ?? value} />
              </Form.Item>
              <Form.Item name="problemNote" label="问题说明"><Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} /></Form.Item>
            </>}
          </div>
          {!compact && <Form.Item name="remark" label="备注"><Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>}
        </Form>
      </Modal>
      {review && (
        <Modal open centered title="核对历史订单的渠道变更" width={680}
          mask={{ closable: false }} closable={!submitting} keyboard={!submitting}
          onCancel={() => setReview(undefined)} cancelText="返回修改" cancelButtonProps={{ disabled: submitting }}
          confirmLoading={submitting} okText="确认更正渠道" okButtonProps={{ disabled: !changeReason.trim() }}
          onOk={() => saveEdit({ ...review.payload, channelPreviewFingerprint: review.preview.fingerprint, channelChangeReason: changeReason.trim() })}>
          <p><strong>{editCust.name}</strong> · {editCust.customerNo}</p>
          <p>{[SOURCE_LABEL[editCust.sourceCategory], editCust.channel?.name || editCust.acquisitionChannel?.name].filter(Boolean).join(' · ')} → <strong>{review.target}</strong></p>
          <Alert showIcon type="warning" message={review.preview.message}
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
