import { useEffect, useState, type ReactNode } from 'react'
import client from '../api/client'
import { apiErrorMessage } from '../api/errors'

// Mounted only for the selected detail tab. Navigation cancels its request.
export function PreviewData<T>({ url, children }: {url: string; children: (item: T) => ReactNode}) {
  const [result, setResult] = useState<{data?: T; error?: string}>({})
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    client.get<T>(url, {signal, noCache:true}).then(({data}) => {
      if (!signal.aborted) setResult({data})
    }).catch(error => {
      if (!signal.aborted) setResult({error:apiErrorMessage(error,'详情读取失败')})
    })
    return () => controller.abort()
  }, [url, attempt])
  if (result.error) return <div role="alert">{result.error} <button type="button" onClick={() => {
    setResult({}); retry(n => n+1)
  }}>重试</button></div>
  return result.data ? children(result.data) : <div className="desk-loading" role="status">正在读取详情…</div>
}
