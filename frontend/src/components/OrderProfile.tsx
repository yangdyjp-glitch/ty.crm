import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Card, Empty, Select, Space, Spin, Switch, Tag, message } from 'antd'
import client from '../api/client'
import { apiErrorMessage } from '../api/errors'
import { useAuth } from '../auth/AuthContext'
import { canOpenSProfile, inPortal } from '../portal'

type Note = {
  id: string
  body: string
  date?: string
  updatedAt?: string | null
  updatedByImport?: boolean
  teacher?: string
  minutes?: number
}
type Service = { serviceId: string; studentName: string; serviceType: string; project: string; phase: string; latest?: Note | null; recentFollowUps?: Note[]; lessons?: Note[] }
type TeachingBalance =
  | { status: 'ready'; signedMinutes: number; openingMinutes: number; usedMinutes: number; remainingMinutes: number }
  | { status: 'pending'; reason: string }
type Group = { orderNo: string; product: string; enabled: boolean; services: Service[]; teachingBalance?: TeachingBalance }
type Candidate = { serviceId: string; studentName: string; project: string; phase: string; firstMonth?: string; channel?: string }
type Detail = Group & { candidates: Candidate[]; signedName: string; signing?: {channel:string;signedDay:string}; relatedOrders: {id:number;orderNo:string;product:string}[] }
function useRefreshingData<T>(load: () => Promise<T>) {
  const [data,setData] = useState<T>(), [error,setError] = useState('')
  const requests = useRef({ sequence: 0 })
  const refresh = useCallback(async () => {
    const state = requests.current, n = ++state.sequence
    try {
      const value = await load()
      if (state.sequence === n) { setData(value); setError('') }
    } catch(e) {
      if (state.sequence === n) setError(apiErrorMessage(e,'读取服务反馈失败'))
    }
  }, [load])
  useEffect(() => {
    const state = requests.current
    const initial = window.setTimeout(refresh, 0)
    const visible = () => { if (document.visibilityState === 'visible') void refresh() }
    const timer = window.setInterval(visible, 30000)
    window.addEventListener('focus',visible)
    return () => { state.sequence++; clearTimeout(initial); clearInterval(timer); window.removeEventListener('focus',visible) }
  }, [refresh])
  return {data,error,refresh}
}

function useFeedback<T>(url: string) {
  const load = useCallback(async () => (await client.get<T>(url, { noCache: true })).data, [url])
  return useRefreshingData(load)
}

function ProfileOrderLink({ crmUserId, orderNo, linked }: { crmUserId: number; orderNo: string; linked: boolean }) {
  const checkAccess = useCallback(() => canOpenSProfile(crmUserId), [crmUserId])
  const { data: allowed, error } = useRefreshingData(checkAccess)
  if (!allowed || error) return null
  return <a href={'/s-profile/#crm-orders/' + encodeURIComponent(orderNo)} target="_blank" rel="noreferrer">
    {linked ? '在 S Profile 查看' : '在 S Profile 处理此单'}
  </a>
}

const feedbackTimeFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function feedbackTime(value?: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? feedbackTimeFormat.format(timestamp) : null
}

function courseHours(minutes: number) {
  if (minutes % 15 === 0) return `${minutes / 60} 课时`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return hours ? `${hours} 课时 ${rest} 分钟` : `${rest} 分钟`
}

function CourseBalance({ balance }: { balance: TeachingBalance }) {
  return <section aria-label="授课课时" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline',
    gap: '4px 16px', marginTop: 12, padding: '8px 12px', background: '#f3f8f4' }}>
    {balance.status === 'ready' ? <>
      <strong style={{ color: '#166534' }}>剩余 {courseHours(balance.remainingMinutes)}</strong>
      <span>签约 {courseHours(balance.signedMinutes)}</span>
      <span>已用 {courseHours(balance.usedMinutes)}{balance.openingMinutes > 0 && <small>
        （建档前 {courseHours(balance.openingMinutes)}，已登记课次 {courseHours(balance.usedMinutes - balance.openingMinutes)}）
      </small>}</span>
      <small>1 课时 = 60 分钟</small>
    </> : <><strong>课时待核对</strong><span>{balance.reason}</span></>}
  </section>
}

