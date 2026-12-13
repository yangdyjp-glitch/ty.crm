import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKey, MouseEvent, ReactNode } from 'react'

const interactive = 'a,button,input,textarea,select,label,summary,[contenteditable=true],[role=button],[role=combobox],[role=menuitem],[role=checkbox],[role=switch],[data-no-preview],.ant-select,.ant-dropdown-trigger,.ant-picker,.ant-popconfirm,[role=link],[aria-haspopup]'
const modal = 'dialog[open],[aria-modal=true],.ant-modal-wrap,.ant-drawer-open,.ant-popover,.ant-select-dropdown,.ant-dropdown,[data-radix-popper-content-wrapper],.progress-status-editor'
type Key = string | number
type Tab = { label: string; body: ReactNode }
type Summary = {
  title: string; subtitle?: string; badge?: string; avatar?: string
  tabs: Tab[]; action?: ReactNode
}
type Options<T> = {
  heading: string; rows: readonly T[]; id: (row: T) => Key; describe: (row: T) => Summary
  revealVirtual?: (id: Key) => void
}
import { PaneIcon } from './PreviewFields'

export function usePreview<T>({ heading, rows, id, describe, revealVirtual }: Options<T>) {
  const frame = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [selection, setSelection] = useState<{ key: string; expanded: boolean; tab: number } | null>(null)
  const index = selection ? rows.findIndex(row => String(id(row)) === selection.key) : -1
  const expanded = index >= 0 && !!selection?.expanded
  const item = expanded ? describe(rows[index]) : undefined
  const tab = item?.tabs[selection?.tab ?? 0] ? selection?.tab ?? 0 : 0
  const rowNodes = () => Array.from(frame.current?.querySelectorAll<HTMLElement>('[data-peek-key]') ?? [])
  function reveal(key: Key) {
    if (!frame.current?.isConnected) return
    const target = rowNodes().find(node => node.dataset.peekKey === String(key))
    if (!target) { revealVirtual?.(key); return }
    const scroll = target.closest('.table-scroll,.ant-table-body,.ant-table-tbody-virtual-holder,.peek-scroll')
    const header = scroll?.querySelector('thead')?.getBoundingClientRect().height ?? 0
    const bounds = scroll?.getBoundingClientRect()
    const r = target.getBoundingClientRect()
    if (scroll && bounds) {
      const start = bounds.top + header
      const end = bounds.top + scroll.clientHeight
      if (r.top < start) scroll.scrollTop -= Math.ceil(start - r.top)
      else if (r.bottom > end) scroll.scrollTop += Math.ceil(r.bottom - end)
    } else if (r.top < 72 || r.bottom > window.innerHeight) {
      target.scrollIntoView({block:'center',inline:'nearest'})
    }
  }
  function choose(key: Key, move = false) {
    setSelection(old => ({ key: String(key), expanded: true, tab: old?.expanded ? old.tab : 0 }))
    if (move) requestAnimationFrame(() => reveal(key))
  }
  function close() {
    setSelection(old => old && { ...old, expanded: false })
    if (frame.current?.querySelector('.peek-panel')?.contains(document.activeElement))
      trigger.current?.focus({preventScroll:true})
  }
  function toggle() {
    if (expanded) { close(); return }
    if (!rows.length) return
    const start = rowNodes().find(el => {
      const bounds = el.closest('.table-scroll,.ant-table-body,.ant-table-tbody-virtual-holder,.peek-scroll')?.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return box.height && box.top >= (bounds?.top ?? 64) - 1 && box.bottom <= (bounds?.bottom ?? window.innerHeight)
    })
    choose(index >= 0 ? id(rows[index]) : start?.dataset.peekKey ?? id(rows[0]), true)
  }
  function step(delta: number) {
    const row = rows[index + delta]
    if (row) choose(id(row), true)
  }
  useEffect(() => {
    if (!expanded) return
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey ||
          !['Escape','ArrowUp','ArrowDown'].includes(e.key) || !frame.current?.offsetWidth) return
      const target = e.target as HTMLElement
      if (target.closest('input,textarea,select,[contenteditable=true],[role=combobox],[role=menu],[role=listbox],[role=slider],[role=spinbutton]') ||
          Array.from(document.querySelectorAll<HTMLElement>(modal)).some(el => el.offsetWidth && el.getAttribute('aria-hidden') !== 'true')) return
      e.preventDefault()
      if (e.key === 'Escape') close()
      else step(e.key === 'ArrowUp' ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  function activate(e: MouseEvent | ReactKey) {
    const el = e.target as HTMLElement
    if (!e.currentTarget.contains(el)) return
    const key = el.closest<HTMLElement>('[data-peek-key]')?.dataset.peekKey
    if (!key || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    if ('key' in e && (e.key !== 'Enter' || el.closest(interactive))) return
    if (!el.closest('[data-preview-trigger]') && (el.closest(interactive) || window.getSelection()?.type === 'Range')) return
    choose(key)
  }
  const panel = item && <aside className="peek-panel" aria-label={heading}>
    <div className="peek-head">
      <strong>{heading}</strong><span>{index + 1} / {rows.length}</span>
      {([-1,1] as const).map(d => <button key={d} type="button" disabled={!rows[index+d]} aria-label={d < 0 ? '上一条' : '下一条'} onClick={() => step(d)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d={d<0?'M3 10l5-5 5 5':'M3 6l5 5 5-5'}/></svg>
      </button>)}
      <button type="button" aria-label="关闭详情栏" onClick={close}>×</button>
    </div>
    <div className="peek-content" key={selection?.key}>
      <div className="peek-identity" aria-live="polite">
        <span aria-hidden="true">{item.avatar || Array.from(item.title)[0]}</span>
        <div><h3>{item.title}</h3><small>{item.subtitle}</small></div>
        {item.badge && <b>{item.badge}</b>}
      </div>
      <div className="peek-tabs">{item.tabs.map((t,i)=><button key={t.label} type="button" aria-pressed={i===tab}
        onClick={() => setSelection(old => old && {...old, tab:i})}>{t.label}</button>)}</div>
      {item.tabs[tab].body}
    </div>
    <div className="peek-foot"><span>↑ ↓ 切换 &nbsp; Esc 收起</span>{item.action}</div>
  </aside>
  return {
    frame: {ref:frame, className: 'peek-frame' + (expanded ? ' is-open' : ''), onClick:activate, onKeyDown:activate},
    selected: (key: Key) => selection?.key === String(key) ? (expanded ? 'peek-active' : 'peek-last') : '',
    toggle: <button ref={trigger} type="button" className="peek-toggle" aria-expanded={expanded} disabled={!rows.length} onClick={toggle}>
      <PaneIcon/>{expanded ? '收起详情' : '详情栏'}
    </button>,
    panel,
  }
}
