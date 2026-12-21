import { describe, expect, it } from 'vitest'
import { DEFAULT_TOOLING } from '../src/lib/bits'
import type { CoreBoxBit, Tooling, VBit } from '../src/lib/bits'
import { computeStatuses, exportConfig, exportDepthAttrs, guidePaths, layerWarnings, resolveStyles } from '../src/lib/layerModel'
import type { LayerMap } from '../src/lib/layerSettings'
import type { GeneratedRing } from '../src/lib/svgExporter'
import type { SvgPathInfo } from '../src/lib/svgParser'

const P = (id: string, cutType: SvgPathInfo['cutType'], isClosed = true): SvgPathInfo => ({ id, vcarveIdx: 0, tag: 'path', isClosed, dString: '', cutType })
const core: CoreBoxBit = { id: 'cb', kind: 'corebox', diameter: 0.5, maxDepth: 0.5 }
const withCore: Tooling = { ...DEFAULT_TOOLING, bits: [...DEFAULT_TOOLING.bits, core] }
const vbit = DEFAULT_TOOLING.bits.find((b): b is VBit => b.kind === 'v')!
const ring = (sourceId: string, extra: Partial<GeneratedRing> = {}): GeneratedRing => ({
  d: 'M0 0', sourceId, passInfo: { passNumber: 1, insetPx: 1, depth: 0.2, depthLabel: '', cutDepthAttr: '' }, ...extra,
})

describe('resolveStyles', () => {
  const paths = [P('pocket', 'pocket'), P('ext', 'exterior')]
  const layers: LayerMap = { pocket: { style: 'rounded', coreBit: 'cb' } }
  it('keeps rounded when a core box bit exists', () => expect(resolveStyles(paths, layers, withCore).get('pocket')).toBe('rounded'))
  it('falls back to straight when the library has no core box bit', () => expect(resolveStyles(paths, layers, DEFAULT_TOOLING).get('pocket')).toBe('straight'))
})

describe('computeStatuses', () => {
  const base = { tooling: withCore, defaultVBitId: null, unit: 'in' as const, ringDepths: new Map() }
  it('straight layers need a depth, then get a flat bit', () => {
    const paths = [P('a', 'pocket')]
    const run = (layers: LayerMap) => computeStatuses({ ...base, paths, layers, styles: resolveStyles(paths, layers, withCore) }).get('a')!
    expect(run({}).state).toBe('needs-depth')
    expect(run({ a: { depth: '0.5' } }).state).toBe('ok')
  })
  it('a chosen flat bit is used for a straight cut', () => {
    const paths = [P('a', 'pocket')]
    const layers: LayerMap = { a: { depth: '0.2', flatBit: 'flat-1-4' } }
    const s = computeStatuses({ ...base, paths, layers, styles: resolveStyles(paths, layers, withCore) }).get('a')!
    expect(s.state === 'ok' && s.bit.diameter).toBe(0.25)
  })
  it('rounded layers use their core box bit, or the first one if theirs was deleted', () => {
    const paths = [P('a', 'pocket')]
    for (const coreBit of ['cb', 'gone']) {
      const layers: LayerMap = { a: { style: 'rounded', coreBit, depth: '0.3' } }
      const s = computeStatuses({ ...base, paths, layers, styles: resolveStyles(paths, layers, withCore) }).get('a')!
      expect(s.state === 'corebox' && s.bit.id).toBe('cb')
    }
  })
  it('v-carved layers use their V-bit override', () => {
    const paths = [P('a', 'pocket')]
    const tooling: Tooling = { ...withCore, bits: [...withCore.bits, { id: 'v90', kind: 'v', angle: 90, diameter: 0.5, maxDepth: 1 }] }
    const layers: LayerMap = { a: { style: 'vcarve', vbit: 'v90' } }
    const s = computeStatuses({ ...base, tooling, paths, layers, styles: resolveStyles(paths, layers, tooling) }).get('a')!
    expect(s.state === 'vcarved' && s.bit.angle).toBe(90)
  })
})

describe('layerWarnings', () => {
  const paths = [P('v', 'pocket'), P('r', 'pocket')]
  const statuses = new Map<string, ReturnType<typeof computeStatuses> extends Map<string, infer S> ? S : never>([
    ['v', { state: 'vcarved', bit: vbit, depthRange: null, issue: null }],
    ['r', { state: 'corebox', bit: core, depth: 0.3, clamped: false }],
  ])
  const run = (over: Partial<Parameters<typeof layerWarnings>[0]>) => layerWarnings({
    paths, layers: {}, statuses, rings: [], ringedBeforeLimit: new Set(), vcarveReady: true, roundedReady: true, ...over,
  })

  it('says nothing while results are still being computed', () => {
    expect(run({ vcarveReady: false, roundedReady: false }).size).toBe(0)
  })
  it('says nothing when the layer has passes', () => {
    expect(run({ rings: [ring('v'), ring('r')] }).size).toBe(0)
  })
  it('explains a floor depth that is not deeper than the offset', () => {
    expect(run({ layers: { v: { offset: '0.2', floorDepth: '0.1' } } }).get('v')).toMatch(/Floor depth must be deeper/)
  })
  it('explains passes dropped by the stock or bit limit', () => {
    expect(run({ ringedBeforeLimit: new Set(['v']) }).get('v')).toMatch(/deeper than the bit or stock/)
  })
  it('explains a layer too small to carve', () => {
    expect(run({}).get('v')).toMatch(/Too small/)
  })
  it('explains a rounded edge that does not fit', () => {
    expect(run({}).get('r')).toMatch(/Too narrow/)
  })
  it('a pocket-only ring does not count as passes', () => {
    expect(run({ rings: [ring('v', { pocket: true })] }).get('v')).toBeDefined()
  })
})

describe('export', () => {
  const paths = [P('v', 'pocket'), P('r', 'pocket'), P('s', 'exterior'), P('open', 'online', false)]
  const layers: LayerMap = {
    v: { style: 'vcarve', offset: '0.05', floorDepth: '0.3', vbit: 'v-60', depth: '9' },
    r: { style: 'rounded', coreBit: 'cb', depth: '0.3' },
    s: { depth: '0.75', flatBit: 'flat-1-4' },
    open: { depth: '0.1' },
  }
  const styles = resolveStyles(paths, layers, withCore)
  const statuses = computeStatuses({ paths, layers, styles, tooling: withCore, defaultVBitId: null, unit: 'in', ringDepths: new Map() })

  it('guides are the layers cut with generated passes', () => {
    expect(guidePaths(paths, styles).map(p => p.id)).toEqual(['v', 'r'])
  })
  it('only layers cut as drawn get a cut depth attribute', () => {
    expect([...exportDepthAttrs(paths, layers, styles, 'in')]).toEqual([['s', '0.75in'], ['open', '0.1in']])
  })
  it('the config records each layer the way it is cut', () => {
    const cfg = exportConfig({ paths, layers, styles, statuses, tooling: withCore, defaultVBit: vbit, unit: 'in', dpi: 72, passes: 4 })
    expect(cfg.layers.v).toMatchObject({ selected: true, offset: '0.05', floorDepth: '0.3' })
    expect(cfg.layers.v.depth).toBeUndefined()
    expect(cfg.layers.r).toMatchObject({ coreBox: true, depth: '0.3', flat: { diameter: 0.5 } })
    expect(cfg.layers.s).toMatchObject({ depth: '0.75', flat: { diameter: 0.25 } })
    expect(cfg.layers.open).toEqual({ depth: '0.1' })
    expect(cfg.thickness).toBe(0.75)
  })
})
