import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'

// Storage is namespaced by the authenticated account before this module loads.
// Write on edits, rather than on unmount: navigation can destroy the iframe.
export function usePlannerDraftState<T>(field: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const key = `planner-draft-v1:${field}`
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      if (raw === null) return initial
      const saved = JSON.parse(raw)
      if (saved === null) return initial === null ? saved : initial
      if (Array.isArray(initial)) return Array.isArray(saved) ? saved : initial
      return typeof saved === typeof initial ? saved : initial
    } catch { return initial }
  })
  const current = useRef(value)
  const update = useCallback<Dispatch<SetStateAction<T>>>((action) => {
    const next = typeof action === 'function'
      ? (action as (previous: T) => T)(current.current) : action
    current.current = next
    try { localStorage.setItem(key, JSON.stringify(next)) } catch {
      // A full/disabled browser store must not block editing.
    }
    setValue(next)
  }, [key])
  return [value, update]
}
