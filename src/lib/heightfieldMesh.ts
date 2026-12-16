import type { HeightfieldResult } from './heightfield'

/** Grids denser than this are sampled every Nth cell (the engine caps cells well below it). */
const MAX_VERTICES = 17_000_000

/** Mesh tile edge in cells. Tiles that are perfectly flat collapse to a single fan. */
const TILE = 32

/** Block size for the bottom face around holes (finer than TILE so only hole edges pay for full resolution). */
const BOTTOM_BLOCK = 8

/** sRGB hex to linear RGB (what three.js expects for vertex colors). */
function linearFromHex(hex: number): [number, number, number] {
  const f = (v: number) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return [f((hex >> 16) & 255), f((hex >> 8) & 255), f(hex & 255)]
}

/** Base wood tone; the grain is layered on top in the fragment shader. */
const WOOD_BASE = linearFromHex(0xcfa874)
const SIDE = linearFromHex(0xc29a66)

/** Plain typed arrays, so the mesh can be built in a worker and transferred. */
export interface MeshData {
  positions: Float32Array
  normals: Float32Array
  colors: Uint8Array
  indices: Uint32Array
}

export interface StockMeshOptions {
  /** Drop stock outside a through-cut exterior outline, leaving just the part */
  hideWaste: boolean
  /** Vertex budget; denser grids are sampled every Nth cell. Defaults to a very high cap. */
  maxVertices?: number
}

/**
 * Light 1-2-1 smoothing in x then y. Cut walls are only a cell wide (a fraction of a pixel on screen),
 * which aliases into a dotted lattice; widening them a little renders cleanly. Constant regions are
 * unchanged exactly, so flat areas still collapse and the interior of through-cuts stays at 0.
 */
function smoothHeights(h: Float32Array, gx: number, gy: number) {
  const line = new Float32Array(Math.max(gx, gy))
  for (let y = 0; y < gy; y++) {
    const row = y * gx
    for (let x = 0; x < gx; x++) {
      const l = h[row + Math.max(0, x - 1)], r = h[row + Math.min(gx - 1, x + 1)]
      line[x] = (l + 2 * h[row + x] + r) * 0.25
    }
    for (let x = 0; x < gx; x++) h[row + x] = line[x]
  }
  for (let x = 0; x < gx; x++) {
    for (let y = 0; y < gy; y++) {
      const u = h[Math.max(0, y - 1) * gx + x], d = h[Math.min(gy - 1, y + 1) * gx + x]
      line[y] = (u + 2 * h[y * gx + x] + d) * 0.25
    }
    for (let y = 0; y < gy; y++) h[y * gx + x] = line[y]
  }
}

/**
 * Turn a heightfield into a stock-shaped mesh (x right, z toward the viewer =
 * SVG y down, y up) with side skirts down to y = 0.
 *
 * The mesh is adaptive: the grid is split into tiles, tiles with any relief keep
 * one vertex per cell, and perfectly flat tiles collapse to a triangle fan around
 * their perimeter. Detail therefore costs vertices only where there is detail,
 * which is what lets the grid be very dense.
 *
 * Cells cut all the way through (and hidden waste) drop to y = 0, and geometry is
 * omitted only where every corner is at y = 0, so walls stay closed and holes are
 * truly see-through. A bottom face closes the underside. Wood grain is procedural in the shader (see Viewer3D).
 * Pure typed-array code so it can run in a Web Worker.
 */
