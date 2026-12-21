/**
 * What a converted (exported) SVG carries so it can be loaded back into the tool: a JSON config blob in
 * a <metadata> element, plus the original paint of every v-carved source on a data attribute.
 * Files exported before this existed are still recognised from their generated ring group.
 */

import type { Bit, CoreBoxBit, FlatBit, Tooling, VBit } from './bits'
import { newBitId } from './bits'
import type { Unit } from './vcarve'

export const CONFIG_ELEMENT_ID = 'fvc-config'
/** Attribute on a v-carved source element holding its original {fill, stroke, style} as JSON */
export const ORIGINAL_PAINT_ATTR = 'data-fvc-orig'
export const RINGS_GROUP_ID = 'shaper-vcarve-passes'

export interface BitSpec {
  angle?: number
  diameter: number
  maxDepth: number
}

export interface ExportLayerConfig {
  /** Layer was v-carved */
  selected?: boolean
  /** Cut depth in the config's unit (non-v-carved layers) */
  depth?: string
  /** Depth offset in the config's unit (v-carved layers) */
  offset?: string
  /** Floor depth in the config's unit (v-carved layers): the carve stops there and the middle is cleared flat */
  floorDepth?: string
  vbit?: BitSpec
  flat?: BitSpec
  /** A pocket with a rounded edge: `flat` is then its core box bit */
  coreBox?: boolean
}

export interface ExportConfig {
  version: 1
  unit: Unit
  dpi: number
  passes: number
  /** Stock thickness, inches */
  thickness: number
  defaultVBit: BitSpec
  layers: Record<string, ExportLayerConfig>
}

/** What parseSvg found when given an already-converted file. */
export interface ImportedInfo {
  config: ExportConfig | null
  /** Ids of the layers that were v-carved */
  sourceIds: string[]
  /** Pass count read from the ring group, for files that predate the embedded config */
  passes: number | null
  /** shaper:cutDepth values found on non-ring elements, e.g. "0.25in" */
  depthAttrs: Record<string, string>
  /** True when there is no embedded config (an older export) */
  legacy: boolean
}

export function bitSpec(bit: Bit): BitSpec {
  return bit.kind === 'v'
    ? { angle: bit.angle, diameter: bit.diameter, maxDepth: bit.maxDepth }
    : { diameter: bit.diameter, maxDepth: bit.maxDepth }
}

/** Parse "0.25in" / "6mm" into a number in the target unit. */
export function parseDepthAttr(raw: string, target: Unit): { value: number; unit: Unit } | null {
  const m = raw.trim().match(/^(-?[0-9]*\.?[0-9]+)\s*(mm|in)?$/i)
  if (!m) return null
  const n = parseFloat(m[1])
  if (!(n > 0)) return null
  const from: Unit = (m[2]?.toLowerCase() as Unit | undefined) ?? target
  const value = from === target ? n : from === 'in' ? n * 25.4 : n / 25.4
  return { value: parseFloat(value.toFixed(5)), unit: from }
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-4

/**
 * Match the config's bits against the library, adding V-bits that are missing so the same cuts can be
 * reproduced. Core box bits are added the same way. Flat bits are matched but never added.
 */
export function resolveImportedBits(
  tooling: Tooling,
  cfg: ExportConfig
): {
  tooling: Tooling
  defaultVBitId: string
  vbitOverrides: Record<string, string>
  flatOverrides: Record<string, string>
} {
  let bits = tooling.bits
  const findV = (spec: BitSpec): VBit | undefined =>
    bits.find((b): b is VBit => b.kind === 'v' && near(b.angle, spec.angle ?? 0) && near(b.diameter, spec.diameter))
  const ensureV = (spec: BitSpec): VBit => {
    const found = findV(spec)
    if (found) return found
    const created: VBit = { id: newBitId(), kind: 'v', angle: spec.angle ?? 60, diameter: spec.diameter, maxDepth: spec.maxDepth }
    bits = [...bits, created]
    return created
  }

  const defaultVBitId = ensureV(cfg.defaultVBit).id
  const vbitOverrides: Record<string, string> = {}
  const flatOverrides: Record<string, string> = {}
  for (const [id, layer] of Object.entries(cfg.layers)) {
    if (layer.vbit) vbitOverrides[id] = ensureV(layer.vbit).id
    if (layer.flat && layer.coreBox) {
      let core = bits.find((b): b is CoreBoxBit => b.kind === 'corebox' && near(b.diameter, layer.flat!.diameter))
      if (!core) {
        core = { id: newBitId(), kind: 'corebox', diameter: layer.flat.diameter, maxDepth: layer.flat.maxDepth }
        bits = [...bits, core]
      }
      flatOverrides[id] = core.id
    } else if (layer.flat) {
      const flat = bits.find((b): b is FlatBit => b.kind === 'flat' && near(b.diameter, layer.flat!.diameter))
      if (flat) flatOverrides[id] = flat.id
    }
  }
  return { tooling: { ...tooling, bits, thickness: cfg.thickness > 0 ? cfg.thickness : tooling.thickness }, defaultVBitId, vbitOverrides, flatOverrides }
}

/** Defensive parse of the embedded JSON. */
export function parseConfig(text: string | null | undefined): ExportConfig | null {
  if (!text) return null
  try {
    const raw = JSON.parse(text)
    if (!raw || raw.version !== 1 || typeof raw.layers !== 'object' || !raw.defaultVBit) return null
    return {
      version: 1,
      unit: raw.unit === 'mm' ? 'mm' : 'in',
      dpi: typeof raw.dpi === 'number' && raw.dpi > 0 ? raw.dpi : 72,
      passes: typeof raw.passes === 'number' && raw.passes >= 1 ? raw.passes : 4,
      thickness: typeof raw.thickness === 'number' && raw.thickness > 0 ? raw.thickness : 0.75,
      defaultVBit: raw.defaultVBit,
      layers: raw.layers,
    }
  } catch {
    return null
  }
}
