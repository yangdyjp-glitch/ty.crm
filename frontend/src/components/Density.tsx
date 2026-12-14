import { useLayoutEffect, useState } from 'react'

const sizes = [[38,'紧凑'],[46,'标准'],[54,'舒展']] as const

export function Density({ account, canAdjust }: { account: string | number; canAdjust: boolean }) {
  const key = 'tyai:crm:density:' + account
  const [size, setSize] = useState(() => {
    if (!canAdjust) return 46
    try {
      const saved = Number(localStorage.getItem(key))
      return sizes.find(([height]) => height === saved)?.[0] ?? 46
    } catch { return 46 }
  })
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.tyDensity = String(canAdjust ? size : 46)
    return () => { delete root.dataset.tyDensity }
  }, [size, canAdjust])
  if (!canAdjust) return null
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
