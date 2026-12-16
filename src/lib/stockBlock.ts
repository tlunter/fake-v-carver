/**
 * The minimum block of wood needed to make the piece.
 *
 * Two clearances are added around the cuts:
 *  - the top: a fixed clearance above the highest cut, to keep the router clear of the workstation's metal
 *  - the left, right and bottom: a gap equal to the largest flat bit in the catalog, so even the widest
 *    cut that frees the piece sits fully on the wood
 */

import type { CutPlan, PlanOp } from './heightfield'

/** Axis-aligned box in inches, in SVG board coordinates (origin top-left). */
export interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

/**
 * What the left, right and bottom edges follow:
 *  - 'workstation': the inside edge of the exterior through-cut (the piece's own outline). Only the top
 *    edge is a hazard on the Shaper workstation; a cut that runs off the other sides just goes into air.
 *  - 'all': the outer edge of every cut
 * The top edge always follows the highest cut.
 */
export type BlockBasis = 'all' | 'workstation'

/** A layer whose cut runs past the left, right or bottom edge of the block. */
export interface OutsideCut {
  id: string
  /** How far past the edge it reaches, inches */
  overshoot: number
}

export interface StockBlock {
  /** Top-left corner in board inches (can be negative: the border may reach past the SVG's own area) */
  x: number
  y: number
  width: number
  height: number
  thickness: number
  /** The box the clearances are added to: the highest cut at the top, the reference outline on the other sides */
  cuts: Box
  basis: BlockBasis
  /** Clearance above the highest cut, inches */
  topClearance: number
  /** Gap past the left, right and bottom edges of `cuts`, inches */
  sideGap: number
  /** True when 'workstation' was asked for but there is no exterior through-cut, so every cut was used */
  fellBack: boolean
  /** Layers that run past the left, right or bottom edge of the block; empty unless sized for the workstation */
  outside: OutsideCut[]
}

/** How far a cut extends beyond its path's own points, in inches. */
function reachOf(op: PlanOp): number {
  switch (op.kind) {
    case 'vgroove':
      // A V-bit cuts out to its cone width at depth, never past its cutting radius
      return Math.min(op.radius, op.depth * Math.tan(op.halfAngleRad ?? Math.PI / 6))
    case 'exterior':
      // The bit runs outside the outline: its body spans out to one bit diameter
      return op.radius * 2
    default:
      // Interior cuts and pockets stay inside their outline
      return 0
  }
}

/** Bounding box of the given cuts, or null when there are none. */
export function cutExtents(ops: PlanOp[]): Box | null {
  let box: Box | null = null
  for (const op of ops) {
    const reach = reachOf(op)
    for (const pts of op.contours) {
      for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i], y = pts[i + 1]
        if (!box) box = { x0: x - reach, y0: y - reach, x1: x + reach, y1: y + reach }
        else {
          if (x - reach < box.x0) box.x0 = x - reach
          if (y - reach < box.y0) box.y0 = y - reach
          if (x + reach > box.x1) box.x1 = x + reach
          if (y + reach > box.y1) box.y1 = y + reach
        }
      }
    }
  }
  return box
}

/** Bounding box of the paths themselves, with no allowance for the bit's reach. */
function pathExtents(ops: PlanOp[]): Box | null {
  let box: Box | null = null
  for (const op of ops) {
    for (const pts of op.contours) {
      for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i], y = pts[i + 1]
        if (!box) box = { x0: x, y0: y, x1: x, y1: y }
        else {
          if (x < box.x0) box.x0 = x
          if (y < box.y0) box.y0 = y
          if (x > box.x1) box.x1 = x
          if (y > box.y1) box.y1 = y
        }
      }
    }
  }
  return box
}

/** Exterior cuts that go all the way through: they free the finished piece from the stock. */
function isThroughExterior(op: PlanOp, thickness: number): boolean {
  return op.kind === 'exterior' && op.depth >= thickness - 1e-6
}

/** Round a length up to the next 1/16 in, so the block is a size you can actually cut. */
function ceilSixteenth(inches: number): number {
  return Math.ceil(inches * 16 - 1e-6) / 16
}

/**
 * The minimum block for a plan.
 *
 *  - Top: the highest cut (including how far each bit reaches), plus `topClearance`.
 *  - Left, right, bottom: `sideGap` past the inside edge of the exterior through-cut for 'workstation',
 *    or past the outer edge of every cut for 'all'. The inside edge is the piece's own outline: the
 *    cutter runs outside it, and the gap is at least a full bit diameter, so the whole kerf stays on the wood.
 *
 * With 'workstation' but no exterior through-cut there is no outline to measure from, so every cut is used.
 * The size is rounded up to 1/16 in on the far (right and bottom) side, so the gaps are never less than asked.
 */
export function computeBlock(
  ops: PlanOp[],
  thickness: number,
  topClearance: number,
  sideGap: number,
  basis: BlockBasis
): StockBlock | null {
  const all = cutExtents(ops)
  if (!all) return null

  const outline = pathExtents(ops.filter(op => isThroughExterior(op, thickness)))
  const workstation = basis === 'workstation' && outline !== null
  const cuts: Box = workstation ? { x0: outline.x0, x1: outline.x1, y1: outline.y1, y0: all.y0 } : all

  const x = cuts.x0 - sideGap
  const y = cuts.y0 - topClearance
  const width = ceilSixteenth(cuts.x1 - cuts.x0 + 2 * sideGap)
  const height = ceilSixteenth(cuts.y1 + sideGap - y)

  // Layers whose cuts run past the left, right or bottom edge: informational, since that is open air
  const outside: OutsideCut[] = []
  if (workstation) {
    const EPS = 1e-4
    const worst = new Map<string, number>()
    for (const op of ops) {
      if (!op.sourceId || isThroughExterior(op, thickness)) continue
      const e = cutExtents([op])
      if (!e) continue
      const over = Math.max(x - e.x0, e.x1 - (x + width), e.y1 - (y + height))
      if (over > EPS) worst.set(op.sourceId, Math.max(worst.get(op.sourceId) ?? 0, over))
    }
    for (const [id, overshoot] of worst) outside.push({ id, overshoot })
    outside.sort((a, b) => b.overshoot - a.overshoot)
  }

  return {
    x,
    y,
    width,
    height,
    thickness,
    cuts,
    basis: workstation ? 'workstation' : 'all',
    topClearance,
    sideGap,
    fellBack: basis === 'workstation' && !workstation,
    outside,
  }
}

/**
 * Re-express a plan with its stock being `block` instead of the SVG's own area: every contour is shifted
 * so the block's corner is the origin. Contours are modified in place (they are freshly built per plan).
 */
export function cropPlanToBlock(plan: CutPlan, block: StockBlock): CutPlan {
  for (const op of plan.ops) {
    for (const pts of op.contours) {
      for (let i = 0; i < pts.length; i += 2) {
        pts[i] -= block.x
        pts[i + 1] -= block.y
      }
    }
  }
  return { ...plan, width: block.width, height: block.height }
}
