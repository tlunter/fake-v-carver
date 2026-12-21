/**
 * Everything the user chooses for one layer, in one place.
 *
 * A layer is cut one of three ways (its style):
 *  - straight: as its Shaper cut type says, with a flat bit (or a V-bit along an on-line path)
 *  - vcarve:   chamfered V-bit passes that step in to the middle, or down to a floor depth
 *  - rounded:  a pocket with a core box bit rounding its edge and a flat floor inside
 *
 * Which styles a layer may use follows from its cut type, so the style actually in effect is derived
 * (see layerStyle) rather than stored as the user last left it.
 */

import type { ImportedInfo } from './convertedFile'
import { parseDepthAttr } from './convertedFile'
import type { CutType, SvgPathInfo } from './svgParser'
import { AUTO_SELECTED_CUT_TYPES, VCARVABLE_CUT_TYPES } from './svgParser'
import type { Unit } from './vcarve'

export type LayerStyle = 'straight' | 'vcarve' | 'rounded'

export interface LayerSettings {
  /** Cut type the user switched the layer to; absent means the SVG's own colors decide */
  cutType?: CutType
  /** Chosen style; absent means the default for the layer's cut type */
  style?: LayerStyle
  /** Straight: cut depth. Rounded: floor depth. In the display unit, as typed. */
  depth?: string
  /** V-carve: depth added to every pass */
  offset?: string
  /** V-carve: depth of the flat floor the carve stops at, and clears the middle to */
  floorDepth?: string
  /** V-bit override (id); absent means the project default */
  vbit?: string
  /** Flat bit override (id) for a straight cut; absent means the smallest that reaches */
  flatBit?: string
  /** Core box bit (id) for a rounded edge */
  coreBit?: string
}

export type LayerMap = Record<string, LayerSettings>

/** Per-layer fields saved by versions before LayerSettings existed. */
export interface LegacyLayerFields {
  depths: Record<string, string>
  offsets: Record<string, string>
  floorDepths: Record<string, string>
  /** V-carved layer ids, or null if the user never chose (on-line layers were then V-carved by default) */
  selection: string[] | null
  vbitOverrides: Record<string, string>
  /** Held a flat bit id, or a core box bit id for a rounded pocket */
  flatBitOverrides: Record<string, string>
  cutTypes: Record<string, string>
}

/** The cut type in effect for a layer: the user's choice for closed layers, else what the SVG says. */
export function layerType(path: SvgPathInfo, settings?: LayerSettings): CutType {
  return path.isClosed && settings?.cutType ? settings.cutType : path.cutType
}

/** The styles a layer can use. Open paths and exterior/interior outlines can only be cut straight. */
export function allowedStyles(type: CutType, closed: boolean): LayerStyle[] {
  if (!closed) return ['straight']
  if (type === 'pocket') return ['straight', 'vcarve', 'rounded']
  if (VCARVABLE_CUT_TYPES.has(type)) return ['straight', 'vcarve']
  return ['straight']
}

export function defaultStyle(type: CutType, closed: boolean): LayerStyle {
  return closed && AUTO_SELECTED_CUT_TYPES.has(type) ? 'vcarve' : 'straight'
}

/** The style in effect: the chosen one if the layer's cut type allows it, else the default. */
export function layerStyle(path: SvgPathInfo, settings?: LayerSettings): LayerStyle {
  const type = layerType(path, settings)
  const allowed = allowedStyles(type, path.isClosed)
  const wanted = settings?.style ?? defaultStyle(type, path.isClosed)
  if (allowed.includes(wanted)) return wanted
  const fallback = defaultStyle(type, path.isClosed)
  return allowed.includes(fallback) ? fallback : 'straight'
}

/** The paths with any changed cut types applied. */
export function effectivePaths(raw: SvgPathInfo[], layers: LayerMap): SvgPathInfo[] {
  return raw.map(p => {
    const type = layerType(p, layers[p.id])
    return type === p.cutType ? p : { ...p, cutType: type }
  })
}

/** Ids of the layers being V-carved. `paths` must already have their cut types applied. */
export function vcarvedIds(paths: SvgPathInfo[], layers: LayerMap): Set<string> {
  const ids = new Set<string>()
  for (const p of paths) if (p.isClosed && layerStyle(p, layers[p.id]) === 'vcarve') ids.add(p.id)
  return ids
}

