import { describe, expect, it } from 'vitest'
import { buildCutPlan } from '../src/lib/cutPlan'
import type { CutPlanInputs } from '../src/lib/cutPlan'
import { DEFAULT_TOOLING, getCutStatus } from '../src/lib/bits'
import type { CoreBoxBit, CutStatus, VBit } from '../src/lib/bits'
import type { GeneratedRing } from '../src/lib/svgExporter'
import type { SvgPathInfo } from '../src/lib/svgParser'
import { rectPoints } from './helpers'

const vbit = DEFAULT_TOOLING.bits.find((b): b is VBit => b.kind === 'v')!
const core: CoreBoxBit = { id: 'cb', kind: 'corebox', diameter: 0.5, maxDepth: 0.5 }
const PPI = 72
const path = (id: string, cutType: SvgPathInfo['cutType'] = 'pocket'): SvgPathInfo => ({ id, vcarveIdx: 0, tag: 'path', isClosed: true, dString: '', cutType })
const ring = (sourceId: string, pass: number, depth: number, extra: Partial<GeneratedRing> = {}): GeneratedRing => ({
  d: 'M72 72 L144 72 L144 144 L72 144 Z', sourceId, passInfo: { passNumber: pass, insetPx: 1, depth, depthLabel: '', cutDepthAttr: '' }, ...extra,
})

function inputs(over: Partial<CutPlanInputs>): CutPlanInputs {
  return {
    paths: [], rings: [], statuses: new Map(), thickness: 0.75, unit: 'in', pxPerInch: PPI, widthPx: 288, heightPx: 216,
    vbitFor: () => vbit, pocketRadius: 1 / 32, getContours: async () => [rectPoints(0, 0, 288, 216)], ...over,
  }
}

describe('buildCutPlan', () => {
  it('turns v-carve rings into V-groove ops and pocket rings into pockets', async () => {
    const { plan } = await buildCutPlan(inputs({
      paths: [path('a')],
      statuses: new Map<string, CutStatus>([['a', { state: 'vcarved', bit: vbit, depthRange: null, issue: null }]]),
      rings: [ring('a', 1, 0.2), ring('a', 2, 0.4), ring('a', 2, 0.4, { pocket: true })],
    }))
    expect(plan.ops.map(o => o.kind).sort()).toEqual(['pocket', 'vgroove', 'vgroove'])
    expect(plan.ops.find(o => o.kind === 'pocket')!.radius).toBeCloseTo(1 / 32)
  })

  it('turns a rounded layer into a core box groove and a pocket, not a flat pocket on the outline', async () => {
    const p = path('r')
    const status = getCutStatus(p, false, '0.3', 'in', DEFAULT_TOOLING, vbit, { coreBox: core })
    const { plan } = await buildCutPlan(inputs({
      paths: [p],
      statuses: new Map([['r', status]]),
      rings: [ring('r', 1, 0.3, { coreBox: true }), ring('r', 2, 0.3, { pocket: true })],
    }))
    expect(plan.ops.map(o => o.kind).sort()).toEqual(['coregroove', 'pocket'])
    expect(plan.ops.find(o => o.kind === 'coregroove')!.radius).toBeCloseTo(0.25)
  })

  it('cuts a plain layer with its resolved flat bit', async () => {
    const p = path('s')
    const status = getCutStatus(p, false, '0.2', 'in', DEFAULT_TOOLING, vbit)
    const { plan, skippedIds } = await buildCutPlan(inputs({ paths: [p], statuses: new Map([['s', status]]) }))
    expect(plan.ops).toHaveLength(1)
    expect(plan.ops[0].kind).toBe('pocket')
    expect(plan.ops[0].depth).toBeCloseTo(0.2)
    expect(skippedIds.size).toBe(0)
  })

  it('skips layers with no usable depth', async () => {
    const p = path('n')
    const { plan, skippedIds } = await buildCutPlan(inputs({ paths: [p], statuses: new Map([['n', getCutStatus(p, false, '', 'in', DEFAULT_TOOLING, vbit)]]) }))
    expect(plan.ops).toHaveLength(0)
    expect(skippedIds.has('n')).toBe(true)
  })

  it('converts millimetre ring depths to inches', async () => {
    const { plan } = await buildCutPlan(inputs({
      unit: 'mm', pxPerInch: PPI, paths: [path('a')],
      statuses: new Map<string, CutStatus>([['a', { state: 'vcarved', bit: vbit, depthRange: null, issue: null }]]),
      rings: [ring('a', 1, 6.35)],
    }))
    expect(plan.ops[0].depth).toBeCloseTo(0.25)
  })
})