export function buildStockMeshData(
  result: HeightfieldResult,
  width: number,
  height: number,
  thickness: number,
  options: StockMeshOptions
): MeshData {
  const { nx, ny, cut, part } = result
  const hideWaste = options.hideWaste && part !== null
  const step = Math.max(1, Math.ceil(Math.sqrt((nx * ny) / (options.maxVertices ?? MAX_VERTICES))))
  const gx = Math.floor((nx - 1) / step) + 1
  const gy = Math.floor((ny - 1) / step) + 1
  const total = gx * gy

  // Surface height per grid vertex; 0 means "dead" (through-cut or hidden waste)
  const topY = new Float32Array(total)
  for (let iy = 0; iy < gy; iy++) {
    const sy = Math.min(iy * step, ny - 1)
    for (let ix = 0; ix < gx; ix++) {
      const sx = Math.min(ix * step, nx - 1)
      const cell = sy * nx + sx
      const depth = Math.min(thickness, cut[cell])
      // Hidden waste ramps down over the part's edge cells (coverage), keeping the outline smooth
      const keep = hideWaste ? part![cell] / 255 : 1
      topY[iy * gx + ix] = depth >= thickness - 1e-4 ? 0 : (thickness - depth) * keep
    }
  }

  smoothHeights(topY, gx, gy)

  // --- Classify tiles: 0 = all dead (skip), 1 = flat (fan), 2 = relief (full grid) ---
  const tilesX = Math.max(1, Math.ceil((gx - 1) / TILE))
  const tilesY = Math.max(1, Math.ceil((gy - 1) / TILE))
  const kind = new Uint8Array(tilesX * tilesY)
  /**
   * Splits a tile's bottom face into blocks: one quad if the tile has no holes, otherwise 8-cell blocks
   * that are skipped (all dead), quads (no dead), or per-cell grids (touching a hole).
   * kind 1 = a single quad (no holes nearby; the bottom is flat, so corners are enough), kind 2 = per-cell grid.
   */
  const forEachBottomBlock = (
    vx0: number, vy0: number, vx1: number, vy1: number, tileHasDead: boolean,
    cb: (kind: 1 | 2, bx0: number, by0: number, bx1: number, by1: number) => void
  ) => {
    if (!tileHasDead) {
      cb(1, vx0, vy0, vx1, vy1)
      return
    }
    for (let by0 = vy0; by0 < vy1; by0 += BOTTOM_BLOCK) {
      const by1 = Math.min(by0 + BOTTOM_BLOCK, vy1)
      for (let bx0 = vx0; bx0 < vx1; bx0 += BOTTOM_BLOCK) {
        const bx1 = Math.min(bx0 + BOTTOM_BLOCK, vx1)
        let dead = 0
        let count = 0
        for (let vy = by0; vy <= by1; vy++) {
          for (let vx = bx0; vx <= bx1; vx++) {
            count++
            if (topY[vy * gx + vx] === 0) dead++
          }
        }
        if (dead === count) continue
        cb(dead === 0 ? 1 : 2, bx0, by0, bx1, by1)
      }
    }
  }
  const used = new Uint8Array(total)
  let flatPerimeter = 0
  let bottomVerts = 0
  let triCount = 0

  for (let ty = 0; ty < tilesY; ty++) {
    const vy0 = ty * TILE, vy1 = Math.min(vy0 + TILE, gy - 1)
    for (let tx = 0; tx < tilesX; tx++) {
      const vx0 = tx * TILE, vx1 = Math.min(vx0 + TILE, gx - 1)
      const y0 = topY[vy0 * gx + vx0]
      let flat = true
      let allDead = true
      let anyDead = false
      for (let vy = vy0; vy <= vy1; vy++) {
        const row = vy * gx
        for (let vx = vx0; vx <= vx1; vx++) {
          const y = topY[row + vx]
          if (y !== y0) flat = false
          if (y !== 0) allDead = false
          else anyDead = true
        }
      }
      const k = allDead ? 0 : flat ? 1 : 2
      kind[ty * tilesX + tx] = k
      if (!allDead) {
        forEachBottomBlock(vx0, vy0, vx1, vy1, anyDead, (bk, bx0, by0, bx1, by1) => {
          if (bk === 1) {
            bottomVerts += 4
            triCount += 2
          } else {
            bottomVerts += (bx1 - bx0 + 1) * (by1 - by0 + 1)
            for (let vy = by0; vy < by1; vy++) {
              for (let vx = bx0; vx < bx1; vx++) {
                const g = vy * gx + vx
                if (topY[g] !== 0 || topY[g + 1] !== 0 || topY[g + gx] !== 0 || topY[g + gx + 1] !== 0) triCount += 2
              }
            }
          }
        })
      }
      if (k === 1) {
        // Fan around a centre vertex: every perimeter edge gets a real (non-degenerate) triangle
        const perim = 2 * ((vx1 - vx0) + (vy1 - vy0))
        flatPerimeter += perim + 1
        triCount += perim
      } else if (k === 2) {
        for (let vy = vy0; vy <= vy1; vy++) for (let vx = vx0; vx <= vx1; vx++) used[vy * gx + vx] = 1
        for (let vy = vy0; vy < vy1; vy++) {
          for (let vx = vx0; vx < vx1; vx++) {
            const a = vy * gx + vx
            if (topY[a] !== 0 || topY[a + 1] !== 0 || topY[a + gx] !== 0 || topY[a + gx + 1] !== 0) triCount += 2
          }
        }
      }
    }
  }

  const remap = new Int32Array(total).fill(-1)
  let usedCount = 0
  for (let i = 0; i < total; i++) if (used[i]) remap[i] = usedCount++
  const skirtVerts = (gx * 2 + gy * 2) * 2
  const skirtTris = (gx - 1) * 4 + (gy - 1) * 4
  const vertCount = usedCount + flatPerimeter + bottomVerts + skirtVerts

  const positions = new Float32Array(vertCount * 3)
  const normals = new Float32Array(vertCount * 3)
  const colors = new Uint8Array(vertCount * 3)
  const indices = new Uint32Array((triCount + skirtTris) * 3)

  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)))
  const setColor = (v: number, c: [number, number, number], k: number) => {
    colors[v * 3] = toByte(c[0] * k)
    colors[v * 3 + 1] = toByte(c[1] * k)
    colors[v * 3 + 2] = toByte(c[2] * k)
  }
  /** Cut floors read darker than the surface, more so the deeper they are */
  const shadeFor = (y: number) => {
    const depth = thickness - y
    return depth > 1e-5 ? 0.82 - 0.18 * Math.min(1, depth / thickness) : 1
  }
  const xAt = (ix: number) => (ix / (gx - 1)) * width - width / 2
  const zAt = (iy: number) => (iy / (gy - 1)) * height - height / 2

  // Relief tiles: one vertex per grid vertex, normals from the height grid
  const dx = width / (gx - 1), dz = height / (gy - 1)
  for (let iy = 0; iy < gy; iy++) {
    for (let ix = 0; ix < gx; ix++) {
      const v = remap[iy * gx + ix]
      if (v < 0) continue
      const y = topY[iy * gx + ix]
      positions[v * 3] = xAt(ix)
      positions[v * 3 + 1] = y
      positions[v * 3 + 2] = zAt(iy)

      // Normals from a wide, smoothed gradient (Sobel-style: ±2 cells across, 3 rows along), so the
      // one-cell ramps of cut walls shade evenly instead of striping from cell to cell
      const xl = Math.max(0, ix - 2), xr = Math.min(gx - 1, ix + 2)
      const yu = Math.max(0, iy - 2), yd = Math.min(gy - 1, iy + 2)
      const ym = Math.max(0, iy - 1), yp = Math.min(gy - 1, iy + 1)
      const xm = Math.max(0, ix - 1), xp = Math.min(gx - 1, ix + 1)
      const at = (x: number, yy: number) => topY[yy * gx + x]
      const right = (at(xr, ym) + 2 * at(xr, iy) + at(xr, yp)) / 4
      const left = (at(xl, ym) + 2 * at(xl, iy) + at(xl, yp)) / 4
      const down = (at(xm, yd) + 2 * at(ix, yd) + at(xp, yd)) / 4
      const up = (at(xm, yu) + 2 * at(ix, yu) + at(xp, yu)) / 4
      const nxv = -(right - left) / ((xr - xl) * dx)
      const nzv = -(down - up) / ((yd - yu) * dz)
      const len = Math.hypot(nxv, 1, nzv)
      normals[v * 3] = nxv / len
      normals[v * 3 + 1] = 1 / len
      normals[v * 3 + 2] = nzv / len
      setColor(v, WOOD_BASE, shadeFor(y))
    }
  }

  let ic = 0
  let vc = usedCount
  for (let ty = 0; ty < tilesY; ty++) {
    const vy0 = ty * TILE, vy1 = Math.min(vy0 + TILE, gy - 1)
    for (let tx = 0; tx < tilesX; tx++) {
      const vx0 = tx * TILE, vx1 = Math.min(vx0 + TILE, gx - 1)
      const k = kind[ty * tilesX + tx]
      if (k === 0) continue

      if (k === 2) {
        for (let vy = vy0; vy < vy1; vy++) {
          for (let vx = vx0; vx < vx1; vx++) {
            const g = vy * gx + vx
            if (topY[g] === 0 && topY[g + 1] === 0 && topY[g + gx] === 0 && topY[g + gx + 1] === 0) continue
            const a = remap[g], b = remap[g + 1], c = remap[g + gx], d = remap[g + gx + 1]
            indices[ic++] = a; indices[ic++] = c; indices[ic++] = b
            indices[ic++] = b; indices[ic++] = c; indices[ic++] = d
          }
        }
        continue
      }

      // Flat tile: a fan around its centre over its own perimeter copies (flat normals, so no shading
      // gradient). The apex must be interior: a corner apex makes the triangles along two of the
      // edges zero-area, leaving those borders as T-junctions against the neighbouring tile.
      const y = topY[vy0 * gx + vx0]
      const emit = (x: number, z: number) => {
        positions[vc * 3] = x
        positions[vc * 3 + 1] = y
        positions[vc * 3 + 2] = z
        normals[vc * 3 + 1] = 1
        setColor(vc, WOOD_BASE, shadeFor(y))
        vc++
      }
      const centre = vc
      emit((xAt(vx0) + xAt(vx1)) / 2, (zAt(vy0) + zAt(vy1)) / 2)
      for (let vx = vx0; vx <= vx1; vx++) emit(xAt(vx), zAt(vy0))
      for (let vy = vy0 + 1; vy <= vy1; vy++) emit(xAt(vx1), zAt(vy))
      for (let vx = vx1 - 1; vx >= vx0; vx--) emit(xAt(vx), zAt(vy1))
      for (let vy = vy1 - 1; vy > vy0; vy--) emit(xAt(vx0), zAt(vy))
      const perim = vc - centre - 1
      for (let i = 0; i < perim; i++) {
        indices[ic++] = centre
        indices[ic++] = centre + 1 + ((i + 1) % perim)
        indices[ic++] = centre + 1 + i
      }
    }
  }

  // Bottom face at y = 0, left open wherever the stock is cut through
  const bottomShade = 0.78
  const emitBottom = (vx: number, vy: number) => {
    positions[vc * 3] = xAt(vx)
    positions[vc * 3 + 1] = 0
    positions[vc * 3 + 2] = zAt(vy)
    normals[vc * 3 + 1] = -1
    setColor(vc, WOOD_BASE, bottomShade)
    vc++
  }
  for (let ty = 0; ty < tilesY; ty++) {
    const vy0 = ty * TILE, vy1 = Math.min(vy0 + TILE, gy - 1)
    for (let tx = 0; tx < tilesX; tx++) {
      const vx0 = tx * TILE, vx1 = Math.min(vx0 + TILE, gx - 1)
      if (kind[ty * tilesX + tx] === 0) continue
      let tileHasDead = false
      for (let vy = vy0; vy <= vy1 && !tileHasDead; vy++) {
        for (let vx = vx0; vx <= vx1; vx++) {
          if (topY[vy * gx + vx] === 0) { tileHasDead = true; break }
        }
      }
      forEachBottomBlock(vx0, vy0, vx1, vy1, tileHasDead, (bk, bx0, by0, bx1, by1) => {
        if (bk === 1) {
          const a = vc
          emitBottom(bx0, by0); emitBottom(bx1, by0); emitBottom(bx0, by1); emitBottom(bx1, by1)
          indices[ic++] = a; indices[ic++] = a + 1; indices[ic++] = a + 2
          indices[ic++] = a + 1; indices[ic++] = a + 3; indices[ic++] = a + 2
        } else {
          const base = vc
          const rowLen = bx1 - bx0 + 1
          for (let vy = by0; vy <= by1; vy++) for (let vx = bx0; vx <= bx1; vx++) emitBottom(vx, vy)
          for (let vy = by0; vy < by1; vy++) {
            for (let vx = bx0; vx < bx1; vx++) {
              const g = vy * gx + vx
              if (topY[g] === 0 && topY[g + 1] === 0 && topY[g + gx] === 0 && topY[g + gx + 1] === 0) continue
              const a = base + (vy - by0) * rowLen + (vx - bx0)
              const b = a + 1, c = a + rowLen, d = c + 1
              indices[ic++] = a; indices[ic++] = b; indices[ic++] = c
              indices[ic++] = b; indices[ic++] = d; indices[ic++] = c
            }
          }
        }
      })
    }
  }

  // Side skirts along the four edges
  const addSkirt = (count: number, at: (i: number) => [number, number], nxs: number, nzs: number) => {
    const base = vc
    for (let i = 0; i < count; i++) {
      const [ix, iy] = at(i)
      const x = xAt(ix), z = zAt(iy), y = topY[iy * gx + ix]
      for (let side = 0; side < 2; side++) {
        positions[vc * 3] = x
        positions[vc * 3 + 1] = side === 0 ? y : 0
        positions[vc * 3 + 2] = z
        normals[vc * 3] = nxs
        normals[vc * 3 + 2] = nzs
        setColor(vc, SIDE, side === 0 ? 1 : 0.8)
        vc++
      }
    }
    for (let i = 0; i < count - 1; i++) {
      const t0 = base + i * 2
      indices[ic++] = t0; indices[ic++] = t0 + 1; indices[ic++] = t0 + 2
      indices[ic++] = t0 + 2; indices[ic++] = t0 + 1; indices[ic++] = t0 + 3
    }
  }
  addSkirt(gx, i => [i, 0], 0, -1)
  addSkirt(gx, i => [i, gy - 1], 0, 1)
  addSkirt(gy, i => [0, i], -1, 0)
  addSkirt(gy, i => [gx - 1, i], 1, 0)

  if (ic !== indices.length || vc !== vertCount) console.warn('stock mesh size mismatch', { ic, expected: indices.length, vc, vertCount })
  return { positions, normals, colors, indices: indices.subarray(0, ic) }
}
