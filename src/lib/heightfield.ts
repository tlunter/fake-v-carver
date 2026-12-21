/**
 * Heightfield engine: applies a plan of cut operations to a rectangular stock
 * and returns, per grid cell, how deep the material was removed.
 *
 * Everything is in inches. The grid is uniform (cell = 1/ppi inches), origin at
 * the stock's top-left, x right, y down (same orientation as the SVG).
 *
 * Grid density depends on the stock's size and the requested quality (see densityFor): small stock gets a denser grid so it has as much detail across it as larger stock, and large stock is reduced to stay within the cell budget.
 *
 * Operations (each takes the deepest cut where they overlap, so order is irrelevant):
 *  - coregroove: a core box bit (half-round tip) swept along polylines
 *  - vgroove:  a V-bit swept along polylines (cone, then straight-sided below the cutting diameter)
 *  - exterior: a flat bit swept along the outline offset outward by its radius
 *  - interior: a flat bit swept along the outline offset inward by its radius
 *  - pocket:   a flat bit clearing the region; anything narrower than the bit stays
 *
 * Bit-radius effects (rounded inside corners, uncleared slivers) come from
 * rasterizing and using exact distance transforms rather than ideal outlines.
 */

export type PlanOpKind = 'vgroove' | 'coregroove' | 'exterior' | 'interior' | 'pocket'

export interface PlanOp {
  kind: PlanOpKind
  /** Cut depth, inches (already clamped to the stock thickness) */
  depth: number
  /** Cutter radius, inches (V-bit: cutting diameter / 2) */
  radius: number
  /** V-bit half angle in radians (vgroove only) */
  halfAngleRad?: number
  /** Polylines as interleaved x,y in inches */
  contours: Float64Array[]
  /** vgroove only: whether each polyline is a closed loop */
  closed: boolean
  /** The layer this cut belongs to, for reporting */
  sourceId?: string
}

export interface CutPlan {
  width: number
  height: number
  thickness: number
  ops: PlanOp[]
}

export interface HeightfieldResult {
  nx: number
  ny: number
  /** Cells per inch */
  ppi: number
  /** Depth removed per cell (inches), row-major, ny rows of nx */
  cut: Float32Array
  /**
   * Coverage (0-255) of the finished part: how much of each cell lies inside a through-cut exterior
   * outline. Edge cells hold fractions so the part's outline is smooth at sub-cell precision.
   * Null when no exterior cut goes all the way through, so there is no waste to hide.
   */
  part: Uint8Array | null
}

export interface Quality {
  /**
   * Cells per inch for pieces that are large enough already. Detail is judged by how many cells span the
   * piece, because the viewer fits the whole stock to the screen: a small piece at a fixed cells-per-inch
   * has far fewer cells across it, and looks coarse.
   */
  minPpi: number
  /** Cells to aim for across the stock's longer side; small stock is given a denser grid to reach it */
  targetAcross: number
  /** Ceiling on cells per inch, so tiny stock doesn't ask for absurd density */
  maxPpi: number
  /** Upper bound on grid cells; denser targets are reduced to fit */
  maxCells: number
}

/** Quick, light result shown while values are being edited */
export const DRAFT_QUALITY: Quality = { minPpi: 96, targetAcross: 500, maxPpi: 1200, maxCells: 2_000_000 }
/** Full-detail result computed once edits settle */
export const FULL_QUALITY: Quality = { minPpi: 384, targetAcross: 2000, maxPpi: 4000, maxCells: 16_000_000 }

/** Cells per inch for a stock of this size at the given quality. */
export function densityFor(width: number, height: number, quality: Quality): number {
  const longest = Math.max(width, height, 1e-6)
  const wanted = Math.max(quality.minPpi, quality.targetAcross / longest)
  return Math.min(quality.maxPpi, wanted, Math.sqrt(quality.maxCells / Math.max(1e-6, width * height)))
}

const INF = 1e20

