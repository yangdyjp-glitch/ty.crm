import { useEffect, useRef, useState } from 'react'
import { Button, Form, Image, Input, Modal, message } from 'antd'
import { PictureOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons'
import client from '../api/client'
import { apiErrorMessage } from '../api/errors'

export interface OrderNote {
  id: number
  body: string
  imageType: string | null
  createdAt: string
  author: { name: string }
}

const noteTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const imageTypes = ['image/png', 'image/jpeg', 'image/webp']

function ScreenshotLink({ url }: { url: string }) {
  const [src, setSrc] = useState('')
  const [loading, setLoading] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => () => { if (src) URL.revokeObjectURL(src) }, [src])

  const show = async () => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    try {
      const { data } = await client.get<Blob>(url, { responseType: 'blob', signal: controller.signal })
      if (!controller.signal.aborted) setSrc(URL.createObjectURL(data))
    } catch {
      if (!controller.signal.aborted) message.error('无法读取截图，请刷新订单后重试')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  return <>
    <Button type="link" size="small" icon={<PictureOutlined />} loading={loading} onClick={show}>查看截图</Button>
    {src && <Image src={src} alt="订单备注截图" styles={{ root: { display: 'none' } }}
      preview={{ open: true, onOpenChange: open => { if (!open) setSrc('') } }} />}
  </>
}

export function OrderNoteHistory({ orderId, notes }: { orderId: string; notes: OrderNote[] }) {
  return <div className="order-note-history">{notes.map(note =>
    <article key={note.id}>
      <div className="order-note-meta">
        <strong>{note.author.name}</strong>
        <time dateTime={note.createdAt} title="日本时间">{noteTime.format(new Date(note.createdAt))}</time>
        {note.imageType && <ScreenshotLink url={`/orders/${orderId}/notes/${note.id}/screenshot`} />}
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

function NoteEditor({ orderId, orderNo, onAdded, close }: NoteEditorProps & { close: () => void }) {
  const [body, setBody] = useState('')
  const [image, setImage] = useState<{ file: File; url: string }>()
  const [imageReady, setImageReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const requestId = useRef('')
  useEffect(() => () => { if (image) URL.revokeObjectURL(image.url) }, [image])

  const select = (file?: File) => {
    if (submitting.current) return
    if (file && image) return message.warning('每条备注只能配一张截图，请先移除原图')
    if (file && !imageTypes.includes(file.type)) return message.error('请选择 PNG、JPG 或 WebP 图片')
    if (file && file.size > 10 * 1024 * 1024) return message.error('截图不能超过 10 MB')
    requestId.current = ''
    setImageReady(false)
    setImage(file ? { file, url: URL.createObjectURL(file) } : undefined)
  }

  const save = async () => {
    if (submitting.current || !body.trim() || (image && !imageReady)) return
    submitting.current = true
    setSaving(true)
    try {
      const form = new FormData()
      requestId.current ||= crypto.randomUUID()
      form.append('requestId', requestId.current)
      form.append('body', body.trim())
      if (image) form.append('screenshot', image.file)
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

  return <Modal open title={`添加订单备注 · ${orderNo}`} okText="保存备注" cancelText="取消"
    onOk={save} onCancel={() => { if (!submitting.current) close() }}
    confirmLoading={saving} cancelButtonProps={{ disabled: saving }} closable={!saving} mask={{ closable: false }}
    okButtonProps={{ disabled: !body.trim() || (!!image && !imageReady) }}>
    <div className="order-note-editor" onPaste={event => {
      const files = event.clipboardData.files
      if (!files.length) return
      event.preventDefault()
      if (files.length > 1) return message.warning('每条备注只能配一张截图')
      select(files[0])
    }}>
      <Form layout="vertical" component={false} disabled={saving}>
        <Form.Item required label="备注" htmlFor="order-note-text">
          <Input.TextArea id="order-note-text" autoFocus rows={4} maxLength={4000} showCount
            placeholder="填写备注，可在此粘贴截图" value={body}
            onChange={event => { requestId.current = ''; setBody(event.target.value) }} />
        </Form.Item>
        <input ref={picker} type="file" hidden accept={imageTypes.join(',')} disabled={saving}
          onChange={event => {
            const file = event.target.files?.[0]
            if (file) select(file)
            event.target.value = ''
          }} />
        <div className="order-note-file">
          {image ? <>
            <Image src={image.url} alt="待上传的截图" width={136} height={90} style={{ objectFit: 'contain' }}
              onLoad={() => setImageReady(true)} onError={() => message.error('无法读取截图，请移除后重新选择')} />
            <span>{image.file.name}<br />有权查看该订单的人也能查看截图</span>
            <Button type="link" danger onClick={() => select()}>移除截图</Button>
          </> : <>
            <Button icon={<UploadOutlined />} onClick={() => picker.current?.click()}>上传截图</Button>
            <span>选填，限 1 张 PNG、JPG 或 WebP，最大 10 MB</span>
          </>}
        </div>
      </Form>
    </div>
  </Modal>
}
