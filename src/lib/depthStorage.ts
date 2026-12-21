/**
 * Persists per-file work (each layer's settings, plus view and unit settings) in localStorage, keyed by
 * file name, so re-importing a file with the same name restores it for matching path ids.
 *
 * Versions before LayerSettings kept the per-layer choices in separate maps; those are still read (as
 * `legacy`) and converted once the file's paths are known, after which only `layers` is written.
 */

import type { LayerMap, LayerSettings, LegacyLayerFields } from './layerSettings'
import { compactLayer } from './layerSettings'
import type { Unit } from './vcarve'

export interface StoredDepths {
  /** Per-layer settings, keyed by path id */
  layers: LayerMap
  /** Per-layer fields from before `layers` existed; null once converted */
  legacy: LegacyLayerFields | null
  /** Project default V-bit id */
  defaultVBitId: string | null
  /** Number of V-carve passes, or null if never changed for this file */
  passes: number | null
  /** Display unit and SVG resolution for this file (null = never set) */
  unit: Unit | null
  dpi: number | null
  /** 3D view toggles */
  hideWaste: boolean | null
  liveUpdate: boolean | null
  /** 3D stock: the minimum block around the cuts, or the full SVG area */
  stockMode: 'block' | 'full' | null
  /** What the minimum block is sized from */
  blockBasis: 'all' | 'workstation' | null
  /** Rulers shown on the 2D canvas */
  ruler: boolean | null
}

export const EMPTY_STORED: StoredDepths = {
  layers: {},
  legacy: null,
  defaultVBitId: null,
  passes: null,
  unit: null,
  dpi: null,
  hideWaste: null,
  liveUpdate: null,
  stockMode: null,
  blockBasis: null,
  ruler: null,
}

export const DEPTHS_KEY_PREFIX = 'fake-v-carver:depths:'

const LEGACY_KEYS = ['depths', 'offsets', 'floorDepths', 'selection', 'vbitOverrides', 'flatBitOverrides', 'cutTypes']

function legacyFrom(parsed: Record<string, unknown>): LegacyLayerFields | null {
  if (!LEGACY_KEYS.some(k => parsed[k] !== undefined && parsed[k] !== null)) return null
  const rec = (v: unknown): Record<string, string> => (v && typeof v === 'object' ? (v as Record<string, string>) : {})
  return {
    depths: rec(parsed.depths),
    offsets: rec(parsed.offsets),
    floorDepths: rec(parsed.floorDepths),
    selection: Array.isArray(parsed.selection) ? (parsed.selection as string[]) : null,
    vbitOverrides: rec(parsed.vbitOverrides),
    flatBitOverrides: rec(parsed.flatBitOverrides),
    cutTypes: rec(parsed.cutTypes),
  }
}

const STYLES = new Set(['straight', 'vcarve', 'rounded'])
const TYPES = new Set(['exterior', 'interior', 'pocket', 'online', 'unknown'])

/** Defensive read of per-layer settings: keep only fields of the right type. */
function layersFrom(v: unknown): LayerMap {
  const out: LayerMap = {}
  if (!v || typeof v !== 'object') return out
  for (const [id, raw] of Object.entries(v as Record<string, Record<string, unknown>>)) {
    if (!raw || typeof raw !== 'object') continue
    const str = (x: unknown) => (typeof x === 'string' && x !== '' ? x : undefined)
    const s: LayerSettings = {
      cutType: TYPES.has(raw.cutType as string) ? (raw.cutType as LayerSettings['cutType']) : undefined,
      style: STYLES.has(raw.style as string) ? (raw.style as LayerSettings['style']) : undefined,
      depth: str(raw.depth),
      offset: str(raw.offset),
      floorDepth: str(raw.floorDepth),
      vbit: str(raw.vbit),
      flatBit: str(raw.flatBit),
      coreBit: str(raw.coreBit),
    }
    out[id] = compactLayer(s)
  }
  return out
}