export function computeHeightfield(plan: CutPlan, quality: Quality = FULL_QUALITY): HeightfieldResult {
  const ppi = densityFor(plan.width, plan.height, quality)
  const nx = Math.max(2, Math.ceil(plan.width * ppi))
  const ny = Math.max(2, Math.ceil(plan.height * ppi))
  const c = 1 / ppi
  const cut = new Float32Array(nx * ny)

  for (const op of plan.ops) {
    if (op.depth <= 0 || op.contours.length === 0) continue
    if (op.kind === 'vgroove' || op.kind === 'coregroove') stampVGroove(cut, nx, ny, c, op)
    else stampMaskOp(cut, nx, ny, c, op)
  }

  // The finished part is whatever lies inside an exterior outline that was cut all the way through
  let part: Uint8Array | null = null
  for (const op of plan.ops) {
    if (op.kind !== 'exterior' || op.depth < plan.thickness - 1e-6) continue
    const mask = insideCoverage(op.contours, c, nx, ny)
    if (!part) part = mask
    else for (let i = 0; i < part.length; i++) if (mask[i] > part[i]) part[i] = mask[i]
  }
  return { nx, ny, ppi, cut, part }
}

// ---------------------------------------------------------------------------
// V-groove
// ---------------------------------------------------------------------------

function stampVGroove(cut: Float32Array, nx: number, ny: number, c: number, op: PlanOp) {
  const tanH = Math.tan(op.halfAngleRad ?? Math.PI / 6)
  const D = op.depth
  // Core box bit: half-round tip of this radius (0 for a V-bit)
  const core = op.kind === 'coregroove' ? op.radius : 0
  // Lateral reach of the bit at full depth: the cone widens until the cutting diameter, then it is straight-sided
  const reach = core > 0 ? core : Math.min(op.radius, D * tanH)
  // When the cutting diameter limits the reach, the groove has a vertical wall at the reach; soften it over one cell
  const capped = core > 0 ? D > core : op.radius < D * tanH
  const maxPiece = Math.max(c * 8, reach)

  for (const raw of op.contours) {
    const pts = simplify(raw, c * 0.25, op.closed)
    const count = pts.length / 2
    const segs = op.closed ? count : count - 1
    for (let i = 0; i < segs; i++) {
      const ax = pts[i * 2], ay = pts[i * 2 + 1]
      const j = (i + 1) % count
      const bx = pts[j * 2], by = pts[j * 2 + 1]
      const len = Math.hypot(bx - ax, by - ay)
      const pieces = Math.max(1, Math.ceil(len / maxPiece))
      for (let k = 0; k < pieces; k++) {
        const t0 = k / pieces, t1 = (k + 1) / pieces
        stampSegment(
          cut, nx, ny, c,
          ax + (bx - ax) * t0, ay + (by - ay) * t0,
          ax + (bx - ax) * t1, ay + (by - ay) * t1,
          reach, tanH, D, capped, core
        )
      }
    }
    if (count === 1) stampSegment(cut, nx, ny, c, pts[0], pts[1], pts[0], pts[1], reach, tanH, D, capped, core)
  }
}

function stampSegment(
  cut: Float32Array, nx: number, ny: number, c: number,
  ax: number, ay: number, bx: number, by: number,
  reach: number, tanH: number, D: number, capped: boolean, core: number
) {
  const lim = capped ? reach + c : reach
  const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - lim) / c))
  const x1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + lim) / c))
  const y0 = Math.max(0, Math.floor((Math.min(ay, by) - lim) / c))
  const y1 = Math.min(ny - 1, Math.ceil((Math.max(ay, by) + lim) / c))
  const dx = bx - ax, dy = by - ay
  const len2 = dx * dx + dy * dy
  for (let iy = y0; iy <= y1; iy++) {
    const py = (iy + 0.5) * c
    for (let ix = x0; ix <= x1; ix++) {
      const px = (ix + 0.5) * c
      let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const s = Math.hypot(px - (ax + dx * t), py - (ay + dy * t))
      if (s > lim) continue
      let z = core > 0 ? D - core + Math.sqrt(Math.max(0, core * core - s * s)) : D - s / tanH
      if (core > 0 && z <= 0) continue
      if (capped) {
        const cov = (reach - s) / c + 0.5
        if (cov <= 0) continue
        if (cov < 1) z *= cov
      }
      const idx = iy * nx + ix
      if (z > cut[idx]) cut[idx] = z
    }
  }
}

