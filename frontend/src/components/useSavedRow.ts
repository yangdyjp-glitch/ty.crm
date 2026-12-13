import { useCallback, useEffect, useState } from 'react'

type RowId = string | number

// Key feedback to the confirmed record, even if a sort moved it during the request.
export function useSavedRow() {
  const [saved, setSaved] = useState<{ id: RowId; again: boolean }>()
  const confirm = useCallback((id: RowId | null | undefined) => {
    if (id == null) return
    setSaved(last => ({ id, again: !last?.again }))
  }, [])
  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => setSaved(undefined), 1400)
    return () => window.clearTimeout(timer)
  }, [saved])
  const highlight = (id: RowId) => saved?.id === id ? (saved.again ? 'desk-saved again' : 'desk-saved') : ''
  return { confirm, highlight }
}
