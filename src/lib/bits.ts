/**
 * Bit library and per-layer cut status.
 *
 * All lengths are stored in inches. Flat bits are chosen by depth (smallest
 * diameter whose max cut depth covers it). V-bits drive online paths and
 * V-carve rings: each project marks one as its default, and any layer can
 * override it.
 */

import type { SvgPathInfo } from './svgParser'
import type { Unit } from './vcarve'

export interface FlatBit {
  id: string
  kind: 'flat'
  /** Cutting diameter, inches */
  diameter: number
  /** Max cut depth, inches */
  maxDepth: number
}

export interface VBit {
  id: string
  kind: 'v'
  /** Full included angle, degrees */
  angle: number
  /** Cutting diameter, inches */
  diameter: number
  /** Max cut depth, inches */
  maxDepth: number
}

/** A core box (round-nose) bit: its half-round tip leaves a rounded edge instead of a chamfer. */
export interface CoreBoxBit {
  id: string
  kind: 'corebox'
  /** Cutting diameter, inches; the tip is a half circle of half this radius */
  diameter: number
  /** Max cut depth, inches */
  maxDepth: number
}

export type Bit = FlatBit | VBit | CoreBoxBit

export interface Tooling {
  bits: Bit[]
  /** Stock thickness, inches */
  thickness: number
  /** Clearance kept above the highest cut in the minimum stock block, inches (never below MIN_MARGIN_IN) */
  margin: number
}

export const DEFAULT_THICKNESS_IN = 0.75
/** The top clearance is never allowed below this, to keep the router clear of the workstation's metal */
export const MIN_MARGIN_IN = 0.5
/** Side gap to use if the catalog has no flat bits at all */
export const FALLBACK_SIDE_GAP_IN = 0.25

export const DEFAULT_TOOLING: Tooling = {
  bits: [
    { id: 'flat-1-16', kind: 'flat', diameter: 1 / 16, maxDepth: 3 / 8 },
    { id: 'flat-1-8', kind: 'flat', diameter: 1 / 8, maxDepth: 1 },
    { id: 'flat-1-4', kind: 'flat', diameter: 1 / 4, maxDepth: 1 },
    { id: 'v-60', kind: 'v', angle: 60, diameter: 1 / 4, maxDepth: 1.5 },
  ],
  thickness: DEFAULT_THICKNESS_IN,
  margin: MIN_MARGIN_IN,
}

const STORAGE_KEY = 'fake-v-carver:tooling'
/** 2: added a 1/4 in flat bit to the default catalog (existing catalogs get it once) */
const TOOLING_VERSION = 2

export function loadTooling(): Tooling {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Tooling>
      let bits = Array.isArray(parsed.bits) ? parsed.bits : DEFAULT_TOOLING.bits
      // One-time migration: most people have a 1/4 in bit, so add it to catalogs saved before it was a default
      const savedVersion = (parsed as { version?: number }).version ?? 1
      if (savedVersion < TOOLING_VERSION && !bits.some(b => b.kind === 'flat' && Math.abs(b.diameter - 0.25) < 1e-4)) {
        bits = [...bits, DEFAULT_TOOLING.bits.find(b => b.id === 'flat-1-4')!]
      }
      const thickness =
        typeof parsed.thickness === 'number' && parsed.thickness > 0 ? parsed.thickness : DEFAULT_THICKNESS_IN
      const loaded = normalizeTooling({ bits, thickness, margin: parsed.margin })
      if (savedVersion < TOOLING_VERSION) saveTooling(loaded)
      return loaded
    }
  } catch {
    // Corrupt or unavailable storage — use defaults
  }
  return DEFAULT_TOOLING
}

export function saveTooling(tooling: Tooling): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...tooling, version: TOOLING_VERSION }))
  } catch {
    // Best-effort persistence
  }
}

/** Guarantee at least one V-bit exists and that the stock border respects its minimum. */
export function normalizeTooling(t: Omit<Tooling, 'margin'> & { margin?: unknown }): Tooling {
  const margin = typeof t.margin === 'number' && Number.isFinite(t.margin) ? Math.max(MIN_MARGIN_IN, t.margin) : MIN_MARGIN_IN
  const bits = t.bits.some(b => b.kind === 'v') ? t.bits : [...t.bits, DEFAULT_TOOLING.bits.find(b => b.kind === 'v')!]
  return { ...t, bits, margin }
}

/** Diameter of the largest flat (non-V) bit in the catalog, inches, or null if there are none. */
export function largestFlatDiameter(bits: Bit[]): number | null {
  let largest: number | null = null
  for (const b of bits) if (b.kind === 'flat' && (largest === null || b.diameter > largest)) largest = b.diameter
  return largest
}

