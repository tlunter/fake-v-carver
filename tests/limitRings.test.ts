import { describe, expect, it } from 'vitest'
import { limitRings } from '../src/lib/limitRings'
import type { GeneratedRing } from '../src/lib/svgExporter'

const ring = (sourceId: string, pass: number, depth: number, extra: Partial<GeneratedRing> = {}): GeneratedRing => ({
  d: `M${pass} 0`, sourceId, passInfo: { passNumber: pass, insetPx: pass, depth, depthLabel: '', cutDepthAttr: '' }, ...extra,
})

describe('limitRings', () => {
  it('leaves rings alone when they all fit', () => {
    const rings = [ring('a', 1, 0.2), ring('a', 2, 0.4)]
    expect(limitRings(rings, () => 0.75, 'in')).toBe(rings)
  })
  it('drops rings past the limit and pockets the last one that fits', () => {
    const out = limitRings([ring('a', 1, 0.2), ring('a', 2, 0.4), ring('a', 3, 0.6), ring('a', 4, 0.8)], () => 0.75, 'in')
    expect(out.filter(r => !r.pocket).map(r => r.passInfo.passNumber)).toEqual([1, 2, 3])
    const pockets = out.filter(r => r.pocket)
    expect(pockets).toHaveLength(1)
    expect(pockets[0].passInfo.depth).toBe(0.6)
  })
  it('limits each layer by its own bit', () => {
    const out = limitRings([ring('a', 1, 0.5), ring('b', 1, 0.5), ring('b', 2, 1.0)], id => (id === 'a' ? 0.4 : 0.75), 'in')
    expect(out.filter(r => r.sourceId === 'a')).toHaveLength(0)
    expect(out.filter(r => r.sourceId === 'b' && !r.pocket)).toHaveLength(1)
  })
  it('converts millimetres to inches before comparing', () => {
    const out = limitRings([ring('a', 1, 10), ring('a', 2, 25.4)], () => 0.5, 'mm')
    expect(out.filter(r => !r.pocket).map(r => r.passInfo.passNumber)).toEqual([1])
  })
  it('does not duplicate a pocket that a floor depth already made', () => {
    const rings = [ring('a', 1, 0.3), ring('a', 2, 0.6, { pocket: true }), ring('a', 3, 0.9), ring('b', 1, 1.0)]
    const out = limitRings(rings, () => 0.75, 'in')
    expect(out.filter(r => r.sourceId === 'a' && r.pocket)).toHaveLength(1)
  })
})
