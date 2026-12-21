import { useCallback, useEffect, useRef, useState } from 'react'
import type { Viewer3DData, Viewer3DHighlight, ProbeResult } from '../components/Viewer3D'
import { fmtBit, fmtDepthNumber, FALLBACK_SIDE_GAP_IN, smallestFlatDiameter } from '../lib/bits'
import type { CutStatus, Tooling, VBit } from '../lib/bits'
import { buildCutPlan, toInches } from '../lib/cutPlan'
import { computeStockAsync, remeshAsync } from '../lib/heightfieldClient'
import { Opaque } from '../lib/opaque'
import { computeBlock, cropPlanToBlock } from '../lib/stockBlock'
import type { BlockBasis, StockBlock } from '../lib/stockBlock'
import type { GeneratedRing } from '../lib/svgExporter'
import { parseSvgDims, SELECTABLE_CUT_TYPES } from '../lib/svgParser'
import type { Point, SvgPathInfo } from '../lib/svgParser'
import type { Unit } from '../lib/vcarve'

type PreviewMode = 'design' | 'shaper' | '3d'

interface Preview3dInput {
  previewMode: PreviewMode
  svgText: string | null
  paths: SvgPathInfo[]
  rings: GeneratedRing[]
  cutStatuses: Map<string, CutStatus>
  /** True while V-carve passes are being computed; the preview waits for them */
  isComputing: boolean
  tooling: Tooling
  vbitFor: (id: string) => VBit
  unit: Unit
  pxPerUnit: number
  getPathContours: (p: SvgPathInfo) => Promise<Point[][] | null>
  liveUpdate: boolean
  stockMode: 'block' | 'full'
  blockBasis: BlockBasis
  hideWaste: boolean
  /** The block's left/right/bottom gap: the largest flat bit in the catalog */
  sideGap: number
  /** The layer to outline on the model: focused, hovered in the list, or hovered on the model */
  focusedId: string | null
  hoveredId: string | null
}

/** A layer's outline in board inches, for hit-testing the 3D hover probe. */
interface ProbeLayer {
  id: string
  closed: boolean
  contours: Float64Array[]
  bbox: [number, number, number, number]
}

/**
 * Everything the 3D view and the minimum stock block need: the cut plan, the simulation and mesh (built in
 * a worker, draft first and then full detail), the hover probe and the highlighted layer outline.
 */
export function usePreview3d(input: Preview3dInput) {
  const {
    previewMode, svgText, paths, rings, cutStatuses, isComputing, tooling, vbitFor, unit, pxPerUnit,
    getPathContours, liveUpdate, stockMode, blockBasis, hideWaste, sideGap, focusedId, hoveredId,
  } = input

  const [view3d, setView3d] = useState<Opaque<Viewer3DData> | null>(null)
  const [busy, setBusy] = useState(false)
  const [refining, setRefining] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [skippedCount, setSkippedCount] = useState(0)
  const [blockInfo, setBlockInfo] = useState<StockBlock | null>(null)
  const [highlight3d, setHighlight3d] = useState<Opaque<Viewer3DHighlight> | null>(null)
  const [modelHoverId, setModelHoverId] = useState<string | null>(null)
  // Live update off = batch edits, then press Update; the tick bumps on each manual refresh
  const [tick, setTick] = useState(0)
  const handledTick = useRef(-1)

  const view3dRef = useRef<Opaque<Viewer3DData> | null>(null)
  view3dRef.current = view3d
  const hideWasteRef = useRef(hideWaste)
  hideWasteRef.current = hideWaste
  const cutStatusesRef = useRef(cutStatuses)
  cutStatusesRef.current = cutStatuses

  /** Forget the current model and block (a new file was loaded). */
  const reset = useCallback(() => {
    setView3d(null)
    setBlockInfo(null)
  }, [])

  const pocketRadius = (smallestFlatDiameter(tooling.bits) ?? FALLBACK_SIDE_GAP_IN) / 2

  // --- Hover probe: what is under the pointer? ---
  // Layer outlines in board inches, built when the 3D view is open. Hit-testing against them is cheap
  // (a point-in-polygon / nearest-segment check), unlike ray-casting a multi-million-triangle mesh.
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
      if (!info || !status || (status.state !== 'ok' && status.state !== 'vcarved' && status.state !== 'corebox')) continue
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

  // --- Outline the hovered / focused layer on the model ---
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
          paths, rings, statuses: cutStatuses, thickness: tooling.thickness, unit, pxPerInch,
          widthPx: w, heightPx: h, vbitFor, pocketRadius, getContours: getPathContours,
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
    vbitFor, pocketRadius, getPathContours, blockBasis, sideGap,
  ])

  // --- Rebuild the cut plan and simulation whenever its inputs change ---
  // Work is debounced so rapid edits (typing a depth) don't each trigger a rebuild, and
  // the simulation + mesh run in a worker; the previous model stays on screen meanwhile.
  useEffect(() => {
    if (previewMode !== '3d' || !svgText || isComputing) return

    // Live update off: keep the current model and just flag that it's out of date
    if (!liveUpdate && view3dRef.current && handledTick.current === tick) {
      setStale(true)
      return
    }
    handledTick.current = tick
    setStale(false)
    setRefining(false)

    let cancelled = false
    let cancelJob: (() => void) | null = null
    setBusy(true)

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
          paths, rings, statuses: cutStatuses, thickness: tooling.thickness, unit, pxPerInch,
          widthPx: w, heightPx: h, vbitFor, pocketRadius, getContours: getPathContours,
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
        setError(null)
        setRefining(true)

        refineTimer = setTimeout(async () => {
          try {
            if (await runStock(plan, origin, 'full')) {
              setRefining(false)
              setBusy(false)
            }
          } catch (err) {
            if (cancelled) return
            setError(err instanceof Error ? err.message : String(err))
            setRefining(false)
            setBusy(false)
          }
        }, 1000)
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        setBusy(false)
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
    tooling.thickness, tooling.margin, vbitFor, pocketRadius, getPathContours,
    liveUpdate, tick, stockMode, blockBasis, sideGap,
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

  return {
    view3d, view3dRef, busy, refining, error, stale, skippedCount, blockInfo, highlight3d,
    handleProbe, setModelHoverId, refresh: () => setTick(t => t + 1), reset,
  }
}
