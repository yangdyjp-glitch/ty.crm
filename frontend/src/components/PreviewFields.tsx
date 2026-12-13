import type { ReactNode } from 'react'

export function Facts({ values }: { values: [string, ReactNode][] }) {
  return <dl className="peek-facts">{values.map(([field, value]) =>
    <div key={field}><dt>{field}</dt><dd>{value == null || value === '' ? '—' : value}</dd></div>)}</dl>
}
export function Note({ label, children }: { label: string; children: ReactNode }) {
  return <div className="peek-note"><strong>{label}</strong><div>{children}</div></div>
}
export function PaneIcon() {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
    <rect x="2.5" y="4" width="19" height="16" rx="2"/><path d="M14 4v16"/>
  </svg>
}
export function PeekButton({ label }: { label: string }) {
  return <button className="peek-trigger" type="button" data-preview-trigger="" aria-label={'预览 · ' + label}
    title="在右侧查看详情"><PaneIcon /></button>
}
