/**
 * V-carve ring generation: for each selected path, find its largest inscribed radius, then offset the
 * outline inward once per pass. Pure computation (Clipper), so it can run in a Web Worker.
 */

import type { Point } from './svgParser'
import type { GeneratedRing } from './svgExporter'
import type { PassInfo, Unit } from './vcarve'
import { computePassTable } from './vcarve'
import { findMaxInscribedRadius, offsetContoursToCurves } from './offsetEngine'

export interface RingPathInput {
  id: string
  /** Flattened outline in SVG px */
  contours: Point[][]
  /** Previously computed inscribed radius (px), or null to compute it */
  inscribedRadius: number | null
  /** V-bit half angle, radians */
  halfAngleRad: number
  /** V-bit radius in px; caps how far each pass steps inward */
  bitRadiusPx: number
  /** Depth added to every pass, in the current unit */
  depthOffset: number
  /** Depth of the flat floor, in the current unit. The passes are spaced to end exactly here, and the area inside
   *  the last one is cleared flat at this depth. Null or 0 carves all the way in. */
  floorDepth?: number | null
}

export interface RingRequest {
  paths: RingPathInput[]
  passes: number
  pxPerUnit: number
  unit: Unit
}

export interface RingResult {
  rings: GeneratedRing[]
  /** Inscribed radius per path id (px), so the caller can cache them */
  radii: Record<string, number>
  /** Largest inscribed radius, or null when nothing can be carved */
  maxR: number | null
  /** Pass table for the widest path, for the info panel */
  displayTable: PassInfo[]
}

export function computeRings(req: RingRequest): RingResult {
  const radii: Record<string, number> = {}
  for (const p of req.paths) {
    radii[p.id] = p.inscribedRadius ?? findMaxInscribedRadius(p.contours)
  }

  const maxR = Math.max(0, ...req.paths.map(p => radii[p.id]))
  if (req.paths.length === 0 || maxR <= 0) return { rings: [], radii, maxR: null, displayTable: [] }

  const widest = req.paths.find(p => radii[p.id] === maxR)!
  const displayTable = computePassTable(maxR, req.passes, widest.halfAngleRad, req.pxPerUnit, req.unit, widest.bitRadiusPx)

  const rings: GeneratedRing[] = []
  for (const p of req.paths) {
    const pathR = radii[p.id]
    if (pathR <= 0) continue
    // With a floor depth the cone only has to travel as far in as it takes to get that deep
    let reachPx = pathR
    let passes = req.passes
    let limited = false
    if (p.floorDepth && p.floorDepth > 0) {
      const runPx = (p.floorDepth - p.depthOffset) * req.pxPerUnit * Math.tan(p.halfAngleRad)
      if (runPx <= 0) continue
      if (runPx < pathR) {
        limited = true
        reachPx = runPx
        // Keep each step within the bit's radius, adding passes if the setting isn't enough
        passes = Math.max(req.passes, Math.ceil(runPx / p.bitRadiusPx - 1e-9))
      }
    }
    // Each path's step = min(reach / passes, its V-bit's radius)
    const table = computePassTable(reachPx, passes, p.halfAngleRad, req.pxPerUnit, req.unit, p.bitRadiusPx, p.depthOffset)
    let last: GeneratedRing[] = []
    for (const passInfo of table) {
      const curveDs = offsetContoursToCurves(p.contours, passInfo.insetPx)
      // An empty result means the offset collapsed: no more passes fit for this path
      if (curveDs.length === 0) break
      last = curveDs.map(d => ({ d, passInfo, sourceId: p.id }))
      rings.push(...last)
    }
    // Stopped at the floor depth: the area inside the last pass is cleared flat at that depth
    if (limited && last.length > 0 && last[0].passInfo.passNumber === table.length) {
      for (const r of last) rings.push({ ...r, pocket: true })
    }
  }
  return { rings, radii, maxR, displayTable }
}
