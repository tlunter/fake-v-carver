import { describe, expect, it } from 'vitest'
import { computeHeightfield } from '../src/lib/heightfield'
import type { PlanOp } from '../src/lib/heightfield'
import { rectArray } from './helpers'

const Q = { minPpi: 300, targetAcross: 300, maxPpi: 300, maxCells: 4e6 }
const sim = (ops: PlanOp[], w = 5, h = 4, thickness = 1) => computeHeightfield({ width: w, height: h, thickness, ops }, Q)
const at = (hf: ReturnType<typeof sim>, x: number, y: number) => hf.cut[Math.floor(y * hf.ppi) * hf.nx + Math.floor(x * hf.ppi)]

describe('heightfield', () => {
  it('pockets stay inside their outline at the requested depth', () => {
    const hf = sim([{ kind: 'pocket', depth: 0.4, radius: 1 / 16, closed: true, contours: [rectArray(1, 1, 4, 3)] }])
    expect(at(hf, 2.5, 2)).toBeCloseTo(0.4, 2)
    expect(at(hf, 0.9, 2)).toBe(0)
    expect(at(hf, 4.1, 2)).toBe(0)
  })

  it('a V-bit groove follows its cone', () => {
    const half = (30 * Math.PI) / 180
    const hf = sim([{ kind: 'vgroove', depth: 0.1, radius: 0.125, halfAngleRad: half, closed: true, contours: [rectArray(1, 1, 4, 3)] }])
    expect(at(hf, 1, 2)).toBeCloseTo(0.1, 2)
    // 0.05 in from the centre line the cone is 0.05 / tan(30deg) shallower
    expect(at(hf, 1.05, 2)).toBeCloseTo(0.1 - 0.05 / Math.tan(half), 2)
  })

  it('a core box groove cuts a circular profile', () => {
    const R = 0.25, D = 0.5
    const hf = sim([{ kind: 'coregroove', depth: D, radius: R, closed: true, contours: [rectArray(1.25, 1.25, 3.75, 2.75)] }])
    // along the middle of the left edge: centre line at x = 1.25, outline at x = 1
    for (const s of [0.05, 0.1, 0.2]) {
      const expected = D - R + Math.sqrt(R * R - (R - s) ** 2)
      expect(at(hf, 1 + s, 2)).toBeCloseTo(expected, 1)
    }
    expect(at(hf, 0.95, 2)).toBe(0)
  })

  it('a rounded pocket (core box + inner pocket) has a flat floor and a curved edge', () => {
    const R = 0.25, D = 0.5
    const inner = [rectArray(1.25, 1.25, 3.75, 2.75)]
    const hf = sim([
      { kind: 'coregroove', depth: D, radius: R, closed: true, contours: inner },
      { kind: 'pocket', depth: D, radius: 1 / 32, closed: true, contours: inner },
    ])
    expect(at(hf, 2.5, 2)).toBeCloseTo(D, 2)
    expect(at(hf, 1.1, 2)).toBeLessThan(D)
    expect(at(hf, 1.1, 2)).toBeGreaterThan(0)
  })

  it('a floor shallower than the radius only cuts the part of the arc below the surface', () => {
    const R = 0.25, D = 0.1
    const run = Math.sqrt(R * R - (R - D) ** 2)
    const inner = [rectArray(1 + run, 1 + run, 4 - run, 3 - run)]
    const hf = sim([
      { kind: 'coregroove', depth: D, radius: R, closed: true, contours: inner },
      { kind: 'pocket', depth: D, radius: 1 / 32, closed: true, contours: inner },
    ])
    expect(at(hf, 0.97, 2)).toBe(0)
    expect(at(hf, 1 + run + 0.3, 2)).toBeCloseTo(D, 2)
    expect(at(hf, 1.02, 2)).toBeLessThan(0.03)
  })

  it('the part is whatever an exterior through-cut encloses', () => {
    const hf = sim([{ kind: 'exterior', depth: 1, radius: 0.125, closed: true, contours: [rectArray(1, 1, 4, 3)] }])
    expect(hf.part).not.toBeNull()
  })
})