function ServiceFeedback({ group }: { group: Group }) {
  return <>{group.teachingBalance && <CourseBalance balance={group.teachingBalance} />}{group.services.map(s => {
    const teaching = s.serviceType === 'teaching'
    // Snapshots saved before five-note history was available contain only latest.
    const notes = teaching ? s.lessons ?? [] : s.recentFollowUps ?? (s.latest ? [s.latest] : [])
    return <section key={s.serviceId} style={{ marginTop: 12, borderTop: '1px solid #eee', paddingTop: 12 }}>
      <Space wrap><strong>{s.studentName}</strong><span>服务项目 · {s.project || (teaching ? '授课服务' : '申请服务')}</span><Tag>教务 · {s.phase}</Tag>
        {!group.enabled && <Tag>关闭时留存</Tag>}</Space>
      <div style={{marginTop: 8}}>{teaching ? '授课总结' : '最近 5 条跟进'}</div>
      {notes.length ? notes.map(n => {
        // Older order snapshots can contain an imported column heading in the date field.
        const date = teaching ? n.date : n.date?.match(/^\d{4}-\d{2}(?:-\d{2})?$/)?.[0]
        const updated = feedbackTime(n.updatedAt)
        const meta = [
          date && (teaching ? '授课日期 ' : '跟进日期 ') + date,
          n.teacher,
          n.minutes ? n.minutes + ' 分钟' : '',
        ].filter(Boolean).join(' · ')
        return <div key={n.id} style={{marginBlock: 8}}>
          <small style={{ color: '#475569' }}>
            {updated ? <>
              更新时间 <time dateTime={n.updatedAt ?? undefined} title="日本时间">{updated}</time>
              {n.updatedByImport && '（首次导入）'}
            </> : '更新时间未记录'}
            {meta && ' · ' + meta}
          </small>
          <div style={{whiteSpace: 'pre-wrap'}}>{n.body}</div>
        </div>
      }) : <span style={{color:'#667085'}}>暂无{teaching ? '授课总结' : '跟进记录'}</span>}
    </section>
  })}</>
}
export function OrderProfile({ id }: { id: number }) {
  const { user } = useAuth()
  const path = '/orders/' + id
  const {data,error,refresh} = useFeedback<Detail>(path+'/profile')
  const [busy,setBusy] = useState(false), [selected,setSelected] = useState<string>()
  const [otherOrderIds,setOthers] = useState<number[]>([])
  const lock = useRef(false)
  const mutate = async (action: () => Promise<unknown>) => {
    if (lock.current) return
    lock.current = true; setBusy(true)
    try { await action(); setSelected(undefined); setOthers([]); await refresh() }
    catch(e) { message.error(apiErrorMessage(e,'保存失败')) }
    finally { lock.current = false; setBusy(false) }
  }
  const candidates = data?.candidates.filter(c=>!data.services.some(s=>s.serviceId===c.serviceId)) || []
  return <Card title="S Profile 服务反馈" style={{marginBottom:16}}>
    {error && <Alert type="error" message={error} action={<Button size="small" onClick={refresh}>重试</Button>} />}
    {!data && !error && <Spin />}
    {data && <><Space wrap><label htmlFor="profile-sync-switch">同步到 S Profile</label>
      <Switch id="profile-sync-switch" checked={data.enabled} loading={busy} onChange={enabled =>
        void mutate(()=>client.patch(path+'/profile-sync',{enabled}))} />
      <Tag color={data.enabled ? data.services.length ? 'green' : 'gold' : undefined}>
        {data.enabled ? data.services.length ? '已关联' : '已开启 · 待关联' : '未开启'}</Tag><span>签约产品 · {data.product}</span></Space>
      {data.enabled && <div style={{marginTop:12}}>
        {data.signing && <div style={{marginBottom: 8}}><Space size="large" wrap>
          <span>签约姓名 · {data.signedName}</span><span>签约渠道 · {data.signing.channel || '待补'}</span>
          <span>签约日期 · {data.signing.signedDay}</span></Space></div>}
        <Space wrap>
        {!!candidates.length && <><Select aria-label="选择同名学生的服务" placeholder="选择对应的 S Profile 服务" value={selected}
          style={{minWidth:310}} onChange={setSelected} options={candidates.map(c=>({value:c.serviceId,
          label:[c.studentName,c.project,c.phase,c.channel,c.firstMonth].filter(Boolean).join(' · ')}))} />
          {!!data.relatedOrders.length && <Select mode="multiple" aria-label="同一服务适用的其他订单" placeholder="可选 · 同时关联其他组合订单"
            style={{minWidth:260}} value={otherOrderIds} onChange={setOthers} options={data.relatedOrders.map(o=>({value:o.id,label:o.orderNo+' · '+o.product}))} />}
          <Button disabled={!selected || busy} onClick={()=>void mutate(()=>client.post(path+'/profile-links',{serviceId:selected,otherOrderIds}))}>确认关联</Button></>}
        {!error && inPortal && user && !user.impersonator && <ProfileOrderLink key={user.id} crmUserId={user.id}
          orderNo={data.orderNo} linked={data.services.length > 0} />}
      </Space></div>}
      <ServiceFeedback group={data} /></>}
  </Card>
}
export function CustomerProfile({ id }: { id: string }) {
  const {data,error,refresh} = useFeedback<Group[]>('/orders/customer/'+encodeURIComponent(id)+'/profile')
  return <>{error && <Alert type="error" message={error} action={<Button onClick={refresh}>重试</Button>} />}
    {!data && !error && <Spin />}
    {data?.length === 0 && <Empty description="暂无订单服务反馈" />}
    {data?.map(g=><Card key={g.orderNo} size="small" title={g.orderNo+' · '+g.product} style={{marginBottom:12}}>
      {!g.services.length && <Tag>{g.enabled ? '待关联' : '未开启同步'}</Tag>}<ServiceFeedback group={g} /></Card>)}</>
}