/** Iterative Douglas–Peucker; closed loops keep their first point. */
function simplify(pts: Float64Array, tol: number, closed: boolean): Float64Array {
  const n = pts.length / 2
  if (n <= 3) return pts
  const keep = new Uint8Array(n)
  keep[0] = 1
  keep[n - 1] = 1
  const stack: [number, number][] = [[0, n - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let maxD = 0, idx = -1
    const ax = pts[a * 2], ay = pts[a * 2 + 1], bx = pts[b * 2], by = pts[b * 2 + 1]
    const dx = bx - ax, dy = by - ay
    const len2 = dx * dx + dy * dy
    for (let i = a + 1; i < b; i++) {
      const px = pts[i * 2], py = pts[i * 2 + 1]
      let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const d = Math.hypot(px - (ax + dx * t), py - (ay + dy * t))
      if (d > maxD) { maxD = d; idx = i }
    }
    if (idx >= 0 && maxD > tol) {
      keep[idx] = 1
      stack.push([a, idx], [idx, b])
    }
  }
  const out: number[] = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1])
  // A closed loop whose endpoints coincide would collapse; keep at least a triangle
  return out.length >= (closed ? 6 : 4) ? Float64Array.from(out) : pts
}

// ---------------------------------------------------------------------------
// Mask-based flat-bit operations
// ---------------------------------------------------------------------------

function stampMaskOp(cut: Float32Array, nx: number, ny: number, c: number, op: PlanOp) {
  const r = op.radius / c // bit radius in cells
  const margin = Math.ceil(2 * r) + 3

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const pts of op.contours) {
    for (let i = 0; i < pts.length; i += 2) {
      if (pts[i] < minX) minX = pts[i]
      if (pts[i] > maxX) maxX = pts[i]
      if (pts[i + 1] < minY) minY = pts[i + 1]
      if (pts[i + 1] > maxY) maxY = pts[i + 1]
    }
  }
  // Work region in absolute cell coordinates, may extend past the stock
  const rx0 = Math.floor(minX / c) - margin
  const ry0 = Math.floor(minY / c) - margin
  const rx1 = Math.ceil(maxX / c) + margin
  const ry1 = Math.ceil(maxY / c) + margin
  const w = rx1 - rx0, h = ry1 - ry0
  if (w <= 0 || h <= 0) return

  const inside = rasterizeEvenOdd(op.contours, c, rx0, ry0, w, h)
  const n = w * h
  const dist = new Float32Array(n)

  // Distance (in cells) of every cell to the nearest cell of the opposite region
  const distanceFrom = (isSource: (i: number) => boolean): Float32Array => {
    for (let i = 0; i < n; i++) dist[i] = isSource(i) ? 0 : INF
    edt2d(dist, w, h)
    for (let i = 0; i < n; i++) dist[i] = dist[i] >= INF / 2 ? INF : Math.max(0, Math.sqrt(dist[i]) - 0.5)
    return dist
  }

  // Cells swept by a disc of radius r whose centres are the cells in `centres`
  const sweep = (centres: Uint8Array): Uint8Array => {
    for (let i = 0; i < n; i++) dist[i] = centres[i] ? 0 : INF
    edt2d(dist, w, h)
    const out = new Uint8Array(n)
    const lim = (r + 0.5) * (r + 0.5)
    for (let i = 0; i < n; i++) out[i] = dist[i] <= lim ? 1 : 0
    return out
  }

  let removed: Uint8Array
  if (op.kind === 'pocket') {
    // Bit centres can reach cells at least r from the pocket edge; the bit then covers r around them
    distanceFrom(i => !inside[i])
    const centres = new Uint8Array(n)
    for (let i = 0; i < n; i++) centres[i] = inside[i] && dist[i] >= r ? 1 : 0
    removed = sweep(centres)
  } else {
    // Exterior: centre line is the set of outside cells r from the outline. Interior: inside cells r from the outline.
    const wantInside = op.kind === 'interior'
    distanceFrom(i => (wantInside ? !inside[i] : !!inside[i]))
    const centres = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      const onSide = wantInside ? inside[i] === 1 : inside[i] === 0
      centres[i] = onSide && Math.abs(dist[i] - r) <= 0.75 ? 1 : 0
    }
    removed = sweep(centres)
  }

  // Sub-cell edges: near the outline use exact distances to it for fractional coverage, so walls
  // aren't staircases. The binary result (dilated by a cell) still excludes places the bit can't reach.
  const reachable = dilate3(removed, w, h)
  const band = op.kind === 'pocket' ? 2 : 2 * r + 2
  dist.fill(INF)
  fillBandDistance(dist, op.contours, c, rx0, ry0, w, h, band)

  const D = op.depth
  const outerLimit = 2 * r
  for (let y = 0; y < h; y++) {
    const gy = ry0 + y
    if (gy < 0 || gy >= ny) continue
    for (let x = 0; x < w; x++) {
      const gx = rx0 + x
      if (gx < 0 || gx >= nx) continue
      const i = y * w + x
      let cov: number
      const ud = dist[i]
      if (ud < band) {
        // Signed distance, positive on the side the bit cuts (outside for exterior, inside otherwise)
        const sd = (op.kind === 'exterior') === (inside[i] === 0) ? ud : -ud
        let a = sd + 0.5
        a = a < 0 ? 0 : a > 1 ? 1 : a
        if (op.kind !== 'pocket') {
          let b = outerLimit - sd + 0.5
          b = b < 0 ? 0 : b > 1 ? 1 : b
          a *= b
        }
        cov = reachable[i] ? a : 0
      } else {
        cov = removed[i]
      }
      if (cov <= 0) continue
      const idx = gy * nx + gx
      const v = D * cov
      if (v > cut[idx]) cut[idx] = v
    }
  }
}