/** Layers whose cut type was changed, keyed by the stamped element index, for repainting the SVG. */
export function paintOverrides(raw: SvgPathInfo[], layers: LayerMap): Map<number, CutType> {
  const out = new Map<number, CutType>()
  for (const p of raw) {
    const type = layerType(p, layers[p.id])
    if (type !== p.cutType) out.set(p.vcarveIdx, type)
  }
  return out
}

function nonEmpty(s: LayerSettings): boolean {
  return Object.values(s).some(v => v !== undefined && v !== '')
}

/** Drop empty strings and undefined so stored settings stay small. */
export function compactLayer(s: LayerSettings): LayerSettings {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(s)) if (v !== undefined && v !== '') out[k] = v
  return out as LayerSettings
}

/** Turn what older versions stored (separate maps and a selection list) into per-layer settings. */
export function migrateLegacy(
  legacy: LegacyLayerFields,
  paths: SvgPathInfo[],
  isCoreBit: (bitId: string) => boolean
): LayerMap {
  const out: LayerMap = {}
  for (const p of paths) {
    const s: LayerSettings = {
      depth: legacy.depths[p.id],
      offset: legacy.offsets[p.id],
      floorDepth: legacy.floorDepths[p.id],
      vbit: legacy.vbitOverrides[p.id],
    }
    const flat = legacy.flatBitOverrides[p.id]
    if (flat) {
      if (isCoreBit(flat)) s.coreBit = flat
      else s.flatBit = flat
    }
    if (p.isClosed && legacy.cutTypes[p.id]) s.cutType = legacy.cutTypes[p.id] as CutType
    const type = layerType(p, s)
    const canCarve = p.isClosed && VCARVABLE_CUT_TYPES.has(type)
    if (legacy.selection !== null) {
      // The user had made explicit choices: unselected layers were not V-carved, whatever their type
      s.style = canCarve && legacy.selection.includes(p.id) ? 'vcarve' : s.coreBit && type === 'pocket' ? 'rounded' : 'straight'
    } else if (s.coreBit && type === 'pocket') {
      s.style = 'rounded'
    }
    const compact = compactLayer(s)
    if (nonEmpty(compact)) out[p.id] = compact
  }
  return out
}

/**
 * Per-layer settings for a file that was already converted by this tool, from what it recorded: the
 * embedded config, plus the cut depths read off the paths for files that predate it. The file's own colors
 * are the cut types, so no overrides are carried over.
 */
export function layersFromConverted(
  paths: SvgPathInfo[],
  imported: ImportedInfo,
  unit: Unit,
  resolved: { vbitOverrides: Record<string, string>; flatOverrides: Record<string, string> } | null
): LayerMap {
  const cfg = imported.config
  const carved = new Set(imported.sourceIds)
  const out: LayerMap = {}
  for (const p of paths) {
    const layer = cfg?.layers[p.id]
    const s: LayerSettings = { offset: layer?.offset, floorDepth: layer?.floorDepth, vbit: resolved?.vbitOverrides[p.id] }
    if (layer?.depth) s.depth = layer.depth
    else if (imported.depthAttrs[p.id]) {
      const parsed = parseDepthAttr(imported.depthAttrs[p.id], unit)
      if (parsed) s.depth = String(parsed.value)
    }
    const bit = resolved?.flatOverrides[p.id]
    if (layer?.coreBox && bit) {
      s.coreBit = bit
      s.style = 'rounded'
    } else {
      if (bit) s.flatBit = bit
      s.style = p.isClosed && carved.has(p.id) && VCARVABLE_CUT_TYPES.has(p.cutType) ? 'vcarve' : 'straight'
    }
    const compact = compactLayer(s)
    if (nonEmpty(compact)) out[p.id] = compact
  }
  return out
}

/** Keep only entries for ids that exist in the file. */
export function pickKnownLayers(layers: LayerMap, ids: Set<string>): LayerMap {
  return Object.fromEntries(Object.entries(layers).filter(([id]) => ids.has(id)))
}
