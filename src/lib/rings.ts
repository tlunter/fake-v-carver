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
    // Each path's step = min(pathR / passes, its V-bit's radius)
    const table = computePassTable(pathR, req.passes, p.halfAngleRad, req.pxPerUnit, req.unit, p.bitRadiusPx, p.depthOffset)
    for (const passInfo of table) {
      const curveDs = offsetContoursToCurves(p.contours, passInfo.insetPx)
      // An empty result means the offset collapsed: no more passes fit for this path
      if (curveDs.length === 0) break
      for (const d of curveDs) rings.push({ d, passInfo, sourceId: p.id })
    }
  }
  return { rings, radii, maxR, displayTable }
}
