import { useEffect, useMemo, useRef, useState } from 'react'
import type { Geometry } from './useGeometry'
import { coreBoxRun, resolveLayerVBit } from '../lib/bits'
import type { CutStatus, DepthRange, Tooling } from '../lib/bits'
import { retypeSvg } from '../lib/cutTypes'
import { computeStatuses, layerCoreBit, layerWarnings, resolveStyles } from '../lib/layerModel'
import { effectivePaths, layerType, paintOverrides } from '../lib/layerSettings'
import type { LayerMap } from '../lib/layerSettings'
import { limitRings } from '../lib/limitRings'
import { offsetContoursToCurves } from '../lib/offsetEngine'
import type { RingPathInput } from '../lib/rings'
import { computeRingsAsync } from '../lib/ringsClient'
import type { GeneratedRing } from '../lib/svgExporter'
import { buildTransformFromAttributes, flattenPath } from '../lib/svgParser'
import type { SvgPathInfo } from '../lib/svgParser'
import { degToRad } from '../lib/vcarve'
import type { PassInfo, Unit } from '../lib/vcarve'
import { yieldFrame } from '../lib/yieldFrame'

interface CutModelInput {
  /** The stamped SVG, or null when no file is loaded */
  svgText: string | null
  /** Paths as parsed, with the SVG's own cut types */
  rawPaths: SvgPathInfo[]
  layers: LayerMap
  tooling: Tooling
  defaultVBitId: string | null
  passes: number
  unit: Unit
  pxPerUnit: number
  geometry: Geometry
}

/**
 * Everything derived from the layers' settings: each layer's style and status, the V-carve and rounded-edge
 * passes that get generated for them, and why a layer might not be cut.
 *
 * V-carve passes are computed in a worker (outlines are flattened here first, since that needs the DOM);
 * rounded-edge passes are a single inset each and are done inline.
 */
