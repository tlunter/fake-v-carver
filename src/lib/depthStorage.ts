/**
 * Persists per-file work (depths, offsets, selection, bit choices, view and unit settings) in
 * localStorage, keyed by file name, so re-importing a file with the same name restores it for
 * matching path ids.
 */

import type { Unit } from './vcarve'

export interface StoredDepths {
  depths: Record<string, string>
  offsets: Record<string, string>
  /** V-carved layers with a floor depth: the carve stops there and the middle is cleared flat */
  floorDepths: Record<string, string>
  /** Selected path ids, or null if no selection has been stored yet */
  selection: string[] | null
  /** Project default V-bit id */
  defaultVBitId: string | null
  /** Per-layer V-bit overrides, keyed by path id */
  vbitOverrides: Record<string, string>
  /** Number of V-carve passes, or null if never changed for this file */
  passes: number | null
  /** Per-layer flat bit overrides, keyed by path id */
  flatBitOverrides: Record<string, string>
  /** Layers whose Shaper cut type was changed from what the SVG's colors say */
  cutTypes: Record<string, string>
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
  depths: {},
  offsets: {},
  floorDepths: {},
  selection: null,
  defaultVBitId: null,
  vbitOverrides: {},
  passes: null,
  flatBitOverrides: {},
  cutTypes: {},
  unit: null,
  dpi: null,
  hideWaste: null,
  liveUpdate: null,
  stockMode: null,
  blockBasis: null,
  ruler: null,
}

export const DEPTHS_KEY_PREFIX = 'fake-v-carver:depths:'

/** Normalize any parsed JSON (from storage or a backup file) into a StoredDepths. */
export function normalizeStored(parsed: Record<string, unknown>): StoredDepths {
  const rec = (v: unknown): Record<string, string> =>
    v && typeof v === 'object' ? (v as Record<string, string>) : {}
  return {
    depths: rec(parsed.depths),
    offsets: rec(parsed.offsets),
    floorDepths: rec(parsed.floorDepths),
    selection: Array.isArray(parsed.selection) ? (parsed.selection as string[]) : null,
    defaultVBitId: typeof parsed.defaultVBitId === 'string' ? parsed.defaultVBitId : null,
    vbitOverrides: rec(parsed.vbitOverrides),
    passes: typeof parsed.passes === 'number' && parsed.passes >= 1 ? parsed.passes : null,
    flatBitOverrides: rec(parsed.flatBitOverrides),
    cutTypes: rec(parsed.cutTypes),
    unit: parsed.unit === 'in' || parsed.unit === 'mm' ? parsed.unit : null,
    dpi: typeof parsed.dpi === 'number' && parsed.dpi > 0 ? parsed.dpi : null,
    hideWaste: typeof parsed.hideWaste === 'boolean' ? parsed.hideWaste : null,
    liveUpdate: typeof parsed.liveUpdate === 'boolean' ? parsed.liveUpdate : null,
    stockMode: parsed.stockMode === 'block' || parsed.stockMode === 'full' ? parsed.stockMode : null,
    // 'outline' was an earlier name for what is now the workstation sizing
    ruler: typeof parsed.ruler === 'boolean' ? parsed.ruler : null,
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

/** Merge the given values over whatever is stored, so ids absent from the current file are kept. */
export function saveDepths(fileName: string, update: Partial<StoredDepths>): void {
  const stored = loadDepths(fileName)
  const next: StoredDepths = {
    depths: { ...stored.depths, ...update.depths },
    offsets: { ...stored.offsets, ...update.offsets },
    floorDepths: { ...stored.floorDepths, ...update.floorDepths },
    selection: update.selection !== undefined ? update.selection : stored.selection,
    defaultVBitId: update.defaultVBitId !== undefined ? update.defaultVBitId : stored.defaultVBitId,
    vbitOverrides: { ...stored.vbitOverrides, ...update.vbitOverrides },
    passes: update.passes !== undefined ? update.passes : stored.passes,
    flatBitOverrides: { ...stored.flatBitOverrides, ...update.flatBitOverrides },
    cutTypes: update.cutTypes ? { ...stored.cutTypes, ...update.cutTypes } : stored.cutTypes,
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

export function pickKnown(values: Record<string, string>, ids: Set<string>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).filter(([id]) => ids.has(id)))
}
