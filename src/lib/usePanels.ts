import { useCallback, useEffect, useState } from 'react'

const STORAGE_KEY = 'fake-v-carver:panels'
const WIDE_QUERY = '(min-width: 1024px)'

type Side = 'left' | 'right'
type Prefs = Partial<Record<Side, boolean>>
/** Choices are remembered separately for wide and narrow screens, since they mean different things. */
interface StoredPrefs {
  wide: Prefs
  narrow: Prefs
}

function loadPrefs(): StoredPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      return { wide: parsed.wide ?? {}, narrow: parsed.narrow ?? {} }
    }
  } catch {
    // Unreadable or unavailable storage: use defaults
  }
  return { wide: {}, narrow: {} }
}

/**
 * Open/closed state of the left (layers) and right (settings) panels.
 *
 * On wide screens the panels sit beside the canvas and start open. On narrow screens they would cover it,
 * so they start closed and open as overlays. Each choice is remembered for its screen size.
 */
export function usePanels() {
  const [isWide, setIsWide] = useState(() => window.matchMedia(WIDE_QUERY).matches)
  const [prefs, setPrefs] = useState<StoredPrefs>(loadPrefs)

  useEffect(() => {
    const query = window.matchMedia(WIDE_QUERY)
    const onChange = () => setIsWide(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  const mode = isWide ? 'wide' : 'narrow'
  const isOpen = (side: Side) => prefs[mode][side] ?? isWide
  const leftOpen = isOpen('left')
  const rightOpen = isOpen('right')

  const setOpen = useCallback(
    (side: Side, open: boolean) => {
      setPrefs(prev => {
        const next = { ...prev, [mode]: { ...prev[mode], [side]: open } }
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
        } catch {
          // Best-effort
        }
        return next
      })
    },
    [mode]
  )

  // As overlays, the panels close on Escape
  useEffect(() => {
    if (isWide || (!leftOpen && !rightOpen)) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (leftOpen) setOpen('left', false)
      if (rightOpen) setOpen('right', false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isWide, leftOpen, rightOpen, setOpen])

  return {
    /** Panels sit beside the canvas (true) or float over it (false) */
    isWide,
    leftOpen,
    rightOpen,
    setOpen,
    toggle: (side: Side) => setOpen(side, !isOpen(side)),
  }
}
