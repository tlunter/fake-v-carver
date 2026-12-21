import { describe, expect, it } from 'vitest'
import { allowedStyles, effectivePaths, layerStyle, layersFromConverted, migrateLegacy, paintOverrides, vcarvedIds } from '../src/lib/layerSettings'
import type { LegacyLayerFields } from '../src/lib/layerSettings'
import type { ImportedInfo } from '../src/lib/convertedFile'
import type { SvgPathInfo } from '../src/lib/svgParser'
import { normalizeStored } from '../src/lib/depthStorage'

const P = (id: string, cutType: SvgPathInfo['cutType'], isClosed = true, vcarveIdx = 0): SvgPathInfo => ({ id, vcarveIdx, tag: 'path', isClosed, dString: '', cutType })
const emptyLegacy = (over: Partial<LegacyLayerFields> = {}): LegacyLayerFields => ({
  depths: {}, offsets: {}, floorDepths: {}, selection: null, vbitOverrides: {}, flatBitOverrides: {}, cutTypes: {}, ...over,
})

describe('which styles a layer can use', () => {
  it('pockets: straight, v-carve and rounded', () => expect(allowedStyles('pocket', true)).toEqual(['straight', 'vcarve', 'rounded']))
  it('on-line: straight and v-carve', () => expect(allowedStyles('online', true)).toEqual(['straight', 'vcarve']))
  it('exterior, interior and open paths: straight only', () => {
    expect(allowedStyles('exterior', true)).toEqual(['straight'])
    expect(allowedStyles('interior', true)).toEqual(['straight'])
    expect(allowedStyles('online', false)).toEqual(['straight'])
  })
})

describe('layerStyle', () => {
  it('closed on-line layers are v-carved by default, nothing else is', () => {
    expect(layerStyle(P('a', 'online'))).toBe('vcarve')
    expect(layerStyle(P('a', 'pocket'))).toBe('straight')
    expect(layerStyle(P('a', 'exterior'))).toBe('straight')
    expect(layerStyle(P('a', 'online', false))).toBe('straight')
  })
  it('honours a chosen style when the type allows it', () => {
    expect(layerStyle(P('a', 'pocket'), { style: 'rounded' })).toBe('rounded')
    expect(layerStyle(P('a', 'online'), { style: 'straight' })).toBe('straight')
  })
  it('falls back when the type does not allow the chosen style', () => {
    expect(layerStyle(P('a', 'exterior'), { style: 'vcarve' })).toBe('straight')
    expect(layerStyle(P('a', 'online'), { style: 'rounded' })).toBe('vcarve')
  })
  it('uses the changed cut type, not the SVG one', () => {
    expect(layerStyle(P('a', 'exterior'), { cutType: 'pocket', style: 'rounded' })).toBe('rounded')
    expect(layerStyle(P('a', 'pocket'), { cutType: 'exterior', style: 'rounded' })).toBe('straight')
  })
  it('a chosen style is remembered across a type change that disallows it', () => {
    const p = P('a', 'pocket')
    const s = { style: 'rounded' as const, cutType: 'exterior' as const }
    expect(layerStyle(p, s)).toBe('straight')
    expect(layerStyle(p, { ...s, cutType: 'pocket' })).toBe('rounded')
  })
})

describe('derived views', () => {
  const raw = [P('a', 'exterior', true, 0), P('b', 'pocket', true, 1), P('c', 'online', true, 2)]
  const layers = { a: { cutType: 'pocket' as const }, b: { style: 'vcarve' as const } }
  it('applies changed cut types', () => expect(effectivePaths(raw, layers).map(p => p.cutType)).toEqual(['pocket', 'pocket', 'online']))
  it('lists the v-carved layers (including the on-line default)', () => {
    expect([...vcarvedIds(effectivePaths(raw, layers), layers)].sort()).toEqual(['b', 'c'])
  })
  it('lists only changed types for repainting, by element index', () => {
    expect([...paintOverrides(raw, layers)]).toEqual([[0, 'pocket']])
  })
})

