import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DropZone } from './components/DropZone'
import { SvgCanvas } from './components/SvgCanvas'
import { SettingsPanel } from './components/SettingsPanel'
import { InfoPanel } from './components/InfoPanel'
import { LayersPanel } from './components/LayersPanel'
import { parseSvg, parseSvgDims, flattenPath, buildTransformFromAttributes, AUTO_SELECTED_CUT_TYPES, SELECTABLE_CUT_TYPES, VCARVABLE_CUT_TYPES } from './lib/svgParser'
import type { CutType } from './lib/svgParser'
import { retypeSvg } from './lib/cutTypes'
import type { SvgPathInfo, Point } from './lib/svgParser'
import { degToRad, computePxPerMm, DEFAULT_DPI } from './lib/vcarve'
import { computeRingsAsync } from './lib/ringsClient'
import type { RingPathInput } from './lib/rings'
import type { Unit, PassInfo } from './lib/vcarve'
import { buildOutputSvg, downloadSvg } from './lib/svgExporter'
import type { GeneratedRing } from './lib/svgExporter'
import { loadTooling, saveTooling, resolveDefaultVBit, resolveLayerVBit, getVBits, getCutStatus, largestFlatDiameter, smallestFlatDiameter, getCoreBoxBits, coreBoxRun, chamferRun, FALLBACK_SIDE_GAP_IN } from './lib/bits'
import type { Tooling, FlatBit, DepthRange } from './lib/bits'
import { fmtBit, fmtDepthNumber } from './lib/bits'
import { loadDepths, saveDepths, pickKnown } from './lib/depthStorage'
import { buildCutPlan, toInches } from './lib/cutPlan'
import { computeBlock, cropPlanToBlock } from './lib/stockBlock'
import type { StockBlock, BlockBasis } from './lib/stockBlock'
import { computeStockAsync, remeshAsync } from './lib/heightfieldClient'
import type { Viewer3DData, Viewer3DHighlight, ProbeResult } from './components/Viewer3D'
import { Opaque } from './lib/opaque'
import { offsetContoursToCurves } from './lib/offsetEngine'
import { limitRings } from './lib/limitRings'
import { usePanels } from './lib/usePanels'
import type { ArtworkBounds } from './components/CanvasRuler'
import { createBackup, parseBackup, applyBackup } from './lib/backup'
import { bitSpec, parseDepthAttr, resolveImportedBits } from './lib/convertedFile'
import type { ExportConfig, ExportLayerConfig } from './lib/convertedFile'
import { saveBlob, chooseSaveTarget, baseName } from './lib/download'
import { meshToBinaryStl } from './lib/stl'

// three.js is large; load it only when the 3D view is first opened
const Viewer3D = lazy(() => import('./components/Viewer3D').then(m => ({ default: m.Viewer3D })))
import { SHAPER_GUIDE_FILL } from './lib/shaperColors'

/**
 * Yield control back to the browser event loop so rendering and user
 * interactions can proceed between heavy computation steps.
 *
 * Uses MessageChannel instead of setTimeout(fn, 0) because browsers clamp
 * setTimeout to a minimum of ~4ms after nesting. MessageChannel posts a
 * macrotask with no artificial delay — the same approach React's own
 * scheduler uses internally.
 */
const yieldFrame = (() => {
  const channel = new MessageChannel()
  const callbacks: Array<() => void> = []
  channel.port1.onmessage = () => callbacks.shift()?.()
  return () => new Promise<void>(resolve => {
    callbacks.push(resolve)
    channel.port2.postMessage(null)
  })
})()

/** The block as a rectangle in SVG px, for drawing on the 2D canvas. */
function blockRectPx(block: StockBlock, pxPerInch: number) {
  return { x: block.x * pxPerInch, y: block.y * pxPerInch, w: block.width * pxPerInch, h: block.height * pxPerInch }
}

/** Header button that shows or hides a side panel. */
function PanelToggle({ side, open, onClick }: { side: 'left' | 'right'; open: boolean; onClick: () => void }) {
  const label = side === 'left' ? 'layers' : 'settings'
  return (
    <button
      onClick={onClick}
      aria-pressed={open}
      aria-label={`${open ? 'Hide' : 'Show'} ${label} panel`}
      title={`${open ? 'Hide' : 'Show'} the ${label} panel`}
      className={[
        'flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg border transition-colors',
        open
          ? 'border-neutral-500 bg-neutral-700 text-neutral-100'
          : 'border-neutral-700 bg-neutral-900 text-neutral-400 hover:text-neutral-200',
      ].join(' ')}
    >
      <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
        <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
        {side === 'left' ? <path d="M6 2.75v10.5" /> : <path d="M10 2.75v10.5" />}
        {open && (side === 'left' ? <rect x="1.75" y="2.75" width="4.25" height="10.5" rx="1.5" fill="currentColor" stroke="none" opacity="0.55" /> : <rect x="10" y="2.75" width="4.25" height="10.5" rx="1.5" fill="currentColor" stroke="none" opacity="0.55" />)}
      </svg>
    </button>
  )
}

