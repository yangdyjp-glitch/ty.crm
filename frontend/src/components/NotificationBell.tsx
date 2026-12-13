import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Button, Dropdown, Empty, List, message } from 'antd'
import { BellOutlined } from '@ant-design/icons'
import client from '../api/client'
import { apiErrorMessage } from '../api/errors'
import { useAuth } from '../auth/AuthContext'

interface NotificationItem {
  id: number
  title: string
  isRead: boolean
  relatedType?:string
  relatedId?:number
  unavailable?:boolean
}

interface NotificationScanResponse {
  scanned: {
    overdue: number
    pendingReview: number
    unpaid: number
  }
}

export default function NotificationBell() {
  const { user } = useAuth()
  return user ? <UserBell key={[user.id,user.role,user.impersonator?.id].join('/')} /> : null
}

function UserBell() {
  const {user}=useAuth()
  const navigate=useNavigate()
  const key=['crm-unread',user?.id,user?.role,user?.impersonator?.id].join('/')
  const [count, setCount] = useState(0)
  const [items, setItems] = useState<NotificationItem[]>([])
  const [open, setOpen] = useState(false)
  const refreshCount=useRef<()=>void>(()=>{})
  const listRequest = useRef({sequence:0})

  const loadCount=()=>refreshCount.current()

  const loadList = useCallback(async (signal?: AbortSignal) => {
    const requestId = ++listRequest.current.sequence
    try {
      const { data } = await client.get<NotificationItem[]>('/notifications', {
        noCache: true,
        signal,
      })
      if (!signal?.aborted && requestId === listRequest.current.sequence) setItems(data)
    } catch {
      if (!signal?.aborted && requestId === listRequest.current.sequence) {setItems([]);message.error("读取通知失败，请重试")}
    }
  }, [])

  useEffect(() => {
    const ctrl=new AbortController()
    const listState=listRequest.current
    const ttl=60000
    let timer=0, last=0, running=false, again=false
    const hidden=()=>document.visibilityState!=='visible'||ctrl.signal.aborted
    function schedule(delay:number) {
      clearTimeout(timer)
      if(!hidden())timer=window.setTimeout(()=>void poll(),Math.max(0,delay))
    }
    function cached() {
      try {
        const row=JSON.parse(localStorage.getItem(key)||'null')
        if(row && Number.isSafeInteger(row.count) && Number.isFinite(row.at) && row.at>=last && row.at<=Date.now()){
          last=row.at;setCount(row.count)
        }
      } catch { /* Private storage unavailable. Continue with an in-tab timer. */ }
    }
    async function poll(force=false) {
      if (hidden()) return
      if (running) { if(force) again=true;return }
      running=true
      const sync=async()=>{
        if(hidden()) return
        cached()
        if(!force && Date.now()-last<ttl) return
        const { data } = await client.get<{count:number}>('/notifications/unread-count',{noCache:true,signal:ctrl.signal})
        if(ctrl.signal.aborted) return
        setCount(data.count);last=Date.now()
        try {localStorage.setItem(key,JSON.stringify({count:data.count,at:last}))} catch { /* Best effort. */ }
      }
      let retry=false
      try {if(navigator.locks) await navigator.locks.request(key,sync);else await sync()}
      catch {retry=true}
      finally {
        running=false
        if(again){again=false;void poll(true)}
        else schedule(retry?ttl:last+ttl-Date.now())
      }
    }
    refreshCount.current=()=>{void poll(true)}
    const visible=()=>schedule(0)
    const receive=(e:StorageEvent)=>{if(e.key===key && !hidden()){cached();schedule(last+ttl-Date.now())}}
    document.addEventListener('visibilitychange',visible)
    window.addEventListener('storage',receive)
    schedule(0)
    return ()=>{
      ctrl.abort();clearTimeout(timer);listState.sequence++
      refreshCount.current=()=>{}
      document.removeEventListener('visibilitychange',visible)
      window.removeEventListener('storage',receive)
    }
  }, [key])

  const onOpen = (o: boolean) => {
    setOpen(o)
    if(o){setItems([]);void loadList()}
  }
  const readAll = async () => {
    try {
      await client.post('/notifications/read-all')
      await Promise.all([loadCount(), loadList()])
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '标记通知失败'))
    }
  }
  const scan = async () => {
    try {
      const { data } = await client.post<NotificationScanResponse>('/notifications/scan')
      message.success(`扫描完成：逾期${data.scanned.overdue}，待审核${data.scanned.pendingReview}，未缴${data.scanned.unpaid}`)
      await Promise.all([loadCount(), loadList()])
    } catch (error: unknown) {
      message.error(apiErrorMessage(error, '扫描通知失败'))
    }
  }

  const follow = (n:NotificationItem) => {
    setOpen(false)
    if(!n.isRead) void client.post('/notifications/'+n.id+'/read').then(loadCount).catch(()=>message.warning("通知未能标为已读"))
    if(n.unavailable) {message.info("记录已移除或当前无访问权限");return}
    if(n.relatedType==='Commission') navigate('/commissions?tab=pending')
    else if(n.relatedId && ['Order','Customer'].includes(n.relatedType||''))
      navigate((n.relatedType==='Customer'?'/customers/':'/orders/')+n.relatedId)
  }

  const panel = (
    <div style={{ width: 340, background: '#fff', boxShadow: '0 2px 12px rgba(0,0,0,0.15)', borderRadius: 0, padding: 8, maxHeight: 420, overflow: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 8px' }}>
        <b>通知</b>
        <span style={{ fontSize: 13 }}>
          {user?.role === 'ADMIN' && <a onClick={scan} style={{ marginRight: 12 }}>立即扫描</a>}
          <a onClick={readAll}>全部已读</a>
        </span>
      </div>
      <small>点击通知标为已读，业务状态以详情为准。</small>
      {items.length ? (
        <List
          size="small"
          dataSource={items}
          renderItem={(n: NotificationItem) => (
            <List.Item style={{ opacity: n.isRead ? 0.45 : 1 }}>
              <Badge status={n.isRead ? 'default' : 'processing'} text={<Button type="link" style={{whiteSpace:"normal",height:"auto",textAlign:"left"}} onClick={()=>follow(n)}>{n.title}</Button>} />
            </List.Item>
          )}
        />
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无通知" />
      )}
    </div>
  )

  return (
    <Dropdown open={open} onOpenChange={onOpen} popupRender={() => panel} trigger={['click']} placement="bottomLeft">
      <Button
        type="text"
        title="通知"
        aria-label={count ? `通知，${count} 条未读` : '通知'}
        aria-expanded={open}
        icon={
          <Badge count={count} size="small">
            <BellOutlined style={{ fontSize: 18, color: '#fff' }} />
          </Badge>
        }
      />
    </Dropdown>
  )
}
