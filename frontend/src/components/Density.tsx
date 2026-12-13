import { useLayoutEffect, useState } from 'react'

const sizes = [[38,'紧凑'],[46,'标准'],[54,'舒展']] as const

export function Density({ account }: { account: string | number }) {
  const key = 'tyai:crm:density:' + account
  const [size, setSize] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(key))
      return sizes.find(([height]) => height === saved)?.[0] ?? 46
    } catch { return 46 }
  })
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.tyDensity = String(size)
    return () => { delete root.dataset.tyDensity }
  }, [size])
  return <div className="ty-density" role="group" aria-label="列表密度">
    <span>密度</span>
    {sizes.map(([height, label]) =>
      <button type="button" key={height} title={label + ' · ' + height + ' px'}
        aria-pressed={height === size} onClick={() => {
          setSize(height)
          try { localStorage.setItem(key, String(height)) } catch { /* Session-only if storage is unavailable. */ }
        }}>{label}</button>)}
  </div>
}
