import { useCallback, useRef } from 'react'
import { buildTransformFromAttributes, flattenPath } from '../lib/svgParser'
import type { Point, SvgPathInfo } from '../lib/svgParser'
import { yieldFrame } from '../lib/yieldFrame'

export interface PathGeometry {
  contours: Point[][]
  /** Largest inscribed radius in SVG px, or -1 until it has been computed */
  inscribedRadius: number
}

/**
 * The loaded SVG as a DOM document plus a cache of each path's flattened outline.
 *
 * Flattening needs the DOM (for transforms) and is the slow part, so results are kept per path (by its
 * stamped index) and cleared when a new file is loaded.
 */
export function useGeometry() {
  const docRef = useRef<Document | null>(null)
  const cacheRef = useRef<Map<number, PathGeometry>>(new Map())

  /** Parse a stamped SVG for transform lookups and drop the previous file's geometry. */
  const load = useCallback((stampedSvgText: string | null) => {
    cacheRef.current.clear()
    docRef.current = stampedSvgText ? new DOMParser().parseFromString(stampedSvgText, 'image/svg+xml') : null
  }, [])

  /** Flattened outline of any path, or null if it has none. */
  const getPathContours = useCallback(async (p: SvgPathInfo): Promise<Point[][] | null> => {
    const cached = cacheRef.current.get(p.vcarveIdx)
    if (cached) return cached.contours
    const doc = docRef.current
    if (!doc || !p.dString) return null
    const root = doc.documentElement
    const el = root.querySelector(`[data-vcarve-idx="${p.vcarveIdx}"]`)
    if (!el) return null
    const contours = flattenPath(p.dString, buildTransformFromAttributes(el, root))
    if (contours.length === 0) return null
    cacheRef.current.set(p.vcarveIdx, { contours, inscribedRadius: -1 })
    await yieldFrame()
    return contours
  }, [])

  return { docRef, cacheRef, load, getPathContours }
}

export type Geometry = ReturnType<typeof useGeometry>