/** Diameter of the smallest flat (non-V) bit in the catalog, inches, or null if there are none. */
export function smallestFlatDiameter(bits: Bit[]): number | null {
  let smallest: number | null = null
  for (const b of bits) if (b.kind === 'flat' && (smallest === null || b.diameter < smallest)) smallest = b.diameter
  return smallest
}

export function getCoreBoxBits(bits: Bit[]): CoreBoxBit[] {
  return bits.filter((b): b is CoreBoxBit => b.kind === 'corebox')
}

/**
 * How far in from a pocket's outline a core box bit's centre line runs, and so how wide its rounded edge is.
 * A floor at least one radius deep gets the full quarter circle (a straight wall above it); a shallower floor
 * only reaches the part of the arc that lies below the surface, which is narrower than the radius.
 */
export function coreBoxRun(radius: number, floorDepth: number): number {
  if (floorDepth >= radius) return radius
  const r = radius - floorDepth
  return Math.sqrt(Math.max(0, radius * radius - r * r))
}

/**
 * How far in from a pocket's outline a V-bit's centre line runs for a chamfer down to `floorDepth`: the cone just
 * reaches the surface at the outline. Past the bit's cutting radius the cone stops widening, so the run is capped there.
 */
export function chamferRun(bit: VBit, floorDepth: number): number {
  return Math.min(bit.diameter / 2, floorDepth * Math.tan((bit.angle / 2) * (Math.PI / 180)))
}

export function getVBits(bits: Bit[]): VBit[] {
  return bits.filter((b): b is VBit => b.kind === 'v')
}

/** The project's default V-bit: the stored id if it still exists, else the first V-bit. */
export function resolveDefaultVBit(bits: Bit[], defaultId: string | null | undefined): VBit {
  const vbits = getVBits(bits)
  return vbits.find(b => b.id === defaultId) ?? vbits[0]
}

/** The V-bit a layer uses: its override if it still exists, else the project default. */
export function resolveLayerVBit(bits: Bit[], defaultId: string | null | undefined, overrideId: string | undefined): VBit {
  return getVBits(bits).find(b => b.id === overrideId) ?? resolveDefaultVBit(bits, defaultId)
}

/** Smallest-diameter flat bit whose max cut depth covers `depth` (inches), or null. */
export function resolveFlatBit(bits: Bit[], depth: number): FlatBit | null {
  let best: FlatBit | null = null
  for (const b of bits) {
    if (b.kind !== 'flat' || b.maxDepth + 1e-9 < depth) continue
    if (!best || b.diameter < best.diameter) best = b
  }
  return best
}