describe('migrating what older versions stored', () => {
  const paths = [P('ext', 'exterior'), P('pock', 'pocket'), P('line', 'online'), P('open', 'online', false)]
  const noCore = () => false

  it('no stored selection: keeps on-line v-carve by default and carries depths across', () => {
    const out = migrateLegacy(emptyLegacy({ depths: { ext: '0.75' }, offsets: { line: '0.05' }, floorDepths: { line: '0.3' } }), paths, noCore)
    expect(out.ext).toEqual({ depth: '0.75' })
    expect(out.line).toEqual({ offset: '0.05', floorDepth: '0.3' })
    expect(layerStyle(paths[2], out.line)).toBe('vcarve')
  })
  it('an explicit selection becomes explicit styles, so an unselected on-line layer stays straight', () => {
    const out = migrateLegacy(emptyLegacy({ selection: ['pock'] }), paths, noCore)
    expect(out.pock.style).toBe('vcarve')
    expect(out.line.style).toBe('straight')
    expect(layerStyle(paths[2], out.line)).toBe('straight')
  })
  it('exterior and interior layers that were v-carved are no longer', () => {
    const out = migrateLegacy(emptyLegacy({ selection: ['ext', 'pock'] }), paths, noCore)
    expect(out.ext.style).toBe('straight')
  })
  it('a core box bit stored as a flat override becomes a rounded pocket', () => {
    const out = migrateLegacy(emptyLegacy({ flatBitOverrides: { pock: 'cb', ext: 'flat-1-8' }, depths: { pock: '0.3' } }), paths, id => id === 'cb')
    expect(out.pock).toMatchObject({ style: 'rounded', coreBit: 'cb', depth: '0.3' })
    expect(out.ext).toMatchObject({ flatBit: 'flat-1-8' })
    expect(out.ext.coreBit).toBeUndefined()
  })
  it('carries cut type changes and V-bit overrides', () => {
    const out = migrateLegacy(emptyLegacy({ cutTypes: { ext: 'pocket' }, vbitOverrides: { line: 'v-90' } }), paths, noCore)
    expect(out.ext.cutType).toBe('pocket')
    expect(out.line.vbit).toBe('v-90')
  })
  it('ignores layers the file does not have, and empty entries', () => {
    const out = migrateLegacy(emptyLegacy({ depths: { gone: '1' } }), paths, noCore)
    expect(out.gone).toBeUndefined()
    expect(out.ext).toBeUndefined()
  })
})

describe('reading stored data', () => {
  it('new-format data has no legacy part', () => {
    const s = normalizeStored({ layers: { a: { style: 'vcarve', depth: '0.2', junk: 1 } }, unit: 'mm' })
    expect(s.legacy).toBeNull()
    expect(s.layers.a).toEqual({ style: 'vcarve', depth: '0.2' })
  })
  it('old-format data is kept as legacy for conversion', () => {
    const s = normalizeStored({ depths: { a: '1' }, selection: ['a'], flatBitOverrides: { a: 'x' } })
    expect(s.layers).toEqual({})
    expect(s.legacy?.selection).toEqual(['a'])
    expect(s.legacy?.depths).toEqual({ a: '1' })
  })
  it('empty data has neither', () => {
    const s = normalizeStored({})
    expect(s.legacy).toBeNull()
    expect(s.layers).toEqual({})
  })
  it('drops invalid styles and types', () => {
    expect(normalizeStored({ layers: { a: { style: 'wild', cutType: 'nope', depth: 5 } } }).layers.a).toEqual({})
  })
})

describe('layers from a converted file', () => {
  const paths = [P('src', 'pocket'), P('core', 'pocket'), P('plain', 'exterior'), P('line', 'online')]
  const imported: ImportedInfo = {
    config: { version: 1, unit: 'in', dpi: 72, passes: 4, thickness: 0.75, defaultVBit: { angle: 60, diameter: 0.25, maxDepth: 1.5 }, layers: {
      src: { selected: true, offset: '0.05', floorDepth: '0.3' },
      core: { depth: '0.3', coreBox: true, flat: { diameter: 0.5, maxDepth: 0.5 } },
      plain: { depth: '0.75' },
    } },
    sourceIds: ['src', 'core'],
    passes: 4,
    depthAttrs: {},
    legacy: false,
  }
  const out = layersFromConverted(paths, imported, 'in', { vbitOverrides: {}, flatOverrides: { core: 'cb' } })
  it('restores v-carved layers with their offset and floor depth', () => {
    expect(out.src).toMatchObject({ style: 'vcarve', offset: '0.05', floorDepth: '0.3' })
  })
  it('restores a rounded pocket as rounded, not v-carved, even though it was a guide', () => {
    expect(out.core).toMatchObject({ style: 'rounded', coreBit: 'cb', depth: '0.3' })
  })
  it('other layers are explicitly straight, so an on-line layer is not auto-carved', () => {
    expect(out.plain).toMatchObject({ style: 'straight', depth: '0.75' })
    expect(out.line?.style).toBe('straight')
  })
  it('reads depths off the paths for files with no embedded config', () => {
    const legacy: ImportedInfo = { config: null, sourceIds: [], passes: null, depthAttrs: { plain: '6.35mm' }, legacy: true }
    expect(layersFromConverted(paths, legacy, 'in', null).plain.depth).toBe('0.25')
  })
})
