import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'

function loadStored(storageKey: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

/**
 * Page choices (filters, sorts) kept in the address, so a filtered view can be
 * bookmarked or shared, and remembered in the browser, so coming back to the
 * page restores them.
 *
 * A value equal to its default is left out of the address. Opening the page
 * with none of these keys in the address brings back the last saved set;
 * opening it with any of them (a bookmark, a shared link) uses the address as
 * given. Several setters called together (Clear filters) land as one address
 * change, replacing the history entry rather than adding one.
 */
export function useUrlPrefs<K extends string>(defaults: Record<K, string>, storageKey: string) {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const keys = Object.keys(defaults) as K[]
  const inUrl = keys.some((k) => params.has(k))

  // Until the saved set has been moved into the address, read through it so
  // the first paint already shows the remembered view.
  const [fallback, setFallback] = useState<Record<string, string> | null>(() =>
    inUrl ? null : loadStored(storageKey),
  )

  useEffect(() => {
    if (!fallback) return
    const next = new URLSearchParams(params)
    let changed = false
    for (const k of keys) {
      const v = fallback[k]
      if (typeof v === 'string' && v !== defaults[k] && !next.has(k)) {
        next.set(k, v)
        changed = true
      }
    }
    setFallback(null)
    if (changed) navigate({ pathname: location.pathname, search: `?${next}` }, { replace: true })
    // Runs once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Remember whatever the address holds, however it got there.
  useEffect(() => {
    if (fallback) return
    const stored: Record<string, string> = {}
    for (const k of keys) {
      const v = params.get(k)
      if (v !== null) stored[k] = v
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify(stored))
    } catch {
      // Private mode or full storage: the address still carries the view.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search, fallback])

  const pending = useRef<URLSearchParams | null>(null)
  const edit = (apply: (next: URLSearchParams) => void) => {
    if (!pending.current) {
      pending.current = new URLSearchParams(window.location.search)
      queueMicrotask(() => {
        const next = pending.current
        pending.current = null
        if (!next) return
        const search = next.toString()
        navigate(
          { pathname: window.location.pathname, search: search ? `?${search}` : '' },
          { replace: true },
        )
      })
    }
    apply(pending.current)
  }
  const set = (key: K, value: string) =>
    edit((next) => {
      if (value === defaults[key]) next.delete(key)
      else next.set(key, value)
    })
  /** Drop an address key this hook doesn't own (an old-style deep link). */
  const drop = (name: string) => edit((next) => next.delete(name))

  const get = (key: K): string =>
    params.get(key) ?? (fallback && !inUrl ? fallback[key] : undefined) ?? defaults[key]

  return { get, set, drop }
}
