import type { ReactNode } from 'react'

interface HeaderProps {
  title: ReactNode
  count?: ReactNode
  scope?: ReactNode
  actions?: ReactNode
  eyebrow?: string
  snapshot?: boolean
}

export default function PageHeader({ title, count, scope, actions, eyebrow, snapshot = true }: HeaderProps) {
  const now = new Date()
  return (
    <header className="crm-heading">
      <div className="crm-heading-text">
        <h1 title={eyebrow}>{title}</h1>
        {count != null && <strong>{count}</strong>}
        {scope && <div className="crm-scope">{scope}</div>}
      </div>
      <div className="crm-heading-actions">
        {snapshot && <span className="crm-date">数据快照 · {now.getFullYear()}/{now.getMonth()+1}/{now.getDate()}</span>}
        {actions}
      </div>
    </header>
  )
}

export function ListPage({ children, ...header }: HeaderProps & { children: ReactNode }) {
  return <>
    <PageHeader {...header} />
    <section className="crm-data-panel">{children}</section>
  </>
}
