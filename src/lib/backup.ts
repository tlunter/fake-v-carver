/**
 * Backup and restore of everything the tool keeps in localStorage: the bit library and stock thickness,
 * plus the per-file work (depths, offsets, selection, bit choices, view settings).
 */

import type { Tooling } from './bits'
import { loadTooling, normalizeTooling, saveTooling } from './bits'
import type { StoredDepths } from './depthStorage'
import { listStoredFiles, loadDepths, normalizeStored, writeStored } from './depthStorage'

export interface Backup {
  app: 'fake-v-carver'
  version: 1
  exportedAt: string
  tooling: Tooling
  files: Record<string, StoredDepths>
}

export function createBackup(): Backup {
  const files: Record<string, StoredDepths> = {}
  for (const name of listStoredFiles()) files[name] = loadDepths(name)
  return { app: 'fake-v-carver', version: 1, exportedAt: new Date().toISOString(), tooling: loadTooling(), files }
}

/** Parses and validates a backup file's text; null if it isn't one of ours. */
export function parseBackup(text: string): Backup | null {
  try {
    const raw = JSON.parse(text)
    if (raw?.app !== 'fake-v-carver' || raw.version !== 1 || !raw.tooling || typeof raw.files !== 'object') return null
    const bits = Array.isArray(raw.tooling.bits) ? raw.tooling.bits : null
    if (!bits || typeof raw.tooling.thickness !== 'number') return null
    const files: Record<string, StoredDepths> = {}
    for (const [name, value] of Object.entries(raw.files as Record<string, Record<string, unknown>>)) {
      files[name] = normalizeStored(value ?? {})
    }
    return {
      app: 'fake-v-carver',
      version: 1,
      exportedAt: String(raw.exportedAt ?? ''),
      tooling: normalizeTooling({ bits, thickness: raw.tooling.thickness, margin: raw.tooling.margin }),
      files,
    }
  } catch {
    return null
  }
}

/** Writes a backup into localStorage, replacing the tooling and any files it names. */
export function applyBackup(backup: Backup): { files: number } {
  saveTooling(backup.tooling)
  for (const [name, stored] of Object.entries(backup.files)) writeStored(name, stored)
  return { files: Object.keys(backup.files).length }
}
