import { createElement, useEffect, useState, type ComponentType } from 'react'

// Hover, focus and navigation share a single code request. Data loads only after mount.
function route(load: () => Promise<{ default: ComponentType }>) {
  let ready: ComponentType | undefined
  let request: ReturnType<typeof load> | undefined
  function prepare() {
    return request ??= load().then(module => {
      ready = module.default
      return module
    }, error => {
      request = undefined
      throw error
    })
  }
  function Page() {
    const [View, setView] = useState<ComponentType | undefined>(() => ready)
    const [failure, setFailure] = useState<{ error: unknown }>()
    useEffect(() => {
      if (View) return
      let active = true
      prepare().then(module => {
        if (active) setView(() => module.default)
      }, error => {
        if (active) setFailure({ error })
      })
      return () => { active = false }
    }, [View])
    if (failure) throw failure.error
    return View ? createElement(View) : createElement('div', { className: 'desk-loading', role: 'status' }, '正在加载页面…')
  }
  return { Page, prepare }
}

export const pages = {
  '/customers': route(() => import('./Customers')),
  '/orders': route(() => import('./Orders')),
  '/payments': route(() => import('./PaymentsAndRefunds')),
  '/commissions': route(() => import('./Commissions')),
  '/channels': route(() => import('./Channels')),
  '/products': route(() => import('./Products')),
  '/reports': route(() => import('./Reports')),
  '/users': route(() => import('./Users')),
  '/audit-logs': route(() => import('./AuditLogs')),
}

export function warmPage(key: string) {
  if (Object.hasOwn(pages, key)) void pages[key as keyof typeof pages].prepare().catch(() => {})
}