export default function App() {
  const panels = usePanels()
  // --- File state ---
  const [svgText, setSvgText] = useState<string | null>(null)
  const [fileName, setFileName] = useState<string>('design.svg')

  // --- Parsed paths ---
  const [rawPaths, setPaths] = useState<SvgPathInfo[]>([])
  // Layers switched to a different Shaper cut type than their SVG colors say ('' = back to the SVG's own)
  const [cutTypeOverrides, setCutTypeOverrides] = useState<Record<string, string>>({})
  const paths = useMemo(
    () =>
      rawPaths.map(p => {
        const t = cutTypeOverrides[p.id]
        return t && p.isClosed ? { ...p, cutType: t as CutType } : p
      }),
    [rawPaths, cutTypeOverrides]
  )
  // The SVG with any changed cut types painted in, so the canvas, the export and a re-import agree
  const paintedSvgText = useMemo(() => {
    if (!svgText) return svgText
    const byIdx = new Map<number, CutType>()
    for (const p of rawPaths) {
      const t = cutTypeOverrides[p.id]
      if (t && p.isClosed) byIdx.set(p.vcarveIdx, t as CutType)
    }
    return retypeSvg(svgText, byIdx)
  }, [svgText, rawPaths, cutTypeOverrides])
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  // Manual cut depths (in the current unit) for paths that are not v-carved, keyed by path id
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [manualDepths, setManualDepths] = useState<Record<string, string>>({})
  // Initial ring offset (in the current unit) for v-carved paths, keyed by path id
  const [initialOffsets, setInitialOffsets] = useState<Record<string, string>>({})

  // --- Settings ---
  // Bit library + stock thickness (lengths in inches), persisted globally
  const [tooling, setTooling] = useState<Tooling>(loadTooling)
  // Project-level V-bit default and per-layer overrides (persisted per file name)
  const [defaultVBitId, setDefaultVBitId] = useState<string | null>(null)
  const [vbitOverrides, setVbitOverrides] = useState<Record<string, string>>({})
  // Per-layer flat bit overrides; layers without one follow the smallest-bit-that-reaches rule
  const [flatBitOverrides, setFlatBitOverrides] = useState<Record<string, string>>({})
  // Pocket layers with a chamfered edge instead of straight walls
  const [chamfers, setChamfers] = useState<Record<string, string>>({})
  const defaultVBit = resolveDefaultVBit(tooling.bits, defaultVBitId)
  // The block's left/right/bottom gap: the largest flat bit in the catalog
  const sideGap = largestFlatDiameter(tooling.bits) ?? FALLBACK_SIDE_GAP_IN
  const [passes, setPasses] = useState(4)
  const [unit, setUnit] = useState<Unit>('in')
  const [dpi, setDpi] = useState(DEFAULT_DPI)

  // --- Computed results ---
  const [rawRings, setRings] = useState<GeneratedRing[]>([])
  const [passTable, setPassTable] = useState<PassInfo[]>([])
  const [maxR, setMaxR] = useState<number | null>(null)
  const [pxPerUnit, setPxPerUnit] = useState(DEFAULT_DPI / 25.4)
  const [isComputing, setIsComputing] = useState(false)
  const [view3d, setView3d] = useState<Opaque<Viewer3DData> | null>(null)
  const [view3dBusy, setView3dBusy] = useState(false)
  const [view3dRefining, setView3dRefining] = useState(false)
  const [view3dError, setView3dError] = useState<string | null>(null)
  const [skippedCount, setSkippedCount] = useState(0)
  const [hideWaste, setHideWaste] = useState(false)
  // Live update off = batch edits, then press Update. `view3dTick` bumps on each manual refresh.
  const [liveUpdate, setLiveUpdate] = useState(true)
  const [view3dTick, setView3dTick] = useState(0)
  const [view3dStale, setView3dStale] = useState(false)
  const handledTickRef = useRef(-1)
  const view3dRef = useRef<Opaque<Viewer3DData> | null>(null)
  view3dRef.current = view3d
  const hideWasteRef = useRef(hideWaste)
  hideWasteRef.current = hideWaste
  const [exportingStl, setExportingStl] = useState(false)
  // 3D shows the minimum block around the cuts (default) or the SVG's full area
  const [stockMode, setStockMode] = useState<'block' | 'full'>('block')
  const [blockInfo, setBlockInfo] = useState<StockBlock | null>(null)
  const [showBlock, setShowBlock] = useState(true)
  // Rulers on the 2D canvas (remembered per file) and the design's extent they measure
  const [showRuler, setShowRuler] = useState(false)
  const [artwork, setArtwork] = useState<ArtworkBounds | null>(null)
  // Size the block for the Shaper workstation (default) or from every cut
  const [blockBasis, setBlockBasis] = useState<BlockBasis>('workstation')
  const [highlight3d, setHighlight3d] = useState<Opaque<Viewer3DHighlight> | null>(null)
  const [previewMode, setPreviewMode] = useState<'design' | 'shaper' | '3d'>('design')

  // Cancellation token: each computation run increments this; a stale run
  // checks its snapshot against the current value and aborts if they differ.
  const computeGenRef = useRef(0)

  // Store the stamped SVG text for DPI recalculation when dpi/unit changes
  const stampedSvgTextRef = useRef<string | null>(null)

  // Store the parsed SVG document for transform lookups during ring computation
  const parsedDocRef = useRef<Document | null>(null)

  // Per-path geometry cache: keyed by vcarveIdx.
  // Stores the expensive flattenPath + findMaxInscribedRadius results so
  // re-selecting a previously computed path skips those steps entirely.
  // Cleared when a new file is loaded.
  const pathGeoCacheRef = useRef<Map<number, {
    contours: { x: number; y: number }[][]
    inscribedRadius: number
  }>>(new Map())

  /** Recompute pxPerUnit from the current stamped SVG text, dpi, and unit */
  const recalcPxPerUnit = useCallback((svgTxt: string, currentDpi: number, currentUnit: Unit) => {
    const pxMm = computePxPerMm(svgTxt, currentDpi)
    setPxPerUnit(currentUnit === 'mm' ? pxMm : pxMm * 25.4)
  }, [])

  // Latest tooling for callbacks that must not depend on it
  const toolingRef = useRef(tooling)
  toolingRef.current = tooling

  // Short-lived message shown in the header (e.g. after loading a converted file)
  const [note, setNote] = useState<string | null>(null)
  const noteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showNote = useCallback((message: string) => {
    setNote(message)
    if (noteTimerRef.current) clearTimeout(noteTimerRef.current)
    noteTimerRef.current = setTimeout(() => setNote(null), 9000)
  }, [])

  // --- Load file ---
  const handleFile = useCallback((text: string, name: string) => {
    setFileName(name)
    setRings([])
    setPassTable([])
    setMaxR(null)
    pathGeoCacheRef.current.clear()

    const { stampedSvgText, paths: extractedPaths, imported } = parseSvg(text)
    setSvgText(stampedSvgText)
    setPaths(extractedPaths)

    // Start from what was previously stored under this file name
    const knownIds = new Set(extractedPaths.map(p => p.id))
    const closedIds = new Set(extractedPaths.filter(p => p.isClosed).map(p => p.id))
    const stored = loadDepths(name)
    let unitV: Unit = stored.unit ?? 'in'
    let dpiV = stored.dpi ?? DEFAULT_DPI
    let passesV = stored.passes ?? 4
    let depths = pickKnown(stored.depths, knownIds)
    let offsets = pickKnown(stored.offsets, knownIds)
    let defaultV = stored.defaultVBitId
    let vOverrides = pickKnown(stored.vbitOverrides, knownIds)
    let fOverrides = pickKnown(stored.flatBitOverrides, knownIds)
    let typeOverrides = pickKnown(stored.cutTypes, closedIds)
    let chamferV = pickKnown(stored.chamfers, closedIds)
    // Auto-select closed exterior/interior/online paths; a stored selection takes precedence
    const typeOf = (p: SvgPathInfo) => ((typeOverrides[p.id] || p.cutType) as CutType)
    const canCarve = (id: string) => {
      const p = extractedPaths.find(x => x.id === id)
      return !!p && p.isClosed && VCARVABLE_CUT_TYPES.has(typeOf(p))
    }
    let selection: Set<string> = stored.selection
      ? new Set(stored.selection.filter(canCarve))
      : new Set(
          extractedPaths
            .filter(p => p.isClosed && AUTO_SELECTED_CUT_TYPES.has(typeOf(p)))
            .map(p => p.id)
        )

    // A converted file is the source of truth: its own settings override anything stored
    if (imported) {
      const cfg = imported.config
      if (cfg) {
        unitV = cfg.unit
        dpiV = cfg.dpi
        passesV = cfg.passes
      } else {
        if (imported.passes) passesV = imported.passes
        for (const raw of Object.values(imported.depthAttrs)) {
          const parsed = parseDepthAttr(raw, 'in')
          if (parsed) {
            unitV = parsed.unit
            break
          }
        }
      }

      // The file's own colors are the cut types now
      typeOverrides = {}
      chamferV = {}
      for (const [id, layer] of Object.entries(imported.config?.layers ?? {})) if (layer.chamfer && closedIds.has(id)) chamferV[id] = '1'
      depths = {}
      offsets = {}
      for (const id of knownIds) {
        const layer = cfg?.layers[id]
        if (layer?.depth) depths[id] = layer.depth
        else if (imported.depthAttrs[id]) {
          const parsed = parseDepthAttr(imported.depthAttrs[id], unitV)
          if (parsed) depths[id] = String(parsed.value)
        }
        if (layer?.offset) offsets[id] = layer.offset
      }

      if (cfg) {
        const resolved = resolveImportedBits(toolingRef.current, cfg)
        setTooling(resolved.tooling)
        saveTooling(resolved.tooling)
        defaultV = resolved.defaultVBitId
        vOverrides = pickKnown(resolved.vbitOverrides, knownIds)
        fOverrides = pickKnown(resolved.flatOverrides, knownIds)
      }
      selection = new Set(imported.sourceIds.filter(id => canCarve(id) && !cfg?.layers[id]?.coreBox && !cfg?.layers[id]?.chamfer))

      // Make the restored values stick for next time
      saveDepths(name, {
        depths, offsets, selection: [...selection], passes: passesV, unit: unitV, dpi: dpiV,
        defaultVBitId: defaultV, vbitOverrides: vOverrides, flatBitOverrides: fOverrides,
        cutTypes: Object.fromEntries(Object.keys(stored.cutTypes).map(k => [k, ''])),
        chamfers: { ...Object.fromEntries(Object.keys(stored.chamfers).map(k => [k, ''])), ...chamferV },
      })
      showNote(
        `Loaded a converted file: ${selection.size} v-carved ${selection.size === 1 ? 'layer' : 'layers'}, ` +
        `${Object.keys(depths).length} cut ${Object.keys(depths).length === 1 ? 'depth' : 'depths'}, ${passesV} passes` +
        (cfg ? '' : ' (older export: depth offsets and bits not recorded)')
      )
    } else {
      setNote(null)
    }

    setView3d(null)
    setManualDepths(depths)
    setInitialOffsets(offsets)
    setDefaultVBitId(defaultV)
    setVbitOverrides(vOverrides)
    setFlatBitOverrides(fOverrides)
    setCutTypeOverrides(typeOverrides)
    setChamfers(chamferV)
    setPasses(passesV)
    setUnit(unitV)
    setDpi(dpiV)
    setHideWaste(stored.hideWaste ?? false)
    setLiveUpdate(stored.liveUpdate ?? true)
    setStockMode(stored.stockMode ?? 'block')
    setBlockBasis(stored.blockBasis ?? 'workstation')
    setBlockInfo(null)
    setShowRuler(stored.ruler ?? false)
    setArtwork(null)
    setSelectedIds(selection)
    stampedSvgTextRef.current = stampedSvgText

    // Keep a parsed copy for transform lookups
    const parser = new DOMParser()
    parsedDocRef.current = parser.parseFromString(stampedSvgText, 'image/svg+xml')

    recalcPxPerUnit(stampedSvgText, dpiV, unitV)
  }, [recalcPxPerUnit, showNote])

  // Persist the selection per file name (skipped while no file is loaded)
  useEffect(() => {
    if (!svgText) return
    saveDepths(fileName, { selection: [...selectedIds] })
  }, [selectedIds, svgText, fileName])

  // Recalculate pxPerUnit whenever unit or DPI changes
  useEffect(() => {
    if (stampedSvgTextRef.current) {
      recalcPxPerUnit(stampedSvgTextRef.current, dpi, unit)
    }
  }, [unit, dpi, recalcPxPerUnit])

  const handleTooling = useCallback((t: Tooling) => {
    setTooling(t)
    saveTooling(t)
  }, [])

  const handlePasses = useCallback((n: number) => {
    setPasses(n)
    saveDepths(fileName, { passes: n })
  }, [fileName])

  const handleUnit = useCallback((u: Unit) => {
    setUnit(u)
    saveDepths(fileName, { unit: u })
  }, [fileName])

  const handleDpi = useCallback((v: number) => {
    setDpi(v)
    saveDepths(fileName, { dpi: v })
  }, [fileName])

  const handleHideWaste = useCallback((v: boolean) => {
    setHideWaste(v)
    saveDepths(fileName, { hideWaste: v })
  }, [fileName])

  const handleLiveUpdate = useCallback((v: boolean) => {
    setLiveUpdate(v)
    saveDepths(fileName, { liveUpdate: v })
  }, [fileName])

  const handleStockMode = useCallback((m: 'block' | 'full') => {
    setStockMode(m)
    saveDepths(fileName, { stockMode: m })
  }, [fileName])

  const handleToggleRuler = useCallback(() => {
    setShowRuler(prev => {
      saveDepths(fileName, { ruler: !prev })
      return !prev
    })
  }, [fileName])

  const handleBlockBasis = useCallback((b: BlockBasis) => {
    setBlockBasis(b)
    saveDepths(fileName, { blockBasis: b })
  }, [fileName])

  const handleFlatBitOverride = useCallback((id: string, bitId: string) => {
    setFlatBitOverrides(prev => ({ ...prev, [id]: bitId }))
    saveDepths(fileName, { flatBitOverrides: { [id]: bitId } })
  }, [fileName])

  const handleChamfer = useCallback((id: string, on: boolean) => {
    const value = on ? '1' : ''
    setChamfers(prev => ({ ...prev, [id]: value }))
    saveDepths(fileName, { chamfers: { [id]: value } })
  }, [fileName])

  const handleCutType = useCallback((id: string, type: string) => {
    const detected = rawPaths.find(p => p.id === id)?.cutType
    const value = type === detected ? '' : type
    setCutTypeOverrides(prev => ({ ...prev, [id]: value }))
    saveDepths(fileName, { cutTypes: { [id]: value } })
    // Exterior and interior layers aren't V-carved, and only pockets can have a rounded edge
    if (!VCARVABLE_CUT_TYPES.has(type as CutType)) {
      setSelectedIds(prev => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
    if (type !== 'pocket') {
      setChamfers(prev => {
        if (!prev[id]) return prev
        saveDepths(fileName, { chamfers: { [id]: '' } })
        return { ...prev, [id]: '' }
      })
      setFlatBitOverrides(prev => {
        if (!tooling.bits.some(b => b.kind === 'corebox' && b.id === prev[id])) return prev
        saveDepths(fileName, { flatBitOverrides: { [id]: '' } })
        return { ...prev, [id]: '' }
      })
    }
  }, [fileName, rawPaths, tooling.bits])

  const handleDefaultVBit = useCallback((id: string) => {
    setDefaultVBitId(id)
    saveDepths(fileName, { defaultVBitId: id })
  }, [fileName])

  const handleVBitOverride = useCallback((id: string, bitId: string) => {
    setVbitOverrides(prev => ({ ...prev, [id]: bitId }))
    saveDepths(fileName, { vbitOverrides: { [id]: bitId } })
  }, [fileName])

  // Rings stop at the stock thickness and the bit's max depth; what remains in the middle becomes a pocket
  const vcarveRings = useMemo(
    () =>
      limitRings(
        rawRings,
        id => Math.min(tooling.thickness, resolveLayerVBit(tooling.bits, defaultVBitId, vbitOverrides[id]).maxDepth),
        unit
      ),
    [rawRings, tooling.thickness, tooling.bits, defaultVBitId, vbitOverrides, unit]
  )

  // Depth range of each v-carved layer's generated rings, in inches
  const ringDepthRanges = useMemo(() => {
    const m = new Map<string, DepthRange>()
    for (const ring of vcarveRings) {
      const inches = unit === 'mm' ? ring.passInfo.depth / 25.4 : ring.passInfo.depth
      const cur = m.get(ring.sourceId)
      if (!cur) m.set(ring.sourceId, { min: inches, max: inches })
      else {
        if (inches < cur.min) cur.min = inches
        if (inches > cur.max) cur.max = inches
      }
    }
    return m
  }, [vcarveRings, unit])

  // What will happen to each layer: v-carved, skipped (needs depth / no bit), or cut with a resolved bit
  const cutStatuses = useMemo(() => {
    const m = new Map<string, ReturnType<typeof getCutStatus>>()
    for (const p of paths) {
      const depth = manualDepths[p.id]
      const vbit = resolveLayerVBit(tooling.bits, defaultVBitId, vbitOverrides[p.id])
      const overrideBit = tooling.bits.find((b): b is FlatBit => b.kind === 'flat' && b.id === flatBitOverrides[p.id]) ?? null
      const coreBit = getCoreBoxBits(tooling.bits).find(b => b.id === flatBitOverrides[p.id]) ?? null
      m.set(p.id, getCutStatus(p, selectedIds.has(p.id), depth, unit, tooling, vbit, {
        ringDepths: ringDepthRanges.get(p.id) ?? null,
        flatOverride: overrideBit,
        coreBox: coreBit,
        chamfer: !!chamfers[p.id] && !selectedIds.has(p.id),
      }))
    }
    return m
  }, [paths, selectedIds, manualDepths, unit, tooling, defaultVBitId, vbitOverrides, flatBitOverrides, chamfers, ringDepthRanges])

  // The block outlined on the 2D canvas, memoized so the canvas isn't redrawn on every keystroke
  const blockRect = useMemo(
    () => (showBlock && blockInfo ? blockRectPx(blockInfo, unit === 'in' ? pxPerUnit : pxPerUnit * 25.4) : null),
    [showBlock, blockInfo, unit, pxPerUnit]
  )

  // --- Toggle path selection ---
  const handleTogglePath = useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  // --- Recompute rings whenever selection or settings change ---
  // Outlines are flattened on the main thread (it needs the DOM) and cached; the Clipper work runs in a
  // worker, so changing passes, offsets or bits never blocks the interface.
  useEffect(() => {
    // Increment generation: any in-flight run from a previous generation is discarded
    const gen = ++computeGenRef.current
    let cancelJob: (() => void) | null = null

    const clear = () => {
      setRings([])
      setPassTable([])
      setMaxR(null)
      setIsComputing(false)
    }

    if (!svgText || selectedIds.size === 0 || !parsedDocRef.current) {
      clear()
      return
    }

    const doc = parsedDocRef.current
    const svgRoot = doc.documentElement
    const selectedPaths = paths.filter(p => selectedIds.has(p.id))
    if (selectedPaths.length === 0) {
      clear()
      return
    }

    setIsComputing(true)

    // Each path uses its own V-bit (override or project default)
    const vbitFor = (id: string) => resolveLayerVBit(tooling.bits, defaultVBitId, vbitOverrides[id])

    ;(async () => {
      // --- Phase 1: flatten paths (cache hit skips DOM work) ---
      const inputs: RingPathInput[] = []
      for (const pathInfo of selectedPaths) {
        if (gen !== computeGenRef.current) return

        let entry = pathGeoCacheRef.current.get(pathInfo.vcarveIdx)
        if (!entry) {
          const el = svgRoot.querySelector(`[data-vcarve-idx="${pathInfo.vcarveIdx}"]`)
          if (!el) continue
          const contours = flattenPath(pathInfo.dString, buildTransformFromAttributes(el, svgRoot))
          if (!(contours.length > 0 && contours.some(c => c.length >= 3))) continue
          entry = { contours, inscribedRadius: -1 }
          pathGeoCacheRef.current.set(pathInfo.vcarveIdx, entry)
          await yieldFrame()
        }

        const vbit = vbitFor(pathInfo.id)
        const offsetVal = parseFloat(initialOffsets[pathInfo.id] ?? '')
        inputs.push({
          id: pathInfo.id,
          contours: entry.contours,
          inscribedRadius: entry.inscribedRadius >= 0 ? entry.inscribedRadius : null,
          halfAngleRad: degToRad(vbit.angle),
          bitRadiusPx: (vbit.diameter / 2) * (unit === 'in' ? pxPerUnit : pxPerUnit * 25.4),
          depthOffset: Number.isFinite(offsetVal) && offsetVal > 0 ? offsetVal : 0,
        })
      }
      if (gen !== computeGenRef.current) return
      if (inputs.length === 0) {
        clear()
        return
      }

      // --- Phase 2: radii, pass tables and rings in the worker ---
      try {
        const job = computeRingsAsync({ paths: inputs, passes, pxPerUnit, unit })
        cancelJob = job.cancel
        const result = await job.promise
        if (gen !== computeGenRef.current) return

        // Remember inscribed radii so later edits skip the binary search
        for (const info of selectedPaths) {
          const r = result.radii[info.id]
          const entry = pathGeoCacheRef.current.get(info.vcarveIdx)
          if (entry && r !== undefined) entry.inscribedRadius = r
        }

        setMaxR(result.maxR)
        setPassTable(result.displayTable)
        setRings(result.rings)
        setIsComputing(false)
      } catch (err) {
        if (gen !== computeGenRef.current) return
        console.error('Ring generation failed', err)
        clear()
      }
    })()

    return () => {
      cancelJob?.()
    }
  }, [svgText, paths, selectedIds, passes, unit, pxPerUnit, tooling.bits, defaultVBitId, vbitOverrides, initialOffsets])

  /** Flattened geometry for any path (cached alongside the v-carve geometry). */
  const getPathContours = useCallback(async (p: SvgPathInfo): Promise<Point[][] | null> => {
    const cached = pathGeoCacheRef.current.get(p.vcarveIdx)
    if (cached) return cached.contours
    const doc = parsedDocRef.current
    if (!doc || !p.dString) return null
    const root = doc.documentElement
    const el = root.querySelector(`[data-vcarve-idx="${p.vcarveIdx}"]`)
    if (!el) return null
    const contours = flattenPath(p.dString, buildTransformFromAttributes(el, root))
    if (contours.length === 0) return null
    pathGeoCacheRef.current.set(p.vcarveIdx, { contours, inscribedRadius: -1 })
    await yieldFrame()
    return contours
  }, [])

  // --- Rounded and chamfered edges: a core box or V-bit pass along each pocket's inset outline, plus a flat pocket inside it ---
  const [coreRings, setCoreRings] = useState<GeneratedRing[]>([])
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const out: GeneratedRing[] = []
      const pxPerInch = unit === 'in' ? pxPerUnit : pxPerUnit * 25.4
      for (const p of paths) {
        const status = cutStatuses.get(p.id)
        if (status?.state !== 'corebox' && status?.state !== 'chamfer') continue
        const contours = await getPathContours(p)
        if (cancelled) return
        if (!contours || contours.length === 0) continue
        const run = status.state === 'chamfer' ? chamferRun(status.bit, status.depth) : coreBoxRun(status.bit.diameter / 2, status.depth)
        const insetPx = run * pxPerInch
        const depth = unit === 'mm' ? status.depth * 25.4 : status.depth
        const make = (passNumber: number, d: string): GeneratedRing => ({
          d,
          sourceId: p.id,
          passInfo: {
            passNumber,
            insetPx,
            depth,
            depthLabel: `${depth.toPrecision(4)} ${unit}`,
            cutDepthAttr: `${depth.toPrecision(4)}${unit}`,
          },
        })
        for (const d of offsetContoursToCurves(contours, insetPx)) {
          out.push({ ...make(1, d), coreBox: status.state === 'corebox', chamfer: status.state === 'chamfer' })
          out.push({ ...make(2, d), pocket: true })
        }
      }
      if (!cancelled) setCoreRings(out)
    })()
    return () => { cancelled = true }
  }, [paths, cutStatuses, unit, pxPerUnit, getPathContours])

  const rings = useMemo(() => (coreRings.length > 0 ? [...vcarveRings, ...coreRings] : vcarveRings), [vcarveRings, coreRings])

  // --- Design extent for the rulers: the bounding box of every cuttable layer's path ---
  useEffect(() => {
    if (!showRuler || !svgText) return
    let cancelled = false
    ;(async () => {
      let box: ArtworkBounds | null = null
      for (const p of paths) {
        if (!SELECTABLE_CUT_TYPES.has(p.cutType)) continue
        const contours = await getPathContours(p)
        if (cancelled) return
        for (const contour of contours ?? []) {
          for (const pt of contour) {
            if (!box) box = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y }
            else {
              if (pt.x < box.x0) box.x0 = pt.x
              if (pt.y < box.y0) box.y0 = pt.y
              if (pt.x > box.x1) box.x1 = pt.x
              if (pt.y > box.y1) box.y1 = pt.y
            }
          }
        }
      }
      if (!cancelled) setArtwork(box)
    })()
    return () => { cancelled = true }
  }, [showRuler, svgText, paths, getPathContours])

  // --- 3D hover probe: what is under the pointer? ---
  // Layer outlines in board inches, built when the 3D view is open. Hit-testing against them is cheap
  // (a point-in-polygon / nearest-segment check), unlike ray-casting a multi-million-triangle mesh.
  interface ProbeLayer {
    id: string
    closed: boolean
    contours: Float64Array[]
    bbox: [number, number, number, number]
  }
  const probeLayersRef = useRef<ProbeLayer[]>([])
  useEffect(() => {
    if (previewMode !== '3d') return
    let cancelled = false
    ;(async () => {
      const pxPerInch = unit === 'in' ? pxPerUnit : pxPerUnit * 25.4
      const layers: ProbeLayer[] = []
      for (const p of paths) {
        if (!SELECTABLE_CUT_TYPES.has(p.cutType)) continue
        const contours = await getPathContours(p)
        if (cancelled) return
        if (!contours) continue
        const arrays = contours.map(c => toInches(c, pxPerInch))
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
        for (const a of arrays) {
          for (let i = 0; i < a.length; i += 2) {
            if (a[i] < x0) x0 = a[i]
            if (a[i] > x1) x1 = a[i]
            if (a[i + 1] < y0) y0 = a[i + 1]
            if (a[i + 1] > y1) y1 = a[i + 1]
          }
        }
        layers.push({ id: p.id, closed: p.isClosed, contours: arrays, bbox: [x0, y0, x1, y1] })
      }
      if (!cancelled) probeLayersRef.current = layers
    })()
    return () => { cancelled = true }
  }, [previewMode, paths, unit, pxPerUnit, getPathContours])

  const cutStatusesRef = useRef(cutStatuses)
  cutStatusesRef.current = cutStatuses

  const handleProbe = useCallback((localX: number, localY: number): ProbeResult | null => {
    // The viewer reports positions on the displayed stock, which may be a cropped block
    const origin = view3dRef.current?.value.origin ?? { x: 0, y: 0 }
    const x = localX + origin.x
    const y = localY + origin.y
    const GROOVE_TOLERANCE = 0.08 // inches either side of an outline cut
    let best: { id: string; dist: number; size: number } | null = null

    for (const layer of probeLayersRef.current) {
      const info = paths.find(p => p.id === layer.id)
      const status = cutStatusesRef.current.get(layer.id)
      if (!info || !status || (status.state !== 'ok' && status.state !== 'vcarved' && status.state !== 'corebox' && status.state !== 'chamfer')) continue
      const [bx0, by0, bx1, by1] = layer.bbox
      const area = (bx1 - bx0) * (by1 - by0)

      // Regions: v-carved layers and pockets are cut across their whole interior; everything else
      // only along its outline
      const wholeInterior = status.state === 'vcarved' || (info.cutType === 'pocket' && layer.closed)
      if (wholeInterior) {
        if (x < bx0 || x > bx1 || y < by0 || y > by1) continue
        let inside = false
        for (const c of layer.contours) {
          for (let i = 0, j = c.length - 2; i < c.length; j = i, i += 2) {
            const xi = c[i], yi = c[i + 1], xj = c[j], yj = c[j + 1]
            if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
          }
        }
        if (inside && (!best || 0 < best.dist || area < best.size)) best = { id: layer.id, dist: 0, size: area }
        continue
      }

      if (x < bx0 - GROOVE_TOLERANCE || x > bx1 + GROOVE_TOLERANCE || y < by0 - GROOVE_TOLERANCE || y > by1 + GROOVE_TOLERANCE) continue
      let d2 = Infinity
      for (const c of layer.contours) {
        const n = c.length / 2
        const segs = layer.closed ? n : n - 1
        for (let i = 0; i < segs; i++) {
          const j = (i + 1) % n
          const ax = c[i * 2], ay = c[i * 2 + 1], dx = c[j * 2] - ax, dy = c[j * 2 + 1] - ay
          const len2 = dx * dx + dy * dy
          let t = len2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / len2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const ex = x - (ax + dx * t), ey = y - (ay + dy * t)
          const e2 = ex * ex + ey * ey
          if (e2 < d2) d2 = e2
        }
      }
      const dist = Math.sqrt(d2)
      if (dist <= GROOVE_TOLERANCE && (!best || dist < best.dist - 1e-9)) best = { id: layer.id, dist, size: area }
    }
    if (!best) return null

    const status = cutStatusesRef.current.get(best.id)!
    const info = paths.find(p => p.id === best!.id)!
    const lines: string[] = []
    if (status.state === 'vcarved') {
      lines.push(`V-carved · ${fmtBit(status.bit, unit)}`)
    } else if (status.state === 'chamfer') {
      lines.push(`pocket, chamfered edge · ${fmtBit(status.bit, unit)}`)
    } else if (status.state === 'corebox') {
      lines.push(`pocket, rounded edge · ${fmtBit(status.bit, unit)}`)
    } else if (status.state === 'ok') {
      lines.push(`${info.cutType}${info.isClosed ? '' : ' (open)'} · ${fmtBit(status.bit, unit)}`)
    }
    // Simulated depth at this exact spot
    const model = view3dRef.current?.value
    if (model) {
      const { nx, ny, ppi, cut } = model.result
      const ix = Math.min(nx - 1, Math.max(0, Math.floor(localX * ppi)))
      const iy = Math.min(ny - 1, Math.max(0, Math.floor(localY * ppi)))
      lines.push(`Depth here ${fmtDepthNumber(cut[iy * nx + ix], unit)} ${unit}`)
    }
    return { id: best.id, title: best.id, detail: lines.join(' · ') }
  }, [paths, unit])

  // --- 3D preview: outline the hovered / focused layer on the model ---
  const [modelHoverId, setModelHoverId] = useState<string | null>(null)
  const highlightTargetId = focusedId ?? hoveredId ?? modelHoverId
  useEffect(() => {
    const info = previewMode === '3d' && highlightTargetId ? paths.find(p => p.id === highlightTargetId) : undefined
    if (!info) {
      setHighlight3d(null)
      return
    }
    let cancelled = false
    getPathContours(info).then(contours => {
      if (cancelled) return
      const pxPerInch = unit === 'in' ? pxPerUnit : pxPerUnit * 25.4
      setHighlight3d(contours ? new Opaque({ contours: contours.map(c => toInches(c, pxPerInch)), closed: info.isClosed }) : null)
    })
    return () => { cancelled = true }
  }, [previewMode, highlightTargetId, paths, getPathContours, unit, pxPerUnit])

  // --- Minimum stock block: the extent of everything that will be cut, plus the border ---
  useEffect(() => {
    if (!svgText || isComputing) return
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const { w, h } = parseSvgDims(svgText)
        if (!w || !h) {
          setBlockInfo(null)
          return
        }
        const pxPerInch = unit === 'in' ? pxPerUnit : pxPerUnit * 25.4
        const { plan } = await buildCutPlan({
          paths,
          rings,
          statuses: cutStatuses,
          thickness: tooling.thickness,
          unit,
          pxPerInch,
          widthPx: w,
          heightPx: h,
          vbitFor: id => resolveLayerVBit(tooling.bits, defaultVBitId, vbitOverrides[id]),
          pocketRadius: (smallestFlatDiameter(tooling.bits) ?? FALLBACK_SIDE_GAP_IN) / 2,
          getContours: getPathContours,
        })
        if (cancelled) return
        setBlockInfo(computeBlock(plan.ops, tooling.thickness, tooling.margin, sideGap, blockBasis))
      } catch (err) {
        console.error('Stock block calculation failed', err)
      }
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [
    svgText, isComputing, paths, rings, cutStatuses, unit, pxPerUnit, tooling.thickness, tooling.margin,
    tooling.bits, defaultVBitId, vbitOverrides, getPathContours, blockBasis, sideGap,
  ])

  // --- 3D preview: rebuild the cut plan and simulation whenever its inputs change ---
  // Work is debounced so rapid edits (typing a depth) don't each trigger a rebuild, and
  // the simulation + mesh run in a worker; the previous model stays on screen meanwhile.
  useEffect(() => {
    if (previewMode !== '3d' || !svgText || isComputing) return

    // Live update off: keep the current model and just flag that it's out of date
    if (!liveUpdate && view3dRef.current && handledTickRef.current === view3dTick) {
      setView3dStale(true)
      return
    }
    handledTickRef.current = view3dTick
    setView3dStale(false)
    setView3dRefining(false)

    let cancelled = false
    let cancelJob: (() => void) | null = null
    setView3dBusy(true)

    let refineTimer: ReturnType<typeof setTimeout> | null = null

    /** Simulate + mesh in the worker; resolves null if this effect was cancelled meanwhile. */
    const runStock = async (
      plan: Parameters<typeof computeStockAsync>[0],
      origin: { x: number; y: number },
      quality: 'draft' | 'full'
    ) => {
      const hideUsed = hideWasteRef.current
      const job = computeStockAsync(plan, hideUsed, quality)
      cancelJob = job.cancel
      const computed = await job.promise
      if (cancelled) return null
      let mesh = computed.mesh
      // Hide-waste may have been toggled while the simulation ran
      if (hideWasteRef.current !== hideUsed) {
        const remesh = remeshAsync(computed.result, plan.width, plan.height, plan.thickness, hideWasteRef.current)
        cancelJob = remesh.cancel
        mesh = await remesh.promise
        if (cancelled) return null
      }
      setView3d(new Opaque({ result: computed.result, mesh, width: plan.width, height: plan.height, thickness: plan.thickness, origin }))
      return computed
    }

    // While edits keep coming only a light draft is built; the full-detail model follows once they settle.
    const timer = setTimeout(async () => {
      try {
        const { w, h } = parseSvgDims(svgText)
        if (!w || !h) throw new Error('This SVG has no width/height, so the stock size is unknown.')
        const pxPerInch = unit === 'in' ? pxPerUnit : pxPerUnit * 25.4
        const built = await buildCutPlan({
          paths,
          rings,
          statuses: cutStatuses,
          thickness: tooling.thickness,
          unit,
          pxPerInch,
          widthPx: w,
          heightPx: h,
          vbitFor: id => resolveLayerVBit(tooling.bits, defaultVBitId, vbitOverrides[id]),
          pocketRadius: (smallestFlatDiameter(tooling.bits) ?? FALLBACK_SIDE_GAP_IN) / 2,
          getContours: getPathContours,
        })
        if (cancelled) return
        const { skippedIds } = built
        // The stock is the minimum block around the cuts, unless the full SVG area is asked for
        let plan = built.plan
        let origin = { x: 0, y: 0 }
        const block = stockMode === 'block' ? computeBlock(plan.ops, tooling.thickness, tooling.margin, sideGap, blockBasis) : null
        if (block) {
          plan = cropPlanToBlock(plan, block)
          origin = { x: block.x, y: block.y }
        }
        if (!(await runStock(plan, origin, 'draft'))) return
        setSkippedCount(skippedIds.size)
        setView3dError(null)
        setView3dRefining(true)

        refineTimer = setTimeout(async () => {
          try {
            if (await runStock(plan, origin, 'full')) {
              setView3dRefining(false)
              setView3dBusy(false)
            }
          } catch (err) {
            if (cancelled) return
            setView3dError(err instanceof Error ? err.message : String(err))
            setView3dRefining(false)
            setView3dBusy(false)
          }
        }, 1000)
      } catch (err) {
        if (cancelled) return
        setView3dError(err instanceof Error ? err.message : String(err))
        setView3dBusy(false)
      }
    }, 500)

    return () => {
      cancelled = true
      clearTimeout(timer)
      if (refineTimer) clearTimeout(refineTimer)
      cancelJob?.()
    }
  }, [
    previewMode, svgText, isComputing, paths, rings, cutStatuses, unit, pxPerUnit,
    tooling.thickness, tooling.margin, tooling.bits, defaultVBitId, vbitOverrides, getPathContours,
    liveUpdate, view3dTick, stockMode, blockBasis, sideGap,
  ])

  // Toggling hide-waste only needs a new mesh from the existing simulation
  const lastHideWasteRef = useRef(hideWaste)
  useEffect(() => {
    if (lastHideWasteRef.current === hideWaste) return
    lastHideWasteRef.current = hideWaste
    const current = view3dRef.current?.value
    if (!current) return
    const job = remeshAsync(current.result, current.width, current.height, current.thickness, hideWaste)
    let cancelled = false
    job.promise.then(mesh => {
      if (!cancelled) setView3d(prev => (prev ? new Opaque({ ...prev.value, mesh }) : prev))
    })
    return () => { cancelled = true; job.cancel() }
  }, [hideWaste])

  // --- Settings backup ---
  const handleExportBackup = () => {
    const stamp = new Date().toISOString().slice(0, 10)
    void saveBlob(
      new Blob([JSON.stringify(createBackup(), null, 2)], { type: 'application/json' }),
      `fake-v-carver-settings-${stamp}.json`,
      'json'
    )
  }

  const handleImportBackup = (text: string) => {
    const backup = parseBackup(text)
    if (!backup) {
      showNote("That file isn't a Fake V-Carver settings backup.")
      return
    }
    const { files } = applyBackup(backup)
    setTooling(loadTooling())
    // Re-read the loaded file's stored work, now that it may have changed
    if (stampedSvgTextRef.current) handleFile(stampedSvgTextRef.current, fileName)
    showNote(`Imported settings: bit library and ${files} saved ${files === 1 ? 'file' : 'files'}.`)
  }

  // --- Export ---
  /** STL export uses a lighter mesh than the display (about a million triangles) to keep files manageable. */
  const handleExportStl = async () => {
    const current = view3dRef.current?.value
    if (!current) return
    // Ask where to save first: building the mesh takes long enough that the browser would no longer
    // allow a Save dialog afterwards
    const target = await chooseSaveTarget(`${baseName(fileName)}-3d.stl`, 'stl')
    if (!target) return
    setExportingStl(true)
    try {
      const mesh = await remeshAsync(current.result, current.width, current.height, current.thickness, hideWaste, 400_000).promise
      await target.write(new Blob([meshToBinaryStl(mesh)], { type: 'model/stl' }))
    } catch (err) {
      console.error('STL export failed', err)
    } finally {
      setExportingStl(false)
    }
  }

  // Encoded cut depths (shaper:cutDepth) for layers that are not v-carved, e.g. "0.25in"
  const depthAttrs = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of paths) {
      if (p.isClosed && selectedIds.has(p.id)) continue
      if (['corebox', 'chamfer'].includes(cutStatuses.get(p.id)?.state ?? '')) continue
      const n = parseFloat(manualDepths[p.id] ?? '')
      if (Number.isFinite(n) && n > 0) m.set(p.id, `${n}${unit}`)
    }
    return m
  }, [paths, selectedIds, manualDepths, unit, cutStatuses])

  const handleDownload = () => {
    if (!svgText) return
    // Rounded-edge pockets are guides too: their cuts come from the generated passes
    const selectedPathInfos = paths.filter(p => selectedIds.has(p.id) || ['corebox', 'chamfer'].includes(cutStatuses.get(p.id)?.state ?? ''))
    const layers: Record<string, ExportLayerConfig> = {}
    for (const p of paths) {
      const layer: ExportLayerConfig = {}
      if (selectedIds.has(p.id) && p.isClosed) {
        layer.selected = true
        if ((initialOffsets[p.id] ?? '') !== '') layer.offset = initialOffsets[p.id]
      } else if ((manualDepths[p.id] ?? '') !== '') {
        layer.depth = manualDepths[p.id]
      }
      const vOverride = tooling.bits.find(b => b.kind === 'v' && b.id === vbitOverrides[p.id])
      if (vOverride) layer.vbit = bitSpec(vOverride)
      const fOverride = tooling.bits.find(b => (b.kind === 'flat' || b.kind === 'corebox') && b.id === flatBitOverrides[p.id])
      if (fOverride) layer.flat = bitSpec(fOverride)
      if (fOverride?.kind === 'corebox' && cutStatuses.get(p.id)?.state === 'corebox') layer.coreBox = true
      if (cutStatuses.get(p.id)?.state === 'chamfer') layer.chamfer = true
      if (Object.keys(layer).length > 0) layers[p.id] = layer
    }
    const config: ExportConfig = {
      version: 1,
      unit,
      dpi,
      passes,
      thickness: tooling.thickness,
      defaultVBit: bitSpec(defaultVBit),
      layers,
    }
    const outputSvg = buildOutputSvg(paintedSvgText ?? svgText, rings, selectedPathInfos, paths, depthAttrs, config)
    void downloadSvg(outputSvg, fileName)
  }

  // There is something to export if any layer is v-carved or has a depth encoded. Wait for fresh rings first.
  const canDownload = (rings.length > 0 || depthAttrs.size > 0) && !isComputing

  // ---- Render ----
  if (!svgText) {
    return (
      <div className="flex flex-col min-h-screen">
        <header className="px-6 py-4 border-b border-neutral-800 flex items-center gap-3">
          <span className="text-lg font-semibold text-neutral-100">Fake V-Carver</span>
          <span className="text-xs text-neutral-500">SVG depth encoder for Shaper Origin</span>
        </header>
        <DropZone onFile={handleFile} />
      </div>
    )
  }

  return (
    <div className="flex flex-col h-dvh overflow-hidden">
      <header className="flex-shrink-0 px-3 sm:px-6 py-2 sm:py-3 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto sm:gap-3">
          <PanelToggle side="left" open={panels.leftOpen} onClick={() => panels.toggle('left')} />
          <span className="text-base font-semibold text-neutral-100">Fake V-Carver</span>
          <span className="hidden sm:inline truncate text-xs text-neutral-500">{fileName}</span>
          {note && <span className="hidden lg:inline text-xs text-emerald-400">{note}</span>}
          {/* On small screens the settings button sits on the first row, opposite the layers button */}
          <span className="ml-auto sm:hidden">
            <PanelToggle side="right" open={panels.rightOpen} onClick={() => panels.toggle('right')} />
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <div
            className="flex rounded-lg overflow-hidden border border-neutral-600 text-xs font-medium"
            role="tablist"
            aria-label="Preview mode"
          >
            {([
              ['design', 'Design', 'Design preview'],
              ['shaper', 'Shaper', 'Shaper Origin color encoding preview'],
              ['3d', '3D', 'Simulated cut result on the stock'],
            ] as const).map(([mode, label, tip]) => (
              <button
                key={mode}
                role="tab"
                aria-selected={previewMode === mode}
                onClick={() => setPreviewMode(mode)}
                title={tip}
                className={[
                  'flex items-center gap-1.5 px-3 py-1.5 transition-colors',
                  previewMode === mode
                    ? 'bg-neutral-100 text-neutral-900'
                    : 'bg-neutral-800 text-neutral-400 hover:text-neutral-200',
                ].join(' ')}
              >
                {mode === 'shaper' && (
                  <span className="inline-block w-2 h-2 rounded-full" style={{ backgroundColor: SHAPER_GUIDE_FILL }} />
                )}
                {label}
              </button>
            ))}
          </div>
          <button
            onClick={() => {
              setSvgText(null)
              setPaths([])
              setSelectedIds(new Set())
              setRings([])
              setPassTable([])
              setMaxR(null)
              parsedDocRef.current = null
              stampedSvgTextRef.current = null
              pathGeoCacheRef.current.clear()
            }}
            className="text-xs text-neutral-400 hover:text-neutral-200 transition-colors"
          >
            <span className="sm:hidden">New file</span>
            <span className="hidden sm:inline">Load new file</span>
          </button>
          <button
            onClick={handleDownload}
            disabled={!canDownload}
            title={canDownload ? undefined : 'Nothing to export yet: enter a cut depth or v-carve a layer'}
            className={[
              'px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg text-sm font-medium transition-colors',
              canDownload
                ? 'bg-blue-600 hover:bg-blue-500 text-white'
                : 'bg-neutral-700 text-neutral-500 cursor-not-allowed',
            ].join(' ')}
          >
            Download<span className="hidden sm:inline"> SVG</span>
          </button>
          <span className="hidden sm:inline-flex">
            <PanelToggle side="right" open={panels.rightOpen} onClick={() => panels.toggle('right')} />
          </span>
        </div>
      </header>

      {/* On small screens the header note has no room, so it gets its own line */}
      {note && <p className="lg:hidden flex-shrink-0 px-3 sm:px-6 py-1 text-xs text-emerald-400 border-b border-neutral-800">{note}</p>}

      {/* Panels sit beside the canvas on wide screens and float over it on narrow ones */}
      <div className="relative flex flex-1 overflow-hidden">
        {!panels.isWide && (panels.leftOpen || panels.rightOpen) && (
          <div
            className="absolute inset-0 z-20 bg-black/50"
            onClick={() => { panels.setOpen('left', false); panels.setOpen('right', false) }}
            aria-hidden="true"
          />
        )}
        <div
          className={[
            panels.leftOpen ? 'block' : 'hidden',
            'absolute inset-y-0 left-0 z-30 w-72 max-w-[85vw] bg-[#0f0f0f] shadow-2xl',
            'lg:static lg:z-auto lg:max-w-none lg:shadow-none lg:flex-shrink-0',
            'border-r border-neutral-800 overflow-y-auto p-5',
          ].join(' ')}
        >
          <LayersPanel
            paths={paths}
            selectedIds={selectedIds}
            onSetSelection={setSelectedIds}
            onCutType={handleCutType}
            chamfers={chamfers}
            onChamfer={handleChamfer}
            onHoverPath={setHoveredId}
            onFocusPath={setFocusedId}
            unit={unit}
            cutStatuses={cutStatuses}
            vbits={getVBits(tooling.bits)}
            defaultVBit={defaultVBit}
            vbitOverrides={vbitOverrides}
            onVBitOverride={handleVBitOverride}
            flatBits={tooling.bits.filter((b): b is FlatBit => b.kind === 'flat')}
            flatBitOverrides={flatBitOverrides}
            onFlatBitOverride={handleFlatBitOverride}
            coreBoxBits={getCoreBoxBits(tooling.bits)}
            manualDepths={manualDepths}
            initialOffsets={initialOffsets}
            onInitialOffset={(id, value) => {
              setInitialOffsets(prev => ({ ...prev, [id]: value }))
              saveDepths(fileName, { offsets: { [id]: value } })
            }}
            onManualDepth={(id, value) => {
              setManualDepths(prev => ({ ...prev, [id]: value }))
              saveDepths(fileName, { depths: { [id]: value } })
            }}
          />
        </div>

        <div className="flex-1 min-w-0 p-2 sm:p-4 overflow-auto">
          {previewMode === '3d' ? (
            <Suspense fallback={<p className="p-4 text-sm text-neutral-500">Loading 3D view…</p>}>
              <Viewer3D
                data={view3d}
                highlight={highlight3d}
                hideWaste={hideWaste}
                onHideWaste={handleHideWaste}
                liveUpdate={liveUpdate}
                onLiveUpdate={handleLiveUpdate}
                stale={view3dStale}
                onRefresh={() => setView3dTick(t => t + 1)}
                busy={view3dBusy || isComputing}
                busyLabel={view3dRefining ? 'Refining detail…' : 'Updating…'}
                error={view3dError}
                skippedCount={skippedCount}
                unit={unit}
                stockMode={stockMode}
                onStockMode={handleStockMode}
                blockAvailable={blockInfo !== null}
                onProbe={handleProbe}
                onProbeHover={setModelHoverId}
                fileBase={baseName(fileName)}
                onExportStl={handleExportStl}
                exportingStl={exportingStl}
              />
            </Suspense>
          ) : (
            <SvgCanvas
              svgText={paintedSvgText ?? svgText}
              paths={paths}
              selectedIds={selectedIds}
              rings={rings}
              isComputing={isComputing}
              previewMode={previewMode}
              hoveredId={focusedId ?? hoveredId}
              onTogglePath={handleTogglePath}
              block={blockRect}
              showRuler={showRuler}
              onToggleRuler={handleToggleRuler}
              artwork={artwork}
              pxPerUnit={pxPerUnit}
              unit={unit}
            />
          )}
        </div>

        <div
          className={[
            panels.rightOpen ? 'flex' : 'hidden',
            'absolute inset-y-0 right-0 z-30 w-72 max-w-[85vw] bg-[#0f0f0f] shadow-2xl flex-col gap-8',
            'lg:static lg:z-auto lg:max-w-none lg:shadow-none lg:flex-shrink-0',
            'border-l border-neutral-800 overflow-y-auto p-5',
          ].join(' ')}
        >
          <SettingsPanel
            tooling={tooling}
            onTooling={handleTooling}
            defaultVBitId={defaultVBit.id}
            onDefaultVBit={handleDefaultVBit}
            passes={passes}
            onPasses={handlePasses}
            unit={unit}
            onUnit={handleUnit}
            dpi={dpi}
            onDpi={handleDpi}
            onExportBackup={handleExportBackup}
            onImportBackup={handleImportBackup}
            block={blockInfo}
            blockBasis={blockBasis}
            onBlockBasis={handleBlockBasis}
            showBlock={showBlock}
            onShowBlock={setShowBlock}
          />
          <div className="border-t border-neutral-800" />
          {isComputing ? (
            <p className="text-xs text-neutral-500">Computing…</p>
          ) : (
            <InfoPanel
              passes={passTable}
              maxInscribedRadiusPx={maxR}
              pxPerUnit={pxPerUnit}
              unit={unit}
              selectedCount={selectedIds.size}
            />
          )}
        </div>
      </div>
    </div>
  )
}
