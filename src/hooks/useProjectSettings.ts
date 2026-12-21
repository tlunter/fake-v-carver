import { useCallback, useRef, useState } from 'react'
import type { BlockBasis } from '../lib/stockBlock'
import { saveDepths } from '../lib/depthStorage'
import type { StoredDepths } from '../lib/depthStorage'
import { DEFAULT_DPI } from '../lib/vcarve'
import type { Unit } from '../lib/vcarve'

/** Settings that belong to the file as a whole, each saved under the file's name when changed. */
export function useProjectSettings(fileName: string) {
  const file = useRef(fileName)
  file.current = fileName

  const [defaultVBitId, setDefaultVBitIdState] = useState<string | null>(null)
  const [passes, setPassesState] = useState(4)
  const [unit, setUnitState] = useState<Unit>('in')
  const [dpi, setDpiState] = useState(DEFAULT_DPI)
  const [hideWaste, setHideWasteState] = useState(false)
  // Live update off = batch edits, then press Update
  const [liveUpdate, setLiveUpdateState] = useState(true)
  // 3D shows the minimum block around the cuts (default) or the SVG's full area
  const [stockMode, setStockModeState] = useState<'block' | 'full'>('block')
  // Size the block for the Shaper workstation (default) or from every cut
  const [blockBasis, setBlockBasisState] = useState<BlockBasis>('workstation')
  const [showRuler, setShowRulerState] = useState(false)

  /** Apply what was stored for (or imported with) a file; the caller persists any changes. */
  const load = useCallback((v: {
    defaultVBitId: string | null
    passes: number
    unit: Unit
    dpi: number
    stored: StoredDepths
  }) => {
    setDefaultVBitIdState(v.defaultVBitId)
    setPassesState(v.passes)
    setUnitState(v.unit)
    setDpiState(v.dpi)
    setHideWasteState(v.stored.hideWaste ?? false)
    setLiveUpdateState(v.stored.liveUpdate ?? true)
    setStockModeState(v.stored.stockMode ?? 'block')
    setBlockBasisState(v.stored.blockBasis ?? 'workstation')
    setShowRulerState(v.stored.ruler ?? false)
  }, [])

  const setDefaultVBitId = useCallback((id: string) => { setDefaultVBitIdState(id); saveDepths(file.current, { defaultVBitId: id }) }, [])
  const setPasses = useCallback((n: number) => { setPassesState(n); saveDepths(file.current, { passes: n }) }, [])
  const setUnit = useCallback((u: Unit) => { setUnitState(u); saveDepths(file.current, { unit: u }) }, [])
  const setDpi = useCallback((v: number) => { setDpiState(v); saveDepths(file.current, { dpi: v }) }, [])
  const setHideWaste = useCallback((v: boolean) => { setHideWasteState(v); saveDepths(file.current, { hideWaste: v }) }, [])
  const setLiveUpdate = useCallback((v: boolean) => { setLiveUpdateState(v); saveDepths(file.current, { liveUpdate: v }) }, [])
  const setStockMode = useCallback((m: 'block' | 'full') => { setStockModeState(m); saveDepths(file.current, { stockMode: m }) }, [])
  const setBlockBasis = useCallback((b: BlockBasis) => { setBlockBasisState(b); saveDepths(file.current, { blockBasis: b }) }, [])
  const toggleRuler = useCallback(() => {
    setShowRulerState(prev => {
      saveDepths(file.current, { ruler: !prev })
      return !prev
    })
  }, [])

  return {
    defaultVBitId, setDefaultVBitId,
    passes, setPasses,
    unit, setUnit,
    dpi, setDpi,
    hideWaste, setHideWaste,
    liveUpdate, setLiveUpdate,
    stockMode, setStockMode,
    blockBasis, setBlockBasis,
    showRuler, toggleRuler,
    load,
  }
}
