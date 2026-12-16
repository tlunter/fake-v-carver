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