/** 3×3 dilation of a binary mask. */
function dilate3(mask: Uint8Array, w: number, h: number): Uint8Array {
  const tmp = new Uint8Array(mask.length)
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      tmp[row + x] = mask[row + x] || (x > 0 && mask[row + x - 1]) || (x < w - 1 && mask[row + x + 1]) ? 1 : 0
    }
  }
  const out = new Uint8Array(mask.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      out[i] = tmp[i] || (y > 0 && tmp[i - w]) || (y < h - 1 && tmp[i + w]) ? 1 : 0
    }
  }
  return out
}

/**
 * Exact distance (in cells) from each cell centre to the nearest polygon edge, for cells within
 * `band` cells of an edge. `dist` must be pre-filled with a large value; other cells are left untouched.
 */
function fillBandDistance(
  dist: Float32Array, contours: Float64Array[], c: number, rx0: number, ry0: number, w: number, h: number, band: number
) {
  const pieceLen = band + 8
  for (const raw of contours) {
    const pts = simplify(raw, c * 0.25, true)
    const n = pts.length / 2
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const ax = pts[i * 2] / c - rx0, ay = pts[i * 2 + 1] / c - ry0
      const bx = pts[j * 2] / c - rx0, by = pts[j * 2 + 1] / c - ry0
      const len = Math.hypot(bx - ax, by - ay)
      const pieces = Math.max(1, Math.ceil(len / pieceLen))
      for (let k = 0; k < pieces; k++) {
        const px0 = ax + ((bx - ax) * k) / pieces, py0 = ay + ((by - ay) * k) / pieces
        const px1 = ax + ((bx - ax) * (k + 1)) / pieces, py1 = ay + ((by - ay) * (k + 1)) / pieces
        const x0 = Math.max(0, Math.floor(Math.min(px0, px1) - band - 1))
        const x1 = Math.min(w - 1, Math.ceil(Math.max(px0, px1) + band + 1))
        const y0 = Math.max(0, Math.floor(Math.min(py0, py1) - band - 1))
        const y1 = Math.min(h - 1, Math.ceil(Math.max(py0, py1) + band + 1))
        const dx = px1 - px0, dy = py1 - py0
        const len2 = dx * dx + dy * dy
        for (let y = y0; y <= y1; y++) {
          const cy = y + 0.5
          for (let x = x0; x <= x1; x++) {
            const cx = x + 0.5
            let t = len2 > 0 ? ((cx - px0) * dx + (cy - py0) * dy) / len2 : 0
            t = t < 0 ? 0 : t > 1 ? 1 : t
            const d = Math.hypot(cx - (px0 + dx * t), cy - (py0 + dy * t))
            const idx = y * w + x
            if (d < dist[idx]) dist[idx] = d
          }
        }
      }
    }
  }
}