export function useCutModel(input: CutModelInput) {
  const { svgText, rawPaths, layers, tooling, defaultVBitId, passes, unit, pxPerUnit, geometry } = input

  // Values handed to the canvas and the effects below keep their identity unless something they depend on
  // really changed, so typing a depth doesn't redraw the canvas or recompute the rings.

  // --- Layers with their cut types applied, and the SVG painted to match ---
  const typesKey = rawPaths.map(p => layerType(p, layers[p.id])).join(',')
  const paths = useMemo(() => effectivePaths(rawPaths, layers), [rawPaths, typesKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const paintedSvgText = useMemo(
    () => (svgText ? retypeSvg(svgText, paintOverrides(rawPaths, layers)) : svgText),
    [svgText, rawPaths, typesKey] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const styles = useMemo(() => resolveStyles(paths, layers, tooling), [paths, layers, tooling])
  const selKey = paths.filter(p => p.isClosed && styles.get(p.id) === 'vcarve').map(p => p.id).join('\n')
  const selectedIds = useMemo(() => new Set(selKey ? selKey.split('\n') : []), [selKey])
  const vbitKey = JSON.stringify(Object.entries(layers).filter(([, s]) => s.vbit).map(([id, s]) => [id, s.vbit]))
  const vbitOverrides = useMemo(() => Object.fromEntries(JSON.parse(vbitKey) as [string, string][]), [vbitKey])
  const pathsRef = useRef(paths)
  pathsRef.current = paths
  const layersRef = useRef(layers)
  layersRef.current = layers

  // --- V-carve passes ---
  const [rawRings, setRawRings] = useState<GeneratedRing[]>([])
  const [passTable, setPassTable] = useState<PassInfo[]>([])
  const [maxR, setMaxR] = useState<number | null>(null)
  const [isComputing, setIsComputing] = useState(false)
  /** The settings the current rawRings were computed for, to know when they are up to date */
  const [ringsFor, setRingsFor] = useState('')
  const computeGen = useRef(0)

  // Only the settings that shape the rings trigger a recompute, not every depth typed on another layer
  const ringKey = useMemo(
    () =>
      JSON.stringify([
        [...selectedIds].sort().map(id => [id, layers[id]?.offset ?? '', layers[id]?.floorDepth ?? '', layers[id]?.vbit ?? '']),
        passes, unit, pxPerUnit, defaultVBitId, tooling.bits,
      ]),
    [selectedIds, layers, passes, unit, pxPerUnit, defaultVBitId, tooling.bits]
  )

  useEffect(() => {
    // A newer run supersedes any in flight
    const gen = ++computeGen.current
    let cancelJob: (() => void) | null = null

    const finish = (rings: GeneratedRing[], table: PassInfo[], radius: number | null) => {
      setRawRings(rings)
      setPassTable(table)
      setMaxR(radius)
      setRingsFor(ringKey)
      setIsComputing(false)
    }

    const doc = geometry.docRef.current
    const selected = pathsRef.current.filter(p => selectedIds.has(p.id))
    if (!svgText || selected.length === 0 || !doc) {
      finish([], [], null)
      return
    }

    setIsComputing(true)
    const svgRoot = doc.documentElement
    const pxPerInch = unit === 'in' ? pxPerUnit : pxPerUnit * 25.4

    ;(async () => {
      // Phase 1: flatten outlines on this thread (a cache hit skips the DOM work)
      const inputs: RingPathInput[] = []
      for (const pathInfo of selected) {
        if (gen !== computeGen.current) return
        let entry = geometry.cacheRef.current.get(pathInfo.vcarveIdx)
        if (!entry) {
          const el = svgRoot.querySelector(`[data-vcarve-idx="${pathInfo.vcarveIdx}"]`)
          if (!el) continue
          const contours = flattenPath(pathInfo.dString, buildTransformFromAttributes(el, svgRoot))
          if (!(contours.length > 0 && contours.some(c => c.length >= 3))) continue
          entry = { contours, inscribedRadius: -1 }
          geometry.cacheRef.current.set(pathInfo.vcarveIdx, entry)
          await yieldFrame()
        }

        const s = layersRef.current[pathInfo.id]
        const vbit = resolveLayerVBit(tooling.bits, defaultVBitId, s?.vbit)
        const offset = parseFloat(s?.offset ?? '')
        const floor = parseFloat(s?.floorDepth ?? '')
        inputs.push({
          id: pathInfo.id,
          contours: entry.contours,
          inscribedRadius: entry.inscribedRadius >= 0 ? entry.inscribedRadius : null,
          halfAngleRad: degToRad(vbit.angle),
          bitRadiusPx: (vbit.diameter / 2) * pxPerInch,
          depthOffset: Number.isFinite(offset) && offset > 0 ? offset : 0,
          floorDepth: Number.isFinite(floor) && floor > 0 ? floor : null,
        })
      }
      if (gen !== computeGen.current) return
      if (inputs.length === 0) return finish([], [], null)

      // Phase 2: radii, pass tables and rings in the worker
      try {
        const job = computeRingsAsync({ paths: inputs, passes, pxPerUnit, unit })
        cancelJob = job.cancel
        const result = await job.promise
        if (gen !== computeGen.current) return
        // Remember inscribed radii so later edits skip the binary search
        for (const info of selected) {
          const r = result.radii[info.id]
          const entry = geometry.cacheRef.current.get(info.vcarveIdx)
          if (entry && r !== undefined) entry.inscribedRadius = r
        }
        finish(result.rings, result.displayTable, result.maxR)
      } catch (err) {
        if (gen !== computeGen.current) return
        console.error('Ring generation failed', err)
        finish([], [], null)
      }
    })()

    return () => cancelJob?.()
    // Everything else the run reads (selection, offsets, bits, passes, scale) is part of ringKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ringKey, svgText])

  // Rings stop at the stock thickness and the bit's max depth; what remains in the middle becomes a pocket
  const vcarveRings = useMemo(
    () => limitRings(rawRings, id => Math.min(tooling.thickness, resolveLayerVBit(tooling.bits, defaultVBitId, vbitOverrides[id]).maxDepth), unit),
    [rawRings, tooling.thickness, tooling.bits, defaultVBitId, vbitOverrides, unit]
  )
  const ringedBeforeLimit = useMemo(() => new Set(rawRings.filter(r => !r.pocket).map(r => r.sourceId)), [rawRings])

  // --- What happens to each layer ---
  const ringDepths = useMemo(() => {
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

  const cutStatuses = useMemo(
    () => computeStatuses({ paths, layers, styles, tooling, defaultVBitId, unit, ringDepths }),
    [paths, layers, styles, tooling, defaultVBitId, unit, ringDepths]
  )

  // --- Rounded edges: a core box pass along each pocket's inset outline, plus a flat pocket inside it ---
  const [coreRings, setCoreRings] = useState<GeneratedRing[]>([])
  const [coreFor, setCoreFor] = useState('')
  const coreKey = useMemo(
    () =>
      JSON.stringify([
        paths.filter(p => cutStatuses.get(p.id)?.state === 'corebox').map(p => {
          const st = cutStatuses.get(p.id) as Extract<CutStatus, { state: 'corebox' }>
          return [p.id, st.bit.diameter, st.depth]
        }),
        unit, pxPerUnit,
      ]),
    [paths, cutStatuses, unit, pxPerUnit]
  )
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const out: GeneratedRing[] = []
      const pxPerInch = unit === 'in' ? pxPerUnit : pxPerUnit * 25.4
      for (const p of paths) {
        const status = cutStatuses.get(p.id)
        if (status?.state !== 'corebox') continue
        const contours = await geometry.getPathContours(p)
        if (cancelled) return
        if (!contours || contours.length === 0) continue
        const insetPx = coreBoxRun(status.bit.diameter / 2, status.depth) * pxPerInch
        const depth = unit === 'mm' ? status.depth * 25.4 : status.depth
        const make = (passNumber: number, d: string): GeneratedRing => ({
          d,
          sourceId: p.id,
          passInfo: { passNumber, insetPx, depth, depthLabel: `${depth.toPrecision(4)} ${unit}`, cutDepthAttr: `${depth.toPrecision(4)}${unit}` },
        })
        for (const d of offsetContoursToCurves(contours, insetPx)) {
          out.push({ ...make(1, d), coreBox: true })
          out.push({ ...make(2, d), pocket: true })
        }
      }
      if (cancelled) return
      setCoreRings(prev => (prev.length === 0 && out.length === 0 ? prev : out))
      setCoreFor(coreKey)
    })()
    return () => { cancelled = true }
    // coreKey summarizes cutStatuses for the rounded layers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coreKey, svgText, paths, geometry.getPathContours])

  const rings = useMemo(() => (coreRings.length > 0 ? [...vcarveRings, ...coreRings] : vcarveRings), [vcarveRings, coreRings])

  const warnings = useMemo(
    () =>
      layerWarnings({
        paths, layers, statuses: cutStatuses, rings, ringedBeforeLimit,
        vcarveReady: !isComputing && ringsFor === ringKey,
        roundedReady: coreFor === coreKey,
      }),
    [paths, layers, cutStatuses, rings, ringedBeforeLimit, isComputing, ringsFor, ringKey, coreFor, coreKey]
  )

  return {
    paths,
    paintedSvgText,
    styles,
    selectedIds,
    cutStatuses,
    rings,
    passTable,
    maxR,
    isComputing,
    warnings,
    /** Looks up the core box bit a rounded layer uses (for export) */
    coreBitFor: (id: string) => layerCoreBit(tooling.bits, layers[id]?.coreBit),
  }
}
