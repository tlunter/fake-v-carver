/** Trigger a browser download of a Blob under the given file name. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

/** File name without its extension, and without a trailing "-vcarve" added by a previous export. */
export function baseName(fileName: string): string {
  return fileName.replace(/\.[^./\\]+$/, '').replace(/-vcarve$/i, '')
}

export type SaveKind = 'svg' | 'png' | 'stl' | 'json'

const SAVE_KINDS: Record<SaveKind, { description: string; mime: string; ext: string }> = {
  svg: { description: 'SVG image', mime: 'image/svg+xml', ext: '.svg' },
  png: { description: 'PNG image', mime: 'image/png', ext: '.png' },
  stl: { description: 'STL model', mime: 'model/stl', ext: '.stl' },
  json: { description: 'JSON settings', mime: 'application/json', ext: '.json' },
}

/** Where a file is about to be written: a location the user picked, or a plain browser download. */
export interface SaveTarget {
  write: (blob: Blob) => Promise<void>
}

// The File System Access API isn't in every TypeScript DOM lib, and only Chromium browsers have it
interface FileHandleLike {
  createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>
}
type SaveFilePicker = (options: {
  suggestedName: string
  id: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<FileHandleLike>

/**
 * Ask where to save a file. In browsers with the File System Access API this opens a real Save dialog
 * (which remembers its folder per file type); elsewhere, or if the dialog can't be shown, it falls back
 * to a normal download. Resolves to null when the user cancels.
 *
 * Call this first thing in a click handler: the browser only allows the dialog shortly after a user
 * gesture, so for slow exports pick the location first, then build the file.
 */
export async function chooseSaveTarget(fileName: string, kind: SaveKind): Promise<SaveTarget | null> {
  const { description, mime, ext } = SAVE_KINDS[kind]
  const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker
  if (picker) {
    try {
      const handle = await picker.call(window, {
        suggestedName: fileName,
        id: `fake-v-carver-${kind}`,
        types: [{ description, accept: { [mime]: [ext] } }],
      })
      return {
        write: async blob => {
          const writable = await handle.createWritable()
          await writable.write(blob)
          await writable.close()
        },
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null
      // Anything else (blocked, unsupported context): fall through to a plain download
    }
  }
  return { write: async blob => downloadBlob(blob, fileName) }
}

/** Save a finished blob, asking where to put it. Returns false if the user cancelled. */
export async function saveBlob(blob: Blob, fileName: string, kind: SaveKind): Promise<boolean> {
  const target = await chooseSaveTarget(fileName, kind)
  if (!target) return false
  await target.write(blob)
  return true
}