/** Per-cell coverage (0-255) of the area inside closed polygons (even-odd), exact to sub-cell at the edges. */
function insideCoverage(contours: Float64Array[], c: number, nx: number, ny: number): Uint8Array {
  const inside = rasterizeEvenOdd(contours, c, 0, 0, nx, ny)
  const dist = new Float32Array(nx * ny).fill(INF)
  fillBandDistance(dist, contours, c, 0, 0, nx, ny, 2)
  const out = new Uint8Array(nx * ny)
  for (let i = 0; i < out.length; i++) {
    if (dist[i] < 2) {
      let cov = (inside[i] ? dist[i] : -dist[i]) + 0.5
      cov = cov < 0 ? 0 : cov > 1 ? 1 : cov
      out[i] = Math.round(cov * 255)
    } else {
      out[i] = inside[i] ? 255 : 0
    }
  }
  return out
}

/** Even-odd fill of closed polygons into a w×h mask whose origin is at absolute cell (rx0, ry0). */
function rasterizeEvenOdd(contours: Float64Array[], c: number, rx0: number, ry0: number, w: number, h: number): Uint8Array {
  const mask = new Uint8Array(w * h)
  const rows: number[][] = Array.from({ length: h }, () => [])
  for (const pts of contours) {
    const n = pts.length / 2
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const ax = pts[i * 2] / c, ay = pts[i * 2 + 1] / c
      const bx = pts[j * 2] / c, by = pts[j * 2 + 1] / c
      if (ay === by) continue
      const lo = Math.min(ay, by), hi = Math.max(ay, by)
      // Rows whose centre line (y + 0.5) falls in [lo, hi)
      const rowStart = Math.max(0, Math.ceil(lo - 0.5) - ry0)
      const rowEnd = Math.min(h - 1, Math.ceil(hi - 0.5) - 1 - ry0)
      for (let row = rowStart; row <= rowEnd; row++) {
        const yc = ry0 + row + 0.5
        rows[row].push(ax + ((yc - ay) / (by - ay)) * (bx - ax))
      }
    }
  }
  for (let row = 0; row < h; row++) {
    const xs = rows[row]
    if (xs.length < 2) continue
    xs.sort((a, b) => a - b)
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil(xs[k] - 0.5) - rx0)
      const to = Math.min(w, Math.ceil(xs[k + 1] - 0.5) - rx0)
      for (let x = from; x < to; x++) mask[row * w + x] = 1
    }
  }
  return mask
}

// ---------------------------------------------------------------------------
// Exact Euclidean distance transform (Felzenszwalb & Huttenlocher)
// ---------------------------------------------------------------------------

/** In-place: f holds 0 at sources and INF elsewhere; on return it holds squared distances in cells. */
function edt2d(f: Float32Array, w: number, h: number) {
  const m = Math.max(w, h)
  const col = new Float32Array(m)
  const out = new Float32Array(m)
  const v = new Int32Array(m)
  const z = new Float32Array(m + 1)

  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) col[y] = f[y * w + x]
    edt1d(col, out, v, z, h)
    for (let y = 0; y < h; y++) f[y * w + x] = out[y]
  }
  for (let y = 0; y < h; y++) {
    const base = y * w
    for (let x = 0; x < w; x++) col[x] = f[base + x]
    edt1d(col, out, v, z, w)
    for (let x = 0; x < w; x++) f[base + x] = out[x]
  }
}

function edt1d(f: Float32Array, d: Float32Array, v: Int32Array, z: Float32Array, n: number) {
  let k = 0
  v[0] = 0
  z[0] = -INF
  z[1] = INF
  for (let q = 1; q < n; q++) {
    let s: number
    for (;;) {
      const p = v[k]
      s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p)
      if (s <= z[k] && k > 0) k--
      else break
    }
    if (s <= z[k]) {
      // k === 0 and the new parabola dominates everywhere to the left
      v[0] = q
      z[0] = -INF
      z[1] = INF
      continue
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = INF
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++
    const dq = q - v[k]
    d[q] = dq * dq + f[v[k]]
  }
}
