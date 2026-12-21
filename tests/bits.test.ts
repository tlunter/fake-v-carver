import { describe, expect, it } from 'vitest'
import { coreBoxRun, getCutStatus, DEFAULT_TOOLING, smallestFlatDiameter, largestFlatDiameter } from '../src/lib/bits'
import type { CoreBoxBit, VBit } from '../src/lib/bits'
import type { SvgPathInfo } from '../src/lib/svgParser'

const path = (over: Partial<SvgPathInfo> = {}): SvgPathInfo => ({ id: 'p', vcarveIdx: 0, tag: 'path', isClosed: true, dString: '', cutType: 'pocket', ...over })
const vbit = DEFAULT_TOOLING.bits.find((b): b is VBit => b.kind === 'v')!
const core: CoreBoxBit = { id: 'cb', kind: 'corebox', diameter: 0.5, maxDepth: 0.5 }

describe('coreBoxRun', () => {
  it('is the full radius once the floor is a radius deep', () => {
    expect(coreBoxRun(0.25, 0.25)).toBeCloseTo(0.25)
    expect(coreBoxRun(0.25, 0.6)).toBe(0.25)
  })
  it('is the narrower arc where it meets the surface for shallow floors', () => {
    // circle centre 0.15 above the floor: sqrt(r^2 - 0.15^2)
    expect(coreBoxRun(0.25, 0.1)).toBeCloseTo(Math.sqrt(0.25 ** 2 - 0.15 ** 2))
  })
})

describe('bit catalog helpers', () => {
  it('finds the smallest and largest flat bit', () => {
    expect(smallestFlatDiameter(DEFAULT_TOOLING.bits)).toBeCloseTo(1 / 16)
    expect(largestFlatDiameter(DEFAULT_TOOLING.bits)).toBeCloseTo(1 / 4)
  })
})

describe('getCutStatus', () => {
  const tooling = DEFAULT_TOOLING
  it('needs a depth for a straight cut', () => {
    expect(getCutStatus(path(), false, '', 'in', tooling, vbit).state).toBe('needs-depth')
  })
  it('picks the smallest flat bit that reaches the depth', () => {
    const shallow = getCutStatus(path(), false, '0.25', 'in', tooling, vbit)
    expect(shallow.state === 'ok' && shallow.bit.diameter).toBeCloseTo(1 / 16) // reaches 3/8 in
    const deep = getCutStatus(path(), false, '0.5', 'in', tooling, vbit)
    expect(deep.state === 'ok' && deep.bit.diameter).toBeCloseTo(1 / 8)
  })
  it('clamps to the stock thickness', () => {
    const s = getCutStatus(path(), false, '5', 'in', tooling, vbit)
    expect(s.state === 'ok' && s.clamped && s.depth).toBe(tooling.thickness)
  })
  it('reads depth in millimetres', () => {
    const s = getCutStatus(path(), false, '6.35', 'mm', tooling, vbit)
    expect(s.state === 'ok' && s.depth).toBeCloseTo(0.25)
  })
  it('selected closed layers are v-carved', () => {
    expect(getCutStatus(path(), true, '', 'in', tooling, vbit).state).toBe('vcarved')
  })
  it('rounded pockets use the core box bit, and only when it can reach', () => {
    expect(getCutStatus(path(), false, '0.3', 'in', tooling, vbit, { coreBox: core }).state).toBe('corebox')
    expect(getCutStatus(path(), false, '0.6', 'in', tooling, vbit, { coreBox: core }).state).toBe('no-bit')
  })
  it('ignores a core box bit on a layer that is not a pocket', () => {
    expect(getCutStatus(path({ cutType: 'exterior' }), false, '0.3', 'in', tooling, vbit, { coreBox: core }).state).toBe('ok')
  })
})