export function newBitId(): string {
  return `bit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/** Format an inch length in the current unit; common inch fractions (1/16, 3/8…) are shown as fractions. */
export function fmtLength(inches: number, unit: Unit): string {
  if (unit === 'mm') return `${parseFloat((inches * 25.4).toFixed(3))} mm`
  const sixtyFourths = inches * 64
  const rounded = Math.round(sixtyFourths)
  if (Math.abs(sixtyFourths - rounded) < 1e-6 && rounded > 0) {
    const whole = Math.floor(rounded / 64)
    let num = rounded % 64
    let den = 64
    while (num > 0 && num % 2 === 0) { num /= 2; den /= 2 }
    if (num === 0) return `${whole} in`
    return `${whole > 0 ? `${whole} ` : ''}${num}/${den} in`
  }
  return `${parseFloat(inches.toFixed(4))} in`
}

/** Depth for display: up to 3 decimals in inches, 1 in millimetres, no unit suffix. */
export function fmtDepthNumber(inches: number, unit: Unit): string {
  return unit === 'mm' ? (inches * 25.4).toFixed(1) : String(parseFloat(inches.toFixed(3)))
}

/** Short V-bit label for pickers, e.g. "60° · 1/4 in". */
export function fmtVBitOption(bit: VBit, unit: Unit): string {
  return `${bit.angle}° · ${fmtLength(bit.diameter, unit)}`
}

export function fmtBit(bit: Bit, unit: Unit): string {
  if (bit.kind === 'v') return `${bit.angle}° V-bit`
  if (bit.kind === 'corebox') return `${fmtLength(bit.diameter, unit)} core box`
  return `${fmtLength(bit.diameter, unit)} bit`
}

// ---------------------------------------------------------------------------
// Per-layer cut status
// ---------------------------------------------------------------------------

/** Range of generated ring depths for a v-carved layer, in inches. */
export interface DepthRange {
  min: number
  max: number
}

export type CutStatus =
  | {
      state: 'vcarved'
      bit: VBit
      /** Depths of the generated rings, if any have been computed */
      depthRange: DepthRange | null
      /** 'too-deep': rings below the V-bit's max depth are skipped; 'clamped': deeper than the stock */
      issue: 'too-deep' | 'clamped' | null
    }
  | { state: 'needs-depth' }
  | { state: 'no-bit'; depth: number; /** true if the layer's chosen bit was overridden by the user */ chosen: boolean }
  | { state: 'ok'; bit: Bit; depth: number; clamped: boolean }
  /** A pocket with a rounded edge: the core box bit cuts the edge, a flat pocket clears the middle */
  | { state: 'corebox'; bit: CoreBoxBit; depth: number; clamped: boolean }
  /** A pocket with a chamfered edge: one V-bit pass cuts the edge down to a max depth, a flat pocket clears the middle */
  | { state: 'chamfer'; bit: VBit; depth: number; clamped: boolean }

/** Whether a layer is cut with a V-bit (v-carved, online, open, or unknown cut type). */
export function usesVBit(path: SvgPathInfo, isSelected: boolean): boolean {
  return (path.isClosed && isSelected) || !path.isClosed || path.cutType === 'online' || path.cutType === 'unknown'
}

/**
 * Work out what will happen to a layer:
 *  - selected closed paths are v-carved (rings only, original is a guide)
 *  - otherwise a depth must be entered; no depth means the layer isn't cut
 *  - online/open/unknown paths are V-grooves from the active V-bit; closed
 *    exterior/interior/pocket paths use the smallest flat bit that reaches
 *  - depth beyond the stock is clamped to a through-cut; depth beyond the
 *    chosen bit's max cut depth means no bit reaches, so it isn't cut
 *
 * @param vbit       The V-bit this layer uses (override or project default)
 * @param depthInput Raw depth text in the current unit
 * @param extra      ringDepths: depth range of this layer's generated rings (v-carved layers);
 *                   flatOverride: a flat bit the user chose instead of the automatic one
 */
export function getCutStatus(
  path: SvgPathInfo,
  isSelected: boolean,
  depthInput: string | undefined,
  unit: Unit,
  tooling: Tooling,
  vbit: VBit,
  extra: { ringDepths?: DepthRange | null; flatOverride?: FlatBit | null; coreBox?: CoreBoxBit | null; chamfer?: boolean } = {}
): CutStatus {
  if (path.isClosed && isSelected) {
    const range = extra.ringDepths ?? null
    let issue: 'too-deep' | 'clamped' | null = null
    if (range) {
      const effectiveMax = Math.min(range.max, tooling.thickness)
      if (effectiveMax > vbit.maxDepth + 1e-9) issue = 'too-deep'
      else if (range.max > tooling.thickness + 1e-9) issue = 'clamped'
    }
    return { state: 'vcarved', bit: vbit, depthRange: range, issue }
  }

  const entered = parseFloat(depthInput ?? '')
  if (!Number.isFinite(entered) || entered <= 0) return { state: 'needs-depth' }

  const requested = unit === 'mm' ? entered / 25.4 : entered
  const clamped = requested > tooling.thickness + 1e-9
  const depth = clamped ? tooling.thickness : requested

  if (usesVBit(path, false)) {
    return depth > vbit.maxDepth + 1e-9
      ? { state: 'no-bit', depth, chosen: false }
      : { state: 'ok', bit: vbit, depth, clamped }
  }

  if (extra.chamfer && path.cutType === 'pocket') {
    return depth > vbit.maxDepth + 1e-9
      ? { state: 'no-bit', depth, chosen: true }
      : { state: 'chamfer', bit: vbit, depth, clamped }
  }

  if (extra.coreBox && path.cutType === 'pocket') {
    return depth > extra.coreBox.maxDepth + 1e-9
      ? { state: 'no-bit', depth, chosen: true }
      : { state: 'corebox', bit: extra.coreBox, depth, clamped }
  }

  // An explicit choice always wins over the automatic smallest-bit rule, but must still reach
  if (extra.flatOverride) {
    return depth > extra.flatOverride.maxDepth + 1e-9
      ? { state: 'no-bit', depth, chosen: true }
      : { state: 'ok', bit: extra.flatOverride, depth, clamped }
  }
  const flat = resolveFlatBit(tooling.bits, depth)
  return flat ? { state: 'ok', bit: flat, depth, clamped } : { state: 'no-bit', depth, chosen: false }
}
