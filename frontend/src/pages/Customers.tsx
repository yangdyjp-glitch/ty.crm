import { Facts, Note } from '../components/PreviewFields'
import { usePreview } from '../components/Preview'
import { PreviewData } from '../components/PreviewData'
import type { CustomerDetails } from './CustomerDetail'
import { useSavedRow } from '../components/useSavedRow'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type CSSProperties } from 'react'
import { useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import axios from 'axios'
import {
  Button, Dropdown,
  Alert,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Space,
  Table,
  Tag,
  Upload,
  message,
} from 'antd'
import type { TableColumnsType } from 'antd'
import { EllipsisOutlined, UploadOutlined } from '@ant-design/icons'
import { ActionBtn } from '../components/Actions'
import { scrollTableProps } from '../components/tableLayout'
import './customer-directory.css'
import client, { downloadFile } from '../api/client'
import type { CustomerOverviewRequests } from '../api/customerOverview'
import { apiErrorMessage } from '../api/errors'
import { useAuth } from '../auth/AuthContext'
import {
  loadAcqChannels,
  defaultAcquisitionChannelId,
  loadChannelOptions,
  loadUserOptions,
} from '../api/options'
import {
  CUSTOMER_STATUS_LABEL,
  CUSTOMER_STATUS_STYLE,
  FUND_MODE_LABEL,
  ORDER_STATUS_LABEL,
  fmtMoney,
  INTENTION_LABEL,
  SOURCE_LABEL,
  fmtDate,
  todayDate,
} from '../api/types'

type SourceCategory =
  | 'SELF'
  | 'INDIVIDUAL_THIRD_PARTY'
  | 'ENTERPRISE_THIRD_PARTY'

interface ChannelReference {
  id: number
  name: string
  channelType?: string
}

interface CustomerRow {
  id: number
  customerNo: string
  name: string
  realName?: string | null
  sourceCategory: SourceCategory
  mainStatus: string
  intentionLevel?: string | null
  discoveredAt?: string | null
  createdAt: string
  updatedAt: string
  salesOwners: NamedOption[]
  ownerUserId?: number | null
  ownerName?: string | null
  channel?: ChannelReference | null
  acquisitionChannel?: ChannelReference | null
}

interface CustomerListResponse {
  items: CustomerRow[]
  total: number
  hasMore?: boolean
  facets?: {
    sources: {category:SourceCategory;name?:string;value:string}[]
    owners: NamedOption[]
    counts: Record<string,number>
  }
}

interface NamedOption {
  id: number
  name: string
}

interface ChannelOption extends NamedOption {
  channelType: string
}

interface CustomerFormValues {
  name: string
  realName?: string
  phone?: string
  wechat?: string
  email?: string
  sourceCategory: SourceCategory
  channelId?: number
  acquisitionChannelId?: number
  ownerUserId?: number
  salesUserIds?: number[]
  intentionLevel?: string | null
  mainStatus: string
  discoveredAt?: string
  remark?: string
}

interface CustomerUpdatePayload {
  expectedUpdatedAt: string
  name?: string
  realName?: string
  intentionLevel: string | null
  mainStatus: string
  sourceCategory: SourceCategory
  channelId: number | null
  acquisitionChannelId: number | null
  discoveredAt?: string
  channelPreviewFingerprint?: string
  channelChangeReason?: string
}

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

interface DuplicateCustomer {
  id: number
  customerNo: string
  name: string
  channelName: string
  salesOwners: NamedOption[]
  alreadyResponsible: boolean
  canOpen: boolean
  matchReason: string
}

type CustomerIdentity = Pick<CustomerFormValues, 'name' | 'sourceCategory' | 'channelId' | 'acquisitionChannelId'>

interface CustomerErrorBody {
  message?: string | string[]
  duplicates?: DuplicateCustomer[]
}

interface ImportSummary {
  errors: string[]
  success: number
  duplicates: number
  failed: number
}

const UNASSIGNED_FILTER = '__UNASSIGNED__'
const COL = {no:102,date:108,person:134,source:164,status:128,action:166} as const
const customerStatusCssVars = (status: string) => {
  const style = CUSTOMER_STATUS_STYLE[status]
  return {
    '--customer-status-color': style.color,
    '--customer-status-bg': style.backgroundColor,
    '--customer-status-border': style.borderColor,
    '--ant-select-background-color': style.backgroundColor,
    '--ant-select-border-color': style.borderColor,
  } as CSSProperties
}
const customerStatusOptions = Object.entries(CUSTOMER_STATUS_LABEL).map(([value, label]) => ({
  value,
  label: <span className="customer-status-option" style={customerStatusCssVars(value)}>{label}</span>,
}))

function sourceChannelLabel(r: CustomerRow) {
  const channelName = r.channel?.name || r.acquisitionChannel?.name
  return `${SOURCE_LABEL[r.sourceCategory] || ''}${channelName ? '：' + channelName : ''}` || '—'
}

type Filters = Partial<Record<'sources'|'statuses'|'intentions'|'sales',string[]>>
type Position = { first:number; afterId?: number; focus?:number; offset:number }
type SavedList = { search:string; filters:Filters; position:Position }
// History belongs to the current authenticated object. Never persist customer rows or searches.
const returnToList = new WeakMap<object,Map<string,SavedList>>()
const batchSize=60
function queryParams(search:string, filters: Filters) {
  const params:Record<string,string>={}
  if (search) params.search=search
  for (const [field,values] of Object.entries(filters)) if (values?.length) params[field]=values.join(',')
  return params
}

export default function Customers() {
  const { user } = useAuth()
  const { key } = useLocation()
  return <Directory key={[key,user?.id,user?.role,user?.impersonator?.id].join('/')} />
}

function Directory() {
  const { user } = useAuth()
  const { key } = useLocation()
  const nav = useNavigate()
  const overview = useOutletContext<CustomerOverviewRequests>()
  const [saved] = useState(()=>user && returnToList.get(user)?.get(key))
  const [data, setData] = useState<CustomerListResponse>({ items: [], total: 0 })
  const feedback = useSavedRow()
  const [loading, setLoading] = useState(true)
  const [more,setMore]=useState(false)
  const [failed,setFailed]=useState(false)
  const [search,setSearch] = useState(saved?.search || '')
  const [input,setInput] = useState(search)
  const [filters,setFilters]=useState<Filters>(saved?.filters || {})
  const [reloadKey, setReloadKey] = useState(0)
  const params=useMemo(()=>queryParams(search,filters),[search,filters])
  const table=useRef<ComponentRef<typeof Table>>(null)
  const next=useRef<AbortController | null>(null)
  const position=useRef<Position|undefined>(saved?.position)
  const [hasNewer,setHasNewer]=useState(false)
  const readPosition = (focus?:number):Position|undefined => {
    const holder=table.current?.nativeElement.querySelector('.ant-table-tbody-virtual-holder')
    if (!holder) return
    const top=holder.getBoundingClientRect().top
    const first=Array.from(holder.querySelectorAll<HTMLElement>('[data-row-key]')).find(el=>el.getBoundingClientRect().bottom>top+1)
    if (!first) return
    const id=Number(first.dataset.rowKey), at=data.items.findIndex(row=>row.id===id)
    const afterId=at>12?data.items[at-13].id:hasNewer?data.items[0].id+1:undefined
    return {first:id,afterId,focus,offset:Math.max(0,Math.round(top-first.getBoundingClientRect().top))}
  }
  const openCustomer = (id: number) => {
    if(user) {
      const cache=returnToList.get(user) || new Map<string,SavedList>()
      const pos=readPosition(id) || {first:id,focus:id,offset:0}
      cache.set(key,{search,filters,position:pos})
      if (cache.size>12) cache.delete(cache.keys().next().value!)
      returnToList.set(user,cache)
    }
    const customerOverviewTicket = overview.start(String(id))
    nav(`/customers/${id}`, { state: { customerOverviewTicket,fromDirectory:true } })
  }
  const [modalOpen, setModalOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [assignTarget, setAssignTarget] = useState<CustomerRow | null>(null)
  const [assignedIds, setAssignedIds] = useState<number[]>([])
  const [duplicates, setDuplicates] = useState<DuplicateCustomer[]>([])
  const [duplicateOpen, setDuplicateOpen] = useState(false)
  const [duplicateIdentity, setDuplicateIdentity] = useState<CustomerIdentity | null>(null)
  const [selectedDuplicateId, setSelectedDuplicateId] = useState<number>()
  const [distinctMode, setDistinctMode] = useState(false)
  const [distinctReason, setDistinctReason] = useState('')
  const [checkingDuplicate, setCheckingDuplicate] = useState(false)
  const [form] = Form.useForm<CustomerFormValues>()
  const customRealName = useRef(false)
  const [sourceCat, setSourceCat] = useState<SourceCategory>('SELF')
  const [channels, setChannels] = useState<ChannelOption[]>([])
  const [acq, setAcq] = useState<NamedOption[]>([])
  const [sales, setSales] = useState<NamedOption[]>([])
  const [editCust, setEditCust] = useState<CustomerRow | null>(null)
  const [editForm] = Form.useForm<CustomerFormValues>()
  const [editSourceCat, setEditSourceCat] = useState<SourceCategory>('SELF')
  const [review, setReview] = useState<{ preview: ChannelReview; payload: CustomerUpdatePayload; target: string }>()
  const [changeReason, setChangeReason] = useState('')
  const [inlineUpdatingId, setInlineUpdatingId] = useState<number | null>(null)
  const [bodyHeight, setBodyHeight] = useState(320)
  useEffect(() => {
    // Load the detail UI while browsing the list. Customer data is requested on navigation.
    void import('./CustomerDetail').catch(() => {})
  }, [])
  useLayoutEffect(() => {
    // Ant's virtual list needs a pixel height. Measure the actual space below the
    // header so a wrapped toolbar or an impersonation banner also fits.
    const grid = table.current?.nativeElement
    const content = grid?.closest('main')
    const heading = grid?.querySelector('.ant-table-header')
    if (!content || !heading) return
    const resize = () => {
      const start = heading.getBoundingClientRect().bottom - content.getBoundingClientRect().top + content.scrollTop
      const padding = parseFloat(getComputedStyle(content).paddingBottom)
      setBodyHeight(Math.max(160, Math.floor(content.clientHeight - start - padding - 4)))
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(content)
    observer.observe(heading)
    content.querySelectorAll('.ty-crm-pagehead, .ty-customers-tools').forEach(el => observer.observe(el))
    return () => observer.disconnect()
  }, [])
  const watchedName = Form.useWatch('name', form)
  const watchedSource = Form.useWatch('sourceCategory', form)
  const watchedChannel = Form.useWatch('channelId', form)
  const watchedAcquisition = Form.useWatch('acquisitionChannelId', form)
  const duplicateIsCurrent = !!duplicateIdentity
    && duplicateIdentity.name === watchedName && duplicateIdentity.sourceCategory === watchedSource
    && (watchedSource === 'SELF' ? duplicateIdentity.acquisitionChannelId === watchedAcquisition : duplicateIdentity.channelId === watchedChannel)

  const canManageSales = user?.role === 'MARKET' || user?.role === 'BUSINESS_SUPERVISOR' || user?.role === 'ADMIN'
  const canCreate = canManageSales || user?.role === 'SALES'
  const canJoin = user?.role === 'SALES' || user?.role === 'BUSINESS_SUPERVISOR'
  const canEditCustomerName = user?.role === 'BUSINESS_SUPERVISOR' || user?.role === 'ADMIN'

  const reload = () => {
    position.current = readPosition()
    setLoading(true)
    setReloadKey(key=>key+1)
  }
  const resetList = () => {
    position.current=undefined
    setLoading(true)
    setReloadKey(key=>key+1)
  }

  const load = useCallback(async (signal:AbortSignal, extra:Record<string,number>) => {
    const {data:r}=await client.get<CustomerListResponse>('/customers',{
      params:{...params,pageSize:batchSize,...extra},noCache:true,signal,
    })
    return {...r,items:r.items.map(customer=>({...customer,salesOwners:customer.salesOwners ??
      (customer.ownerUserId ? [{id:customer.ownerUserId,name:customer.ownerName||'负责销售'}] : [])}))}
  },[params])
  // Run only once the new virtual list has committed. Dynamic row heights can
  // change again when the virtualizer measures the rows around the anchor.
  const pendingPosition=useRef<Position | 'start' | null>(null)
  useLayoutEffect(()=>{
    const pos=pendingPosition.current
    pendingPosition.current=null
    if (!pos) return
    if (pos==='start') {table.current?.scrollTo({top:0});return}
    const match=data.items.find(r=>r.id===pos.first) || data.items.find(r=>r.id<pos.first) || data.items.at(-1)
    const focus=pos.focus && data.items.find(r=>r.id===pos.focus)
    if (pos.focus && !focus) message.info('客户已变更或不再符合当前筛选，已返回相邻位置')
    if (!match) return
    let frame=0, tries=0, stable=0
    const locate=()=>{
      const holder=table.current?.nativeElement.querySelector('.ant-table-tbody-virtual-holder')
      const row=holder?.querySelector<HTMLElement>('[data-row-key="'+match.id+'"]')
      const offset=match.id===pos.first ? Math.min(pos.offset,(row?.offsetHeight||999)-2) : 0
      if (row && holder && Math.abs(row.getBoundingClientRect().top-holder.getBoundingClientRect().top+offset)<1.5) {
        stable++
      } else {
        stable=0
        table.current?.scrollTo({key:match.id,align:'start',offset:-offset})
      }
      if (++tries<10 && stable<2) frame=requestAnimationFrame(locate)
      else if(pos.focus) holder?.querySelector<HTMLElement>('[data-row-key="'+(focus||match).id+'"] .customer-name-link')?.focus({preventScroll:true})
    }
    frame=requestAnimationFrame(locate)
    return ()=>cancelAnimationFrame(frame)
  },[data.items])
  useEffect(() => {
    const controller = new AbortController(), signal=controller.signal
    const pos=position.current
    const initial = async () => {
      let r=await load(signal,{facets:1,...(pos?.afterId?{afterId:pos.afterId}:{})})
      const newer=!!pos?.afterId && r.items.length>0 && r.total>r.items.length
      if (pos?.afterId && !r.items.length && r.total) r=await load(signal,{facets:1})
      if(signal.aborted) return
      setMore(false);setFailed(false)
      pendingPosition.current=pos||'start'
      setHasNewer(newer);setData(r);position.current=undefined
    }
    void initial().catch(error=>{
      if (!signal.aborted) {setMore(false);setFailed(true);setHasNewer(false);setData({items:[],total:0});message.error(apiErrorMessage(error,'客户数据加载失败'))}
    }).finally(()=>{if (!signal.aborted) setLoading(false)})
    return ()=>{controller.abort();next.current?.abort();next.current=null}
  }, [reloadKey,load])
  const extend = async (up=false) => {
    if (loading || next.current || !data.items.length || !(up?hasNewer:data.hasMore)) return
    const controller=next.current=new AbortController(), signal=controller.signal
    setMore(true)
    try {
      const chunk=await load(signal,up?{beforeId:data.items[0].id}:{afterId:data.items.at(-1)!.id})
      if(signal.aborted) return
      const pos=up?readPosition():undefined
      const rows=up?[...chunk.items,...data.items]:[...data.items,...chunk.items]
      setData({...data,total:chunk.total,items:rows,hasMore:up?data.hasMore:chunk.hasMore})
      if(up){setHasNewer(!!chunk.hasMore);if(pos) pendingPosition.current=pos}
    } catch(error) {
      if(!signal.aborted)message.error(apiErrorMessage(error,'读取下一批客户失败，请重试'))
    } finally { if(next.current===controller){next.current=null;setMore(false)} }
  }
  const exportCustomers = async (all=false) => {
    const scope=all?{}:params
    try {
      const {data:{total}}=await client.get<{total:number}>('/customers/export-count',{params:scope,noCache:true})
      if(!total){message.info('当前范围没有可导出的客户');return}
      Modal.confirm({title:all?'导出全部可见客户':'导出当前结果',content:
        (all?'将忽略搜索和筛选，导出权限内全部 ':'按已提交搜索和筛选导出 ')+total+' 位客户，包含联系方式。',okText:'确认导出',
        onOk:async()=>{
          try {await downloadFile('/customers/export?'+new URLSearchParams({...scope,expectedCount:String(total)}),'客户.xlsx')}
          catch {message.error('导出失败或数量已变化，请刷新后重新确认');reload()}
        }})
    } catch (error) {message.error(apiErrorMessage(error,'无法核对导出数量'))}
  }

  useEffect(() => {
    const controller = new AbortController()
    if (!modalOpen || !watchedName?.trim() || !watchedSource) return
    const timer = setTimeout(() => {
      setCheckingDuplicate(true)
      const identity: CustomerIdentity = {
        name: watchedName, sourceCategory: watchedSource,
        channelId: watchedSource === 'SELF' ? undefined : watchedChannel,
        acquisitionChannelId: watchedSource === 'SELF' ? watchedAcquisition : undefined,
      }
      void client.post<DuplicateCustomer[]>('/customers/check-duplicate', identity, { signal: controller.signal })
        .then(({ data: matches }) => {
          if (controller.signal.aborted) return
          setDuplicates(matches)
          setDuplicateIdentity(identity)
          setSelectedDuplicateId(matches.length === 1 ? matches[0].id : undefined)
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) message.error(apiErrorMessage(error, '客户查重失败，提交时将再次检查'))
        })
        .finally(() => { if (!controller.signal.aborted) setCheckingDuplicate(false) })
    }, 400)
    return () => { clearTimeout(timer); controller.abort() }
  }, [modalOpen, watchedName, watchedSource, watchedChannel, watchedAcquisition])

  const openCreate = async () => {
    form.resetFields()
    customRealName.current = false
    setDuplicates([])
    setDuplicateOpen(false)
    setDistinctMode(false)
    setDistinctReason('')
    form.setFieldsValue({ sourceCategory: 'SELF', discoveredAt: todayDate(), salesUserIds: canJoin && user ? [user.id] : [] })
    setSourceCat('SELF')
    const [channelOptions, acquisitionOptions, salesOptions] = await Promise.all([
      loadChannelOptions().catch(() => []),
      loadAcqChannels().catch(() => []),
      canManageSales ? loadUserOptions('SALES').catch(() => []) : Promise.resolve(user ? [{ id: user.id, name: user.name }] : []),
    ])
    setChannels(channelOptions)
    setAcq(acquisitionOptions)
    setSales(salesOptions)
    form.setFieldValue('acquisitionChannelId', defaultAcquisitionChannelId(acquisitionOptions))
    setModalOpen(true)
  }

  const submitCreate = async (reason?: string) => {
    const v = await form.validateFields()
    setSubmitting(true)
    try {
      const { data: created } = await client.post<{id?: number}>('/customers', {
        ...v,
        channelId: v.sourceCategory === 'SELF' ? undefined : v.channelId,
        acquisitionChannelId: v.sourceCategory === 'SELF' ? v.acquisitionChannelId : undefined,
        distinctReason: reason,
      })
      feedback.confirm(created?.id)
      message.success('已创建')
      setModalOpen(false)
      setDuplicateOpen(false)
      reload()
    } catch (error: unknown) {
      const response = axios.isAxiosError<CustomerErrorBody>(error)
        ? error.response
        : undefined
      if (response?.status === 409) {
        const matches = response.data?.duplicates ?? []
        setDuplicates(matches)
        setDuplicateIdentity({ name: v.name, sourceCategory: v.sourceCategory,
          channelId: v.sourceCategory === 'SELF' ? undefined : v.channelId,
          acquisitionChannelId: v.sourceCategory === 'SELF' ? v.acquisitionChannelId : undefined })
        setSelectedDuplicateId(matches.length === 1 ? matches[0].id : undefined)
        setDistinctMode(false)
        setDuplicateOpen(true)
      } else {
        message.error(apiErrorMessage(error, '创建失败'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  const doJoin = async () => {
    if (!selectedDuplicateId || !duplicateIdentity || !duplicateIsCurrent) return
    const selected = duplicates.find((candidate) => candidate.id === selectedDuplicateId)
    setSubmitting(true)
    try {
      if (!selected?.alreadyResponsible && canJoin) {
        await client.post(`/customers/${selectedDuplicateId}/join-sales`, duplicateIdentity)
        feedback.confirm(selectedDuplicateId)
        message.success('已加入共同销售')
      }
      setDuplicateOpen(false)
      setModalOpen(false)
      openCustomer(selectedDuplicateId)
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '加入失败，请重新查重'))
    } finally { setSubmitting(false) }
  }

  const doAssign = async () => {
    if (!assignTarget) return
    setSubmitting(true)
    try {
      await client.post(`/customers/${assignTarget.id}/assign`, { salesUserIds: assignedIds, expectedUpdatedAt: assignTarget.updatedAt })
      feedback.confirm(assignTarget.id)
      message.success('已更新负责销售')
      setAssignTarget(null)
      reload()
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '指派失败'))
      if (axios.isAxiosError(error) && error.response?.status === 409) { setAssignTarget(null); reload() }
    } finally { setSubmitting(false) }
  }

  const doDelete = async (id: number) => {
    try {
      await client.delete(`/customers/${id}`)
      message.success('已删除')
      reload()
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '删除失败'))
    }
  }

  const openQuickEdit = async (customer: CustomerRow) => {
    const [channelOptions, acquisitionOptions] = await Promise.all([
      loadChannelOptions().catch(() => []), loadAcqChannels().catch(() => []),
    ])
    setChannels(channelOptions)
    setAcq(acquisitionOptions)
    setEditSourceCat(customer.sourceCategory)
    editForm.setFieldsValue({
      name: customer.name,
      realName: customer.realName ?? customer.name,
      intentionLevel: customer.intentionLevel ?? undefined,
      mainStatus: customer.mainStatus,
      sourceCategory: customer.sourceCategory,
      channelId: customer.channel?.id,
      acquisitionChannelId: customer.acquisitionChannel?.id
        ?? (customer.sourceCategory === 'SELF' ? defaultAcquisitionChannelId(acquisitionOptions) : undefined),
      discoveredAt: fmtDate(customer.discoveredAt ?? customer.createdAt),
    })
    setEditCust(customer)
  }
  const submitQuickEdit = async () => {
    const v = await editForm.validateFields()
    if (!editCust) return
    const payload: CustomerUpdatePayload = {
      expectedUpdatedAt: editCust.updatedAt,
      intentionLevel: v.intentionLevel ?? null,
      mainStatus: v.mainStatus,
      sourceCategory: v.sourceCategory,
      channelId: v.sourceCategory === 'SELF' ? null : (v.channelId ?? null),
      acquisitionChannelId: v.sourceCategory === 'SELF' ? (v.acquisitionChannelId ?? null) : null,
    }
    if (v.discoveredAt !== fmtDate(editCust.discoveredAt ?? editCust.createdAt)) payload.discoveredAt = v.discoveredAt
    if (canEditCustomerName && v.name !== editCust.name) payload.name = v.name
    if (v.realName?.trim() !== (editCust.realName ?? editCust.name)) payload.realName = v.realName?.trim()
    await saveEdit(payload)
  }

  const saveEdit = async (payload: CustomerUpdatePayload) => {
    if (!editCust || submitting) return
    setSubmitting(true)
    try {
      await client.patch(`/customers/${editCust.id}`, payload)
      feedback.confirm(editCust.id)
      message.success('已修改')
      setReview(undefined)
      setEditCust(null)
      reload()
    } catch (error: unknown) {
      const preview = axios.isAxiosError<ChannelReview>(error) && error.response?.data
      if (preview && preview.code === 'CHANNEL_REVIEW_REQUIRED') {
        const name = payload.sourceCategory === 'SELF'
          ? acq.find(a => a.id === payload.acquisitionChannelId)?.name
          : channels.find(c => c.id === payload.channelId)?.name
        setChangeReason('')
        setReview({ preview, payload, target: [SOURCE_LABEL[payload.sourceCategory], name].filter(Boolean).join(' · ') })
        return
      }
      message.error(apiErrorMessage(error, '操作失败'))
      if (axios.isAxiosError(error) && error.response?.status === 409) {
        setReview(undefined)
        setEditCust(null)
        reload()
      }
    } finally {
      setSubmitting(false)
    }
  }

  const updateInline = async (
    id: number,
    payload: Pick<CustomerUpdatePayload, 'mainStatus'> | Pick<CustomerUpdatePayload, 'intentionLevel'>,
  ) => {
    setInlineUpdatingId(id)
    try {
      const row = data.items.find((customer) => customer.id === id)
      if (!row) return
      await client.patch(`/customers/${id}`, { ...payload, expectedUpdatedAt: row.updatedAt })
      feedback.confirm(id)
      message.success('已修改')
      reload()
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '操作失败'))
      if (axios.isAxiosError(error) && error.response?.status === 409) reload()
    } finally {
      setInlineUpdatingId(null)
    }
  }

  const sourceFilters = (data.facets?.sources||[]).map(s=>({
    value:s.value,text:SOURCE_LABEL[s.category]+(s.name?'：'+s.name:'')
  })).sort((a,b)=>a.text.localeCompare(b.text,'zh-CN'))
  const ownerFilters = (data.facets?.owners||[]).map(o=>({text:o.name,value:o.id?String(o.id):UNASSIGNED_FILTER}))
    .sort((a,b)=>a.text.localeCompare(b.text,'zh-CN'))
  const statusCounts = data.facets?.counts
  const statusFilters = useMemo(
    () => Object.entries(CUSTOMER_STATUS_LABEL).map(([value, label]) => ({
      value,
      text: (
        <span className="customer-status-filter-option" style={customerStatusCssVars(value)}>
          <span>{label}</span>
          <span className="customer-status-filter-count">{statusCounts?.[value] ?? 0}</span>
        </span>
      ),
    })),
    [statusCounts],
  )

  const preview = usePreview({
    heading: '客户详情', rows: data.items, id: row => row.id,
    revealVirtual: key => table.current?.scrollTo({key, align:'start'}),
    describe: row => ({
      title: row.name, subtitle: row.customerNo, badge: CUSTOMER_STATUS_LABEL[row.mainStatus],
      tabs: [
        { label: '客户概况', body: <>
          <Facts values={[
            ['真实姓名',row.realName], ['意向', row.intentionLevel && INTENTION_LABEL[row.intentionLevel]],
            ['登记时间',fmtDate(row.discoveredAt ?? row.createdAt)], ['更新',fmtDate(row.updatedAt)],
            ['来源 / 渠道',sourceChannelLabel(row)], ['销售',row.salesOwners.map(owner => owner.name).join('、') || '未分配'],
          ]} />
        </> },
        { label: '联系与备注', body: <PreviewData<CustomerDetails> key={row.id} url={'/customers/'+row.id+'?view=overview'}>
          {info => <><Facts values={[
            ['电话',info.phone],['微信',info.wechat],['邮箱',info.email],
            ['下次跟进',info.nextFollowUpAt && fmtDate(info.nextFollowUpAt)],
          ]} /><Note label="备注">{info.remark || '暂无备注'}</Note></>}
        </PreviewData> },
      ],
      action: <button type="button" onClick={() => openCustomer(row.id)}>查看完整资料</button>,
    }),
  })

  const columns: TableColumnsType<CustomerRow> = [
    { title: '编号', dataIndex: 'customerNo', width: COL.no },
    { title: '时间', dataIndex: 'discoveredAt', width: COL.date, render: (value: unknown, customer) => fmtDate(value ?? customer.createdAt) },
    { title: '客户称呼', dataIndex: 'name', width: COL.person, render: (name: string, customer) => <a className="customer-name-link" tabIndex={0} onKeyDown={e=>{if(e.key==='Enter')openCustomer(customer.id)}} onClick={() => openCustomer(customer.id)}>{name}{customer.realName && customer.realName !== name && `（${customer.realName}）`}</a> },
    {
      title: '来源 / 渠道',
      width: COL.source,
      filters: sourceFilters,
      filterSearch: true,
      key:'sources', filteredValue:filters.sources || null,
      render: (_value: unknown, customer) => (
        <a onClick={() => openQuickEdit(customer)}>
          {sourceChannelLabel(customer)}
        </a>
      ),
    },
    {
      title: '状态',
      dataIndex: 'mainStatus',
      width: COL.status,
      filters: statusFilters,
      key:'statuses', filteredValue:filters.statuses || null,
      render: (status: string, customer) => (
        <Select
          className="customer-inline-select customer-status-select"
          size="small"
          value={status}
          disabled={inlineUpdatingId === customer.id}
          popupMatchSelectWidth={false}
          style={{ width: '100%', ...customerStatusCssVars(status) }}
          options={customerStatusOptions}
          onChange={(value) => updateInline(customer.id, { mainStatus: value })}
        />
      ),
    },
    {
      title: '意向',
      dataIndex: 'intentionLevel',
      width: 110,
      filters: [
        ...Object.entries(INTENTION_LABEL).map(([value, label]) => ({ text: label, value })),
        { text: '未填写', value: '__EMPTY__' },
      ],
      key:'intentions', filteredValue:filters.intentions || null,
      render: (intention: string | null, customer) => (
        <Select
          className="customer-inline-select"
          allowClear
          size="small"
          placeholder="未填写"
          value={intention || undefined}
          disabled={inlineUpdatingId === customer.id}
          popupMatchSelectWidth={false}
          style={{ width: '100%' }}
          options={Object.entries(INTENTION_LABEL).map(([value, label]) => ({ value, label }))}
          onChange={(value) => updateInline(customer.id, { intentionLevel: value ?? null })}
        />
      ),
    },
    {
      title: '分配',
      width: 126,
      filters: ownerFilters,
      filterSearch: true,
      key:'sales', filteredValue:filters.sales || null,
      render: (_value: unknown, customer) => {
        const label = customer.salesOwners.length ? <Space size={2} wrap>{customer.salesOwners.map((owner) => <Tag key={owner.id} color="green">{owner.name}</Tag>)}</Space> : <Tag>未分配</Tag>
        return canManageSales ? (
          <a onClick={async () => { setSales(await loadUserOptions('SALES').catch(() => [])); setAssignedIds(customer.salesOwners.map((owner) => owner.id)); setAssignTarget(customer) }}>{label}</a>
        ) : (
          label
        )
      },
    },
    {
      title: '操作',
      width: COL.action,
      render: (_value: unknown, customer) => (
        <div className="directory-actions">
          <ActionBtn tone="view" onClick={() => openCustomer(customer.id)}>详情</ActionBtn>
          {canCreate && <ActionBtn tone="edit" onClick={() => openQuickEdit(customer)}>修改</ActionBtn>}
          {user?.role === 'ADMIN' && <Dropdown trigger={['click']} placement="bottomRight"
            menu={{items:[{key:'delete',label:'删除客户',danger:true}],onClick:()=>Modal.confirm({
              title:'确认删除客户？', content:customer.customerNo+' · '+customer.name+'，此操作不可撤销。',
              okText:'删除',cancelText:'取消',okButtonProps:{danger:true},onOk:()=>doDelete(customer.id)
            })}}>
            <Button size="small" type="text" aria-label={customer.customerNo+' 更多操作'} icon={<EllipsisOutlined />} />
          </Dropdown>}
        </div>
      ),
    },
  ]

  const quickFilter = (field:'sales'|'statuses',values:string[]) => {
    setFilters(prev=>({...prev,[field]:values}))
    resetList()
  }
  const filtered=Object.keys(params).length>0
  return (
    <div className="customer-directory">
      <header className="ty-crm-pagehead">
        <div className="directory-heading">
          <h1>客户列表</h1>
          <strong>{loading?'…':failed?'—':data.total+' 位'}</strong>
          <span>{filtered?'当前筛选结果':'全部可见客户'}</span>
        </div>
        <div className="ty-header-actions">
        {canManageSales && (
          <Upload
            accept=".xlsx"
            showUploadList={false}
            customRequest={async ({ file, onSuccess, onError }) => {
              const fd = new FormData()
              fd.append('file', file as File)
              try {
                const { data } = await client.post<ImportSummary>('/customers/import', fd)
                const summary = `导入：成功${data.success}，重复${data.duplicates}，失败${data.failed}`
                if (data.errors?.length) {
                  Modal.warning({ title: summary, content: <div style={{ whiteSpace: 'pre-line' }}>{data.errors.join('\n')}</div> })
                } else {
                  message.success(summary)
                }
                onSuccess?.(data)
                reload()
              } catch (error) {
                const msg = apiErrorMessage(error, '导入失败')
                message.error(msg)
                onError?.(new Error(msg))
              }
            }}
          >
            <Button icon={<UploadOutlined />}>导入</Button>
          </Upload>
        )}
        <Dropdown.Button disabled={loading || failed} onClick={()=>void exportCustomers()}
          menu={{items:[{key:"all",label:"导出全部可见客户"}],onClick:()=>void exportCustomers(true)}}>
          导出当前结果（{data.total}）
        </Dropdown.Button>
        {canCreate && <Button type="primary" onClick={openCreate}>新增客户</Button>}
        </div>
      </header>
      <section className="ty-records" aria-label="客户记录">
        <div className="ty-customers-tools">
        <Input.Search
          aria-label="搜索客户"
          placeholder="称呼/真实姓名/电话/微信/编号"
          allowClear
          value={input} onChange={e=>setInput(e.target.value)}
          onSearch={value=>{setSearch(value.trim());resetList()}}
          style={{ width: 302 }}
        />
        <label>销售<Select aria-label="按负责销售筛选" mode="multiple" maxTagCount="responsive" placeholder="全部"
          className="crm-filter-trigger" classNames={{ popup: { root: 'crm-filter-menu' } }} listItemHeight={36} listHeight={324}
          allowClear showSearch optionFilterProp="label" popupMatchSelectWidth={220}
          options={ownerFilters.map(o=>({label:o.text,value:o.value}))} value={filters.sales||[]}
          onChange={values=>quickFilter('sales',values)} /></label>
        <label>状态<Select aria-label="按客户状态筛选" mode="multiple" maxTagCount="responsive" placeholder="全部"
          className="crm-filter-trigger" classNames={{ popup: { root: 'crm-filter-menu' } }} listItemHeight={36} listHeight={324}
          allowClear optionFilterProp="label" popupMatchSelectWidth={220}
          options={Object.entries(CUSTOMER_STATUS_LABEL).map(([value,label])=>({value,label}))}
          value={filters.statuses||[]} onChange={values=>quickFilter('statuses',values)} /></label>
        {preview.toggle}
        {filtered && <Button type="link" onClick={()=>{setSearch('');setInput('');setFilters({});resetList()}}>清除条件</Button>}
        {hasNewer && <Button loading={more} onClick={()=>void extend(true)}>加载前一批</Button>}
        {failed ? <Button onClick={reload}>重试</Button> :
          <span className="directory-status" role="status">{loading||more?'正在读取…':data.items.length<data.total?'已载入 '+data.items.length+' 位':'列表已更新'}</span>}
        </div>
        <div {...preview.frame}>
        <Table
        {...scrollTableProps}
        virtual
        ref={table}
        onChange={(_,values)=>{
          const selected:Filters={}
          for(const k of ['sources','statuses','intentions','sales'] as const)
            if(values[k]?.length) selected[k]=values[k]!.map(String)
          setFilters(selected);resetList()
        }}
        onScroll={event=>{
          const el=event.currentTarget
          if (el.scrollHeight-el.scrollTop-el.clientHeight<280) void extend()
          else if(el.scrollTop<60 && hasNewer) void extend(true)
        }}
        scroll={{ x: columns.reduce((width, column) => width + Number(column.width), 0), y: bodyHeight }}
        className="customer-list-table"
        rowKey="id"
        onRow={row => ({tabIndex:0, 'data-peek-key':row.id})}
        rowClassName={row => [feedback.highlight(row.id),preview.selected(row.id)].join(' ')}
        loading={loading}
        columns={columns}
        dataSource={data.items}
      />
        {preview.panel}</div>
      {data.hasMore && <Button type="link" loading={more} onClick={()=>void extend()}>加载下一批（已载入 {data.items.length} 位）</Button>}
      </section>

      <Modal title="新增客户" open={modalOpen} onCancel={() => setModalOpen(false)} onOk={() => submitCreate()} confirmLoading={submitting} okText={submitting ? '处理中…' : '确定'} maskClosable={false} cancelButtonProps={{ disabled: submitting }} destroyOnClose>
        <Form form={form} layout="vertical" initialValues={{ sourceCategory: 'SELF' }} onValuesChange={(changed) => {
          if ('realName' in changed) customRealName.current = !!changed.realName?.trim()
          if ('name' in changed && !customRealName.current) form.setFieldValue('realName', changed.name)
        }}>
          <Form.Item name="name" label="客户称呼" rules={[{ required: true, whitespace: true }]}>
            <Input placeholder="姓名、小红书昵称或微信称呼" />
          </Form.Item>
          <Form.Item name="realName" label="真实姓名"><Input placeholder="默认与客户称呼相同" /></Form.Item>
          <Form.Item name="discoveredAt" label="时间">
            <Input type="date" />
          </Form.Item>
          <Space wrap>
            <Form.Item name="phone" label="电话"><Input /></Form.Item>
            <Form.Item name="wechat" label="微信"><Input /></Form.Item>
            <Form.Item name="email" label="邮箱"><Input /></Form.Item>
          </Space>
          <Form.Item name="sourceCategory" label="来源" rules={[{ required: true }]}>
            <Select onChange={(value: SourceCategory) => { setSourceCat(value); form.setFieldValue('channelId', undefined); form.setFieldValue('acquisitionChannelId', value === 'SELF' ? defaultAcquisitionChannelId(acq) : undefined) }} options={Object.entries(SOURCE_LABEL).map(([k, v]) => ({ value: k, label: v }))} />
          </Form.Item>
          {sourceCat === 'SELF' ? (
            <Form.Item name="acquisitionChannelId" label="获取渠道" rules={[{ required: true, message: '请选择获取渠道' }]}>
              <Select options={acq.map((a) => ({ value: a.id, label: a.name }))} />
            </Form.Item>
          ) : (
            <Form.Item name="channelId" label="第三方渠道" rules={[{ required: true }]}>
              <Select options={channels.filter((c) => (sourceCat === 'INDIVIDUAL_THIRD_PARTY' ? c.channelType === 'INDIVIDUAL' : c.channelType === 'ENTERPRISE')).map((c) => ({ value: c.id, label: c.name }))} />
            </Form.Item>
          )}
          {duplicateIsCurrent && !!duplicates.length && (
            <Alert style={{ marginBottom: 16 }} type="warning" showIcon
              message={`该客户可能已存在（${duplicates.length} 条匹配）`}
              action={<Button size="small" loading={checkingDuplicate} onClick={() => { setDistinctMode(false); setDuplicateOpen(true) }}>核对客户</Button>} />
          )}
          <Form.Item name="salesUserIds" label="负责销售">
            <Select mode="multiple" allowClear={canManageSales} disabled={!canManageSales} options={sales.map((s) => ({ value: s.id, label: s.name }))} />
          </Form.Item>
          <Form.Item name="intentionLevel" label="意向">
            <Select allowClear options={Object.entries(INTENTION_LABEL).map(([k, v]) => ({ value: k, label: v }))} />
          </Form.Item>
          <Form.Item name="remark" label="备注"><Input.TextArea rows={2} /></Form.Item>
        </Form>
      </Modal>

      <Modal title="指派负责销售" open={!!assignTarget} onCancel={() => setAssignTarget(null)} onOk={doAssign} confirmLoading={submitting} destroyOnClose>
        <Select
          mode="multiple"
          allowClear
          value={assignedIds}
          style={{ width: '100%' }}
          placeholder="选择销售"
          options={sales.map((s) => ({ value: s.id, label: s.name }))}
          onChange={setAssignedIds}
        />
      </Modal>

      <Modal title="该客户可能已存在" width={620} open={duplicateOpen} onCancel={() => !submitting && setDuplicateOpen(false)} maskClosable={false}
        footer={[
          <Button key="cancel" disabled={submitting} onClick={() => setDuplicateOpen(false)}>取消</Button>,
          <Button key="distinct" disabled={submitting} onClick={() => setDistinctMode(true)}>不是同一人</Button>,
          ...(distinctMode ? [<Button key="create" type="primary" loading={submitting} disabled={!distinctReason.trim()} onClick={() => submitCreate(distinctReason.trim())}>建立独立客户</Button>]
            : [<Button key="join" type="primary" loading={submitting}
              disabled={!duplicateIsCurrent || !selectedDuplicateId || (!canJoin && !duplicates.find((d) => d.id === selectedDuplicateId)?.canOpen)}
              onClick={doJoin}>{duplicates.find((d) => d.id === selectedDuplicateId)?.alreadyResponsible || !canJoin ? '打开已有客户' : '确认同一客户并加入'}</Button>]),
        ]}>
        <Radio.Group style={{ width: '100%' }} value={selectedDuplicateId} onChange={(event) => setSelectedDuplicateId(event.target.value)}>
          <Space direction="vertical" style={{ width: '100%' }} size={12}>
            {duplicates.map((candidate) => <Radio value={candidate.id} key={candidate.id}>
              <div>{candidate.name} · {candidate.customerNo}</div>
              <div>{candidate.channelName} · {candidate.matchReason}</div>
              <div>负责销售：{candidate.salesOwners.map((owner) => owner.name).join('、') || '未分配'}{candidate.alreadyResponsible ? '（您已负责）' : ''}</div>
            </Radio>)}
          </Space>
        </Radio.Group>
        {distinctMode && <Form.Item label="区分说明" required style={{ marginTop: 16, marginBottom: 0 }}>
          <Input.TextArea rows={3} maxLength={500} value={distinctReason} onChange={(event) => setDistinctReason(event.target.value)} placeholder="填写能够区分两位客户的信息" />
        </Form.Item>}
      </Modal>

      <Modal title="修改客户" open={!!editCust} onCancel={() => { if (!submitting && !review) setEditCust(null) }} onOk={submitQuickEdit} confirmLoading={submitting} okText={submitting ? '处理中…' : '确定'} maskClosable={false} cancelButtonProps={{ disabled: submitting }} destroyOnClose>
        <Form form={editForm} layout="vertical">
          <Form.Item name="name" label="客户称呼" rules={[{ required: true, whitespace: true, message: '请输入客户称呼' }]}>
            <Input disabled={!canEditCustomerName} />
          </Form.Item>
          <Form.Item name="realName" label="真实姓名" rules={[{ required: true, whitespace: true, message: '请输入真实姓名' }]}>
            <Input />
          </Form.Item>
          <Form.Item name="intentionLevel" label="意向">
            <Select allowClear options={Object.entries(INTENTION_LABEL).map(([k, v]) => ({ value: k, label: v }))} />
          </Form.Item>
          <Form.Item name="mainStatus" label="状态" rules={[{ required: true }]}>
            <Select options={customerStatusOptions} />
          </Form.Item>
          <Form.Item name="discoveredAt" label="时间">
            <Input type="date" />
          </Form.Item>
          <Form.Item name="sourceCategory" label="来源" rules={[{ required: true }]}>
            <Select onChange={(value: SourceCategory) => { setEditSourceCat(value); editForm.setFieldValue('channelId', undefined); editForm.setFieldValue('acquisitionChannelId', value === 'SELF' ? defaultAcquisitionChannelId(acq) : undefined) }} options={Object.entries(SOURCE_LABEL).map(([k, v]) => ({ value: k, label: v }))} />
          </Form.Item>
          {editSourceCat === 'SELF' ? (
            <Form.Item name="acquisitionChannelId" label="获取渠道" rules={[{ required: true, message: '请选择获取渠道' }]}>
              <Select options={acq.map((a) => ({ value: a.id, label: a.name }))} />
            </Form.Item>
          ) : (
            <Form.Item name="channelId" label="第三方渠道" rules={[{ required: true }]}>
              <Select
                labelRender={({ value, label }) => label ?? (value === editCust?.channel?.id ? editCust?.channel?.name : value)}
                options={channels.filter((c) => (editSourceCat === 'INDIVIDUAL_THIRD_PARTY' ? c.channelType === 'INDIVIDUAL' : c.channelType === 'ENTERPRISE')).map((c) => ({ value: c.id, label: c.name }))}
              />
            </Form.Item>
          )}
        </Form>
      </Modal>
      {review && editCust && (
        <Modal open title="核对历史订单的渠道变更" width={680}
          maskClosable={false} closable={!submitting} keyboard={!submitting}
          onCancel={() => setReview(undefined)} cancelText="返回修改" cancelButtonProps={{ disabled: submitting }}
          confirmLoading={submitting} okText="确认更正渠道" okButtonProps={{ disabled: !changeReason.trim() }}
          onOk={() => saveEdit({ ...review.payload, channelPreviewFingerprint: review.preview.fingerprint, channelChangeReason: changeReason.trim() })}>
          <p><strong>{editCust.name}</strong> · {editCust.customerNo}</p>
          <p>{sourceChannelLabel(editCust)} → <strong>{review.target}</strong></p>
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
    </div>
  )
}
