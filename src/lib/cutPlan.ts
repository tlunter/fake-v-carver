/**
 * Builds the heightfield engine's cut plan from the app's state, mirroring what
 * the exported SVG would have Shaper cut:
 *  - v-carved layers contribute only their generated rings (as V-grooves)
 *  - other layers with an encoded depth use their cut type and the bit chosen for them
 *  - layers without a usable depth (or no bit that reaches) are skipped
 */

import type { Point, SvgPathInfo } from './svgParser'
import { SELECTABLE_CUT_TYPES } from './svgParser'
import type { GeneratedRing } from './svgExporter'
import type { CutStatus, VBit } from './bits'
import { usesVBit } from './bits'
import type { CutPlan, PlanOp } from './heightfield'
import type { Unit } from './vcarve'

export interface CutPlanInputs {
  paths: SvgPathInfo[]
  rings: GeneratedRing[]
  statuses: Map<string, CutStatus>
  thickness: number
  unit: Unit
  /** SVG px per inch */
  pxPerInch: number
  widthPx: number
  heightPx: number
  vbitFor: (pathId: string) => VBit
  /** Radius of the bit that clears the uncarved middle of a depth-limited V-carve: the smallest flat bit */
  pocketRadius: number
  getContours: (path: SvgPathInfo) => Promise<Point[][] | null>
}

export interface BuiltPlan {
  plan: CutPlan
  /** Layers that aren't cut (missing depth, no bit reaches, or ring deeper than the V-bit) */
  skippedIds: Set<string>
}

export function toInches(pts: Point[], pxPerInch: number): Float64Array {
  const out = new Float64Array(pts.length * 2)
  for (let i = 0; i < pts.length; i++) {
    out[i * 2] = pts[i].x / pxPerInch
    out[i * 2 + 1] = pts[i].y / pxPerInch
  }
  return out
}

/** Ring paths are plain `M x,y L x,y … Z` polygons from the offset engine. */
function parseRingD(d: string, pxPerInch: number): Float64Array {
  const nums = d.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []
  const out = new Float64Array(nums.length - (nums.length % 2))
  for (let i = 0; i < out.length; i++) out[i] = parseFloat(nums[i]) / pxPerInch
  return out
}

export async function buildCutPlan(inputs: CutPlanInputs): Promise<BuiltPlan> {
  const { paths, rings, statuses, thickness, unit, pxPerInch } = inputs
  const ops: PlanOp[] = []
  const skippedIds = new Set<string>()

  // V-carve rings (already limited to the stock and bit depth), grouped per source layer and pass.
  // Pocket rings clear the area left inside the last ring.
  const groups = new Map<string, { sourceId: string; depth: number; pocket: boolean; core: boolean; chamfer: boolean; contours: Float64Array[] }>()
  for (const ring of rings) {
    const key = `${ring.sourceId}#${ring.passInfo.passNumber}#${ring.pocket ? 'p' : ring.coreBox ? 'c' : ring.chamfer ? 'h' : 'v'}`
    let g = groups.get(key)
    if (!g) {
      const depthIn = unit === 'mm' ? ring.passInfo.depth / 25.4 : ring.passInfo.depth
      g = { sourceId: ring.sourceId, depth: Math.min(depthIn, thickness), pocket: !!ring.pocket, core: !!ring.coreBox, chamfer: !!ring.chamfer, contours: [] }
      groups.set(key, g)
    }
    g.contours.push(parseRingD(ring.d, pxPerInch))
  }
  for (const g of groups.values()) {
    if (g.core) {
      // The core box bit's own profile is the rounded edge: one pass along the inset outline cuts it
      const status = statuses.get(g.sourceId)
      if (status?.state !== 'corebox') continue
      ops.push({ kind: 'coregroove', depth: g.depth, radius: status.bit.diameter / 2, contours: g.contours, closed: true, sourceId: g.sourceId })
      continue
    }
    if (g.chamfer) {
      // One V-bit pass along the inset outline cuts the whole chamfer
      const status = statuses.get(g.sourceId)
      if (status?.state !== 'chamfer') continue
      ops.push({
        kind: 'vgroove',
        depth: g.depth,
        radius: status.bit.diameter / 2,
        halfAngleRad: (status.bit.angle / 2) * (Math.PI / 180),
        contours: g.contours,
        closed: true,
        sourceId: g.sourceId,
      })
      continue
    }
    const vbit = inputs.vbitFor(g.sourceId)
    if (g.pocket) {
      ops.push({ kind: 'pocket', depth: g.depth, radius: inputs.pocketRadius, contours: g.contours, closed: true, sourceId: g.sourceId })
      continue
    }
    ops.push({
      kind: 'vgroove',
      depth: g.depth,
      radius: vbit.diameter / 2,
      halfAngleRad: (vbit.angle / 2) * (Math.PI / 180),
      contours: g.contours,
      closed: true,
      sourceId: g.sourceId,
    })
  }

  // Everything else: unselected layers with an encoded depth
  for (const p of paths) {
    if (!SELECTABLE_CUT_TYPES.has(p.cutType)) continue
    const status = statuses.get(p.id)
    if (!status || status.state === 'vcarved' || status.state === 'corebox' || status.state === 'chamfer') continue
    if (status.state !== 'ok') {
      skippedIds.add(p.id)
      continue
    }
    const contours = await inputs.getContours(p)
    if (!contours || contours.length === 0) continue
    const arrays = contours.map(c => toInches(c, pxPerInch))

    if (usesVBit(p, false)) {
      const vbit = status.bit as VBit
      ops.push({
        kind: 'vgroove',
        depth: status.depth,
        radius: vbit.diameter / 2,
        halfAngleRad: (vbit.angle / 2) * (Math.PI / 180),
        contours: arrays,
        closed: p.isClosed,
        sourceId: p.id,
      })
    } else if (p.cutType === 'exterior' || p.cutType === 'interior' || p.cutType === 'pocket') {
      ops.push({
        kind: p.cutType,
        depth: status.depth,
        radius: status.bit.diameter / 2,
        contours: arrays,
        closed: true,
        sourceId: p.id,
      })
    }
  }

  return {
    plan: { width: inputs.widthPx / pxPerInch, height: inputs.heightPx / pxPerInch, thickness, ops },
    skippedIds,
  }
}
