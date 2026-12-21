/**
 * What the app derives from the layers' settings: the style each layer is cut with, what will happen to it,
 * why it might not be cut at all, and what the exported file records. All pure, so they can be tested.
 */

import type { Bit, CoreBoxBit, CutStatus, DepthRange, FlatBit, Tooling, VBit } from './bits'
import { getCoreBoxBits, getCutStatus, resolveLayerVBit } from './bits'
import type { ExportConfig, ExportLayerConfig } from './convertedFile'
import { bitSpec } from './convertedFile'
import type { LayerMap, LayerStyle } from './layerSettings'
import { layerStyle } from './layerSettings'
import type { GeneratedRing } from './svgExporter'
import type { SvgPathInfo } from './svgParser'
import type { Unit } from './vcarve'

/** The style each layer is cut with. A rounded edge needs a core box bit in the library, else it is straight. */
export function resolveStyles(paths: SvgPathInfo[], layers: LayerMap, tooling: Tooling): Map<string, LayerStyle> {
  const haveCoreBit = getCoreBoxBits(tooling.bits).length > 0
  const out = new Map<string, LayerStyle>()
  for (const p of paths) {
    const style = layerStyle(p, layers[p.id])
    out.set(p.id, style === 'rounded' && !haveCoreBit ? 'straight' : style)
  }
  return out
}

/** The core box bit a rounded layer uses: its own choice if it still exists, else the first in the library. */
export function layerCoreBit(bits: Bit[], coreBitId: string | undefined): CoreBoxBit | null {
  const all = getCoreBoxBits(bits)
  return all.find(b => b.id === coreBitId) ?? all[0] ?? null
}

export function computeStatuses(args: {
  paths: SvgPathInfo[]
  layers: LayerMap
  styles: Map<string, LayerStyle>
  tooling: Tooling
  defaultVBitId: string | null
  unit: Unit
  /** Depth range of each V-carved layer's generated rings, in inches */
  ringDepths: Map<string, DepthRange>
}): Map<string, CutStatus> {
  const { paths, layers, styles, tooling, defaultVBitId, unit, ringDepths } = args
  const out = new Map<string, CutStatus>()
  for (const p of paths) {
    const s = layers[p.id]
    const style = styles.get(p.id) ?? 'straight'
    const vbit = resolveLayerVBit(tooling.bits, defaultVBitId, s?.vbit)
    const flat = style === 'straight' ? (tooling.bits.find((b): b is FlatBit => b.kind === 'flat' && b.id === s?.flatBit) ?? null) : null
    out.set(
      p.id,
      getCutStatus(p, style === 'vcarve', s?.depth, unit, tooling, vbit, {
        ringDepths: ringDepths.get(p.id) ?? null,
        flatOverride: flat,
        coreBox: style === 'rounded' ? layerCoreBit(tooling.bits, s?.coreBit) : null,
      })
    )
  }
  return out
}

/**
 * Plain-language reasons a layer that was meant to be cut produces nothing. Only layers whose results are
 * settled are reported, so nothing flashes while rings are still being computed.
 */
export function layerWarnings(args: {
  paths: SvgPathInfo[]
  layers: LayerMap
  statuses: Map<string, CutStatus>
  /** The V-carve rings as limited by the stock and bit, plus the rounded-edge passes */
  rings: GeneratedRing[]
  /** Layers that had rings before the depth limit dropped them */
  ringedBeforeLimit: Set<string>
  vcarveReady: boolean
  roundedReady: boolean
}): Map<string, string> {
  const { paths, layers, statuses, rings, ringedBeforeLimit, vcarveReady, roundedReady } = args
  const hasPasses = new Set(rings.filter(r => !r.pocket).map(r => r.sourceId))
  const out = new Map<string, string>()
  for (const p of paths) {
    const status = statuses.get(p.id)
    const s = layers[p.id]
    if (status?.state === 'vcarved' && vcarveReady && !hasPasses.has(p.id)) {
      const floor = parseFloat(s?.floorDepth ?? '')
      const offset = parseFloat(s?.offset ?? '') || 0
      if (floor > 0 && floor <= offset) out.set(p.id, 'Floor depth must be deeper than the depth offset')
      else if (ringedBeforeLimit.has(p.id)) out.set(p.id, 'First pass is deeper than the bit or stock allows')
      else out.set(p.id, 'Too small for the V-bit to carve')
    } else if (status?.state === 'corebox' && roundedReady && !hasPasses.has(p.id)) {
      out.set(p.id, 'Too narrow for this rounded edge')
    }
  }
  return out
}

/** Layers cut with generated passes, whose original outline is exported as a guide. */
export function guidePaths(paths: SvgPathInfo[], styles: Map<string, LayerStyle>): SvgPathInfo[] {
  return paths.filter(p => p.isClosed && (styles.get(p.id) === 'vcarve' || styles.get(p.id) === 'rounded'))
}

/** shaper:cutDepth values for the layers that are cut as drawn, e.g. "0.25in". */
export function exportDepthAttrs(paths: SvgPathInfo[], layers: LayerMap, styles: Map<string, LayerStyle>, unit: Unit): Map<string, string> {
  const out = new Map<string, string>()
  for (const p of paths) {
    const style = styles.get(p.id)
    if (p.isClosed && (style === 'vcarve' || style === 'rounded')) continue
    const n = parseFloat(layers[p.id]?.depth ?? '')
    if (Number.isFinite(n) && n > 0) out.set(p.id, `${n}${unit}`)
  }
  return out
}

/** The settings embedded in an exported file so it can be read back in. */
export function exportConfig(args: {
  paths: SvgPathInfo[]
  layers: LayerMap
  styles: Map<string, LayerStyle>
  statuses: Map<string, CutStatus>
  tooling: Tooling
  defaultVBit: VBit
  unit: Unit
  dpi: number
  passes: number
}): ExportConfig {
  const { paths, layers, styles, statuses, tooling, defaultVBit, unit, dpi, passes } = args
  const config: Record<string, ExportLayerConfig> = {}
  for (const p of paths) {
    const s = layers[p.id]
    const style = styles.get(p.id)
    const layer: ExportLayerConfig = {}
    if (p.isClosed && style === 'vcarve') {
      layer.selected = true
      if (s?.offset) layer.offset = s.offset
      if (s?.floorDepth) layer.floorDepth = s.floorDepth
    } else if (s?.depth) {
      layer.depth = s.depth
    }
    const vbit = tooling.bits.find(b => b.kind === 'v' && b.id === s?.vbit)
    if (vbit) layer.vbit = bitSpec(vbit)
    if (style === 'rounded' && statuses.get(p.id)?.state === 'corebox') {
      const core = layerCoreBit(tooling.bits, s?.coreBit)
      if (core) {
        layer.flat = bitSpec(core)
        layer.coreBox = true
      }
    } else {
      const flat = tooling.bits.find(b => b.kind === 'flat' && b.id === s?.flatBit)
      if (flat) layer.flat = bitSpec(flat)
    }
    if (Object.keys(layer).length > 0) config[p.id] = layer
  }
  return { version: 1, unit, dpi, passes, thickness: tooling.thickness, defaultVBit: bitSpec(defaultVBit), layers: config }
}
