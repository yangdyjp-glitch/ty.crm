import { useEffect, useRef, useState } from 'react'
import { Button, Form, Image, Input, Modal, Spin, message } from 'antd'
import { CloseOutlined, PictureOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons'
import client from '../api/client'
import { apiErrorMessage } from '../api/errors'

export interface OrderNote {
  id: number
  body: string
  imageType: string | null
  screenshotCount?: number
  createdAt: string
  author: { name: string }
}

const noteTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const imageTypes = ['image/png', 'image/jpeg', 'image/webp']
const maxScreenshots = 9

function ScreenshotGallery({ url, count, close }: { url: string; count: number; close: () => void }) {
  const [current, setCurrent] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [src, setSrc] = useState<string | null>()

  useEffect(() => {
    const controller = new AbortController()
    let objectUrl = ''
    void client.get<Blob>(url, {
      params: { position: current + 1 }, responseType: 'blob', signal: controller.signal,
    }).then(({ data }) => {
      if (controller.signal.aborted) return
      objectUrl = URL.createObjectURL(data)
      setSrc(objectUrl)
    }).catch(() => {
      if (!controller.signal.aborted) setSrc(null)
    })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url, current, attempt])

  return <Image.PreviewGroup
    items={Array.from({ length: count }, (_, i) => ({ src: i === current && src ? src : undefined }))}
    preview={{
      open: true, current,
      alt: count === 1 ? '订单备注截图' : `订单备注截图 ${current + 1}`,
      onOpenChange: open => { if (!open) close() },
      onChange: next => {
        if (next === current) return
        setSrc(undefined)
        setCurrent(next)
      },
      imageRender: node => src ? node : src === null
        ? <Button onClick={() => { setSrc(undefined); setAttempt(n => n + 1) }}>读取失败，点击重试</Button>
        : <Spin size="large" aria-label="正在读取截图" />,
    }} />
}

function ScreenshotLink({ url, count }: { url: string; count: number }) {
  const [open, setOpen] = useState(false)
  if (!count) return null
  return <>
    <Button type="link" size="small" icon={<PictureOutlined />} onClick={() => setOpen(true)}>
      {count > 1 ? `查看截图（${count} 张）` : '查看截图'}
    </Button>
    {open && <ScreenshotGallery url={url} count={count} close={() => setOpen(false)} />}
  </>
}

export function OrderNoteHistory({ orderId, notes }: { orderId: string; notes: OrderNote[] }) {
  return <div className="order-note-history">{notes.map(note =>
    <article key={note.id}>
      <div className="order-note-meta">
        <strong>{note.author.name}</strong>
        <time dateTime={note.createdAt} title="日本时间">{noteTime.format(new Date(note.createdAt))}</time>
        <ScreenshotLink url={`/orders/${orderId}/notes/${note.id}/screenshot`}
          count={note.screenshotCount ?? (note.imageType ? 1 : 0)} />
      </div>
      <p>{note.body}</p>
    </article>
  )}</div>
}

interface NoteEditorProps {
  orderId: string
  orderNo: string
  onAdded: (note: OrderNote) => void
}

export function AddOrderNote({ orderId, orderNo, onAdded, disabled }: NoteEditorProps & { disabled: boolean }) {
  const [open, setOpen] = useState(false)
  return <>
    <Button size="small" icon={<PlusOutlined />} disabled={disabled} onClick={() => setOpen(true)}>添加备注</Button>
    {open && <NoteEditor orderId={orderId} orderNo={orderNo} onAdded={onAdded} close={() => setOpen(false)} />}
  </>
}

type DraftImage = { file: File; url: string; status: 'loading' | 'ready' | 'error' }

function NoteEditor({ orderId, orderNo, onAdded, close }: NoteEditorProps & { close: () => void }) {
  const [body, setBody] = useState('')
  const [images, setImages] = useState<DraftImage[]>([])
  const [saving, setSaving] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const requestId = useRef('')
  const previews = useRef(new Set<string>())
  const canSave = !!body.trim() && images.every(image => image.status === 'ready')
  useEffect(() => {
    const urls = previews.current
    return () => urls.forEach(url => URL.revokeObjectURL(url))
  }, [])

  const select = (files: FileList | null) => {
    if (submitting.current || !files?.length) return
    if (images.length + files.length > maxScreenshots) {
      return message.warning(`每条备注最多 ${maxScreenshots} 张截图，当前已选 ${images.length} 张，本次未添加`)
    }
    const batch = Array.from(files)
    if (batch.some(file => !imageTypes.includes(file.type))) return message.error('请选择 PNG、JPG 或 WebP 图片')
    if (batch.some(file => file.size > 10 * 1024 * 1024)) return message.error('每张截图不能超过 10 MB')
    const additions = batch.map((file): DraftImage => {
      const url = URL.createObjectURL(file)
      previews.current.add(url)
      return { file, url, status: 'loading' }
    })
    requestId.current = ''
    setImages(current => [...current, ...additions])
  }

  const remove = (url: string) => {
    if (submitting.current) return
    requestId.current = ''
    previews.current.delete(url)
    URL.revokeObjectURL(url)
    setImages(current => current.filter(image => image.url !== url))
  }

  const setStatus = (url: string, status: DraftImage['status']) => {
    setImages(current => current.map(image => image.url === url ? { ...image, status } : image))
  }

  const save = async () => {
    if (submitting.current || !canSave) return
    submitting.current = true
    setSaving(true)
    try {
      const form = new FormData()
      requestId.current ||= crypto.randomUUID()
      form.append('requestId', requestId.current)
      form.append('body', body.trim())
      for (const image of images) form.append('screenshot', image.file)
      const { data } = await client.post<OrderNote>(`/orders/${orderId}/notes`, form)
      onAdded(data)
      message.success('已添加备注')
      close()
    } catch (error) {
      message.error(apiErrorMessage(error, '备注保存失败，请重试'))
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return <Modal open width={580} title={`添加订单备注 · ${orderNo}`} okText="保存备注" cancelText="取消"
    onOk={save} onCancel={() => { if (!submitting.current) close() }}
    confirmLoading={saving} cancelButtonProps={{ disabled: saving }} closable={!saving} mask={{ closable: false }}
    okButtonProps={{ disabled: !canSave }}>
    <div className="order-note-editor" onPaste={event => {
      const files = event.clipboardData.files
      if (!files.length) return
      event.preventDefault()
      select(files)
    }}>
      <Form layout="vertical" component={false} disabled={saving}>
        <Form.Item required label="备注" htmlFor="order-note-text">
          <Input.TextArea id="order-note-text" autoFocus rows={4} maxLength={4000} showCount
            placeholder="填写备注，可在此连续粘贴截图" value={body}
            onChange={event => { requestId.current = ''; setBody(event.target.value) }} />
        </Form.Item>
        <input ref={picker} type="file" hidden multiple accept={imageTypes.join(',')} disabled={saving}
          onChange={event => {
            select(event.target.files)
            event.target.value = ''
          }} />
        <div className="order-note-file">
          <Button icon={<UploadOutlined />} disabled={saving || images.length >= maxScreenshots}
            onClick={() => picker.current?.click()}>{images.length ? '继续添加' : '上传截图'}</Button>
          <span>选填，可多选 PNG、JPG 或 WebP，每张最多 10 MB</span>
          <strong aria-live="polite">{images.length} / {maxScreenshots} 张</strong>
        </div>
        {images.length > 0 && <>
          <Image.PreviewGroup>
            <div className="order-note-thumbnails">
              {images.map((image, i) => <div className="order-note-thumbnail" key={image.url} title={image.file.name}>
                {image.status === 'error'
                  ? <span role="alert">无法读取，请移除</span>
                  : <Image src={image.url} alt={`待上传的截图 ${i + 1}`} width="100%" height="100%" style={{ objectFit: 'contain' }}
                      onLoad={() => setStatus(image.url, 'ready')} onError={() => setStatus(image.url, 'error')} />}
                <span className="order-note-index">{i + 1}</span>
                <Button size="small" shape="circle" icon={<CloseOutlined />} title="移除截图"
                  aria-label={`移除第 ${i + 1} 张截图`} onClick={() => remove(image.url)} />
              </div>)}
            </div>
          </Image.PreviewGroup>
          <div className="order-note-visibility">有权查看该订单的人也能查看截图</div>
        </>}
      </Form>
    </div>
  </Modal>
}
