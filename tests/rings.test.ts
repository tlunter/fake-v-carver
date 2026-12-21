import { describe, expect, it } from 'vitest'
import { computeRings } from '../src/lib/rings'
import { rectPoints } from './helpers'

const half = (30 * Math.PI) / 180 // 60 degree V-bit
const PPI = 72

/** A 4 x 3 inch rectangle at 72 px/in, V-bit radius 1/8 in. */
function run(over: { passes?: number; floorDepth?: number | null; depthOffset?: number } = {}) {
  return computeRings({
    passes: over.passes ?? 4,
    pxPerUnit: PPI,
    unit: 'in',
    paths: [{
      id: 'p',
      contours: [rectPoints(0, 0, 4 * PPI, 3 * PPI)],
      inscribedRadius: 1.5 * PPI,
      halfAngleRad: half,
      bitRadiusPx: 0.125 * PPI,
      depthOffset: over.depthOffset ?? 0,
      floorDepth: over.floorDepth ?? null,
    }],
  })
}
const depths = (r: ReturnType<typeof run>) => [...new Set(r.rings.filter(x => !x.pocket).map(x => +x.passInfo.depth.toFixed(4)))]

describe('computeRings', () => {
  it('steps in by at most the bit radius per pass', () => {
    const r = run()
    const insets = [...new Set(r.rings.map(x => +(x.passInfo.insetPx / PPI).toFixed(4)))]
    expect(insets).toEqual([0.125, 0.25, 0.375, 0.5])
  })

  it('spaces passes to end exactly at the floor depth, then adds a pocket', () => {
    const r = run({ floorDepth: 0.3 })
    expect(depths(r)).toEqual([0.075, 0.15, 0.225, 0.3])
    const pockets = r.rings.filter(x => x.pocket)
    expect(pockets.length).toBeGreaterThan(0)
    expect(pockets.every(p => p.passInfo.depth === r.rings.find(x => !x.pocket && x.passInfo.passNumber === 4)!.passInfo.depth)).toBe(true)
  })

  it('adds passes when the passes setting would step further than the bit radius', () => {
    const r = run({ passes: 2, floorDepth: 0.5 })
    const d = depths(r)
    expect(d.length).toBe(3)
    expect(d.at(-1)).toBe(0.5)
  })

  it('carves normally, with no pocket, when the floor is deeper than a full carve', () => {
    const r = run({ passes: 12, floorDepth: 5 })
    expect(r.rings.some(x => x.pocket)).toBe(false)
    // the last would sit exactly on the centre line, where the offset collapses
    expect(depths(r).length).toBe(11)
  })

  it('takes the depth offset into account', () => {
    const r = run({ floorDepth: 0.3, depthOffset: 0.1 })
    expect(depths(r).at(-1)).toBe(0.3)
    expect(depths(r)[0]).toBeGreaterThanOrEqual(0.1)
  })

  it('cuts nothing when the floor is not deeper than the offset', () => {
    expect(run({ floorDepth: 0.1, depthOffset: 0.1 }).rings).toHaveLength(0)
  })
})
