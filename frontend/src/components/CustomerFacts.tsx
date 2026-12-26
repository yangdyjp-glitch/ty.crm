import { useState } from 'react'
import { EditOutlined } from '@ant-design/icons'
import { message } from 'antd'
import dayjs from 'dayjs'
import { canEditCustomerField, customerFieldLabels, type CustomerField } from '../api/customerEdit'
import { CUSTOMER_STATUS_LABEL, INTENTION_LABEL, SALES_STAGE_LABEL, SOURCE_LABEL, fmtDate } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import type { CustomerDetails } from '../pages/CustomerDetail'
import { CustomerEditor } from './CustomerEditor'

function displayValue(c: CustomerDetails, field: CustomerField) {
  switch (field) {
    case 'realName': return c.realName ?? c.name
    case 'salesUserIds': return c.salesOwners.map(owner => owner.name).join('、') || '未分配'
    case 'downstreamSalesUserId': return c.downstreamSalesUserId ? c.downstreamSalesName || '已停用' : null
    case 'problemHandlerId': return c.problemHandlerId ? c.problemHandlerName || '已停用' : null
    case 'hasProblem': return c.hasProblem ? '是' : '否'
    case 'sourceCategory': return SOURCE_LABEL[c.sourceCategory]
    case 'channelId': return (c.channel?.name || c.acquisitionChannel?.name || '') +
      (c.commissionRateSnapshot != null ? `（比例快照 ${c.commissionRateSnapshot}%）` : '')
    case 'mainStatus': return CUSTOMER_STATUS_LABEL[c.mainStatus]
    case 'intentionLevel': return c.intentionLevel && INTENTION_LABEL[c.intentionLevel]
    case 'salesStage': return c.salesStage && SALES_STAGE_LABEL[c.salesStage]
    case 'discoveredAt': return fmtDate(c.discoveredAt ?? c.createdAt)
    case 'nextFollowUpAt': return c.nextFollowUpAt && dayjs(c.nextFollowUpAt).format('YYYY-MM-DD HH:mm')
    default: return c[field]
  }
}

interface Props {
  customer: CustomerDetails
  onSaved: () => Promise<boolean>
  onStale: () => void
}

export function CustomerFacts({ customer, onSaved, onStale }: Props) {
  const { user } = useAuth()
  const [flow, setFlow] = useState<{
    active?: CustomerField
    phase?: 'clean' | 'dirty' | 'saving'
    next?: CustomerField
  }>({})
  const { active } = flow
  const begin = (field: CustomerField) => {
    // Text blur precedes click. Wait for the refreshed version before opening the next field.
    if (flow.phase === 'saving') { setFlow(current => ({ ...current, next: field })); return }
    if (flow.phase === 'dirty') {
      message.info('请先保存或取消当前字段的修改')
      return
    }
    setFlow({ active: field })
  }
  const editor = (field: CustomerField) => (
    <CustomerEditor key={field} customer={customer} field={field}
      onPhase={phase => setFlow(current => ({ active: current.active, phase,
        next: phase === 'saving' ? current.next : undefined }))}
      onCancel={() => setFlow({})}
      onSaved={async () => {
        const refreshed = await onSaved()
        setFlow(current => ({ active: refreshed ? current.next : undefined }))
      }}
      onStale={() => { setFlow({}); onStale() }} />
  )
  const item = (field: CustomerField) => {
    const label = customerFieldLabels[field]
    const value = displayValue(customer, field)
    const empty = value == null || value === ''
    const editable = canEditCustomerField(user?.role, field)
    return <div className="customer-fact" key={field}>
      <span className="customer-label">{label}：</span>
      {active === field ? editor(field) : editable ?
        <button type="button" className="customer-value" title={`修改${label}`}
          aria-label={`修改${label}，${empty ? '未填写' : value}`} onClick={() => begin(field)}>
          <span>{empty ? '—' : value}</span><EditOutlined aria-hidden />
        </button> : <span>{empty ? '—' : value}</span>}
    </div>
  }
  return <div className="customer-facts-grid">
    <div className="customer-fact">
      <span className="customer-label">编号：</span>
      <span {...{ elementtiming: 'crm-customer-number' }}>{customer.customerNo}</span>
    </div>
    {item('name')}{item('realName')}{item('nickname')}
    {item('phone')}{item('wechat')}{item('email')}{item('discoveredAt')}
    {item('marketOwnerName')}{item('salesUserIds')}
    <div className="customer-source-pair">
      {active === 'sourceCategory' || active === 'channelId'
        ? editor(active) : <>{item('sourceCategory')}{item('channelId')}</>}
    </div>
    {item('countryRegion')}{item('educationLevel')}{item('targetStage')}{item('targetStartTime')}
    {item('mainStatus')}{item('intentionLevel')}{item('salesStage')}{item('nextFollowUpAt')}
    {item('score')}{item('hasProblem')}{item('problemHandlerId')}
    {user?.role === 'ADMIN' && item('downstreamSalesUserId')}
    <div className="customer-wide">{item('problemNote')}</div>
    <div className="customer-wide">{item('remark')}</div>
  </div>
}