/** Normalize any parsed JSON (from storage or a backup file) into a StoredDepths. */
export function normalizeStored(parsed: Record<string, unknown>): StoredDepths {
  const hasLayers = parsed.layers && typeof parsed.layers === 'object'
  return {
    layers: layersFrom(parsed.layers),
    legacy: hasLayers ? null : legacyFrom(parsed),
    defaultVBitId: typeof parsed.defaultVBitId === 'string' ? parsed.defaultVBitId : null,
    passes: typeof parsed.passes === 'number' && parsed.passes >= 1 ? parsed.passes : null,
    unit: parsed.unit === 'in' || parsed.unit === 'mm' ? parsed.unit : null,
    dpi: typeof parsed.dpi === 'number' && parsed.dpi > 0 ? parsed.dpi : null,
    hideWaste: typeof parsed.hideWaste === 'boolean' ? parsed.hideWaste : null,
    liveUpdate: typeof parsed.liveUpdate === 'boolean' ? parsed.liveUpdate : null,
    stockMode: parsed.stockMode === 'block' || parsed.stockMode === 'full' ? parsed.stockMode : null,
    ruler: typeof parsed.ruler === 'boolean' ? parsed.ruler : null,
    // 'outline' was an earlier name for what is now the workstation sizing
    blockBasis: parsed.blockBasis === 'all' ? 'all' : parsed.blockBasis === 'workstation' || parsed.blockBasis === 'outline' ? 'workstation' : null,
  }
}


export function loadDepths(fileName: string): StoredDepths {
  try {
    const raw = localStorage.getItem(DEPTHS_KEY_PREFIX + fileName)
    if (raw) return normalizeStored(JSON.parse(raw))
  } catch {
    // Corrupt or unavailable storage — fall through to empty
  }
  return { ...EMPTY_STORED }
}

/**
 * Merge the given values over whatever is stored, so ids absent from the current file are kept.
 * `layers` replaces the settings of each layer named in it; a layer set to {} is removed.
 */
export function saveDepths(fileName: string, update: Partial<StoredDepths>): void {
  const stored = loadDepths(fileName)
  const layers = { ...stored.layers }
  for (const [id, s] of Object.entries(update.layers ?? {})) {
    const compact = compactLayer(s)
    if (Object.keys(compact).length === 0) delete layers[id]
    else layers[id] = compact
  }
  const next: StoredDepths = {
    layers,
    // Once layers are written the old fields are redundant
    legacy: update.layers ? null : update.legacy !== undefined ? update.legacy : stored.legacy,
    defaultVBitId: update.defaultVBitId !== undefined ? update.defaultVBitId : stored.defaultVBitId,
    passes: update.passes !== undefined ? update.passes : stored.passes,
    unit: update.unit !== undefined ? update.unit : stored.unit,
    dpi: update.dpi !== undefined ? update.dpi : stored.dpi,
    hideWaste: update.hideWaste !== undefined ? update.hideWaste : stored.hideWaste,
    liveUpdate: update.liveUpdate !== undefined ? update.liveUpdate : stored.liveUpdate,
    stockMode: update.stockMode !== undefined ? update.stockMode : stored.stockMode,
    blockBasis: update.blockBasis !== undefined ? update.blockBasis : stored.blockBasis,
    ruler: update.ruler !== undefined ? update.ruler : stored.ruler,
  }
  try {
    localStorage.setItem(DEPTHS_KEY_PREFIX + fileName, JSON.stringify(next))
  } catch {
    // Quota exceeded or storage disabled — persistence is best-effort
  }
}

/** Replace everything stored under a file name (used when restoring a backup). */
export function writeStored(fileName: string, stored: StoredDepths): void {
  try {
    localStorage.setItem(DEPTHS_KEY_PREFIX + fileName, JSON.stringify(stored))
  } catch {
    // Best-effort
  }
}

/** Every file name that currently has stored work. */
export function listStoredFiles(): string[] {
  const names: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(DEPTHS_KEY_PREFIX)) names.push(key.slice(DEPTHS_KEY_PREFIX.length))
    }
  } catch {
    // Storage unavailable
  }
  return names
}
