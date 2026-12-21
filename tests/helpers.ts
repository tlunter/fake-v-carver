import type { Point } from '../src/lib/svgParser'

/** Axis-aligned rectangle as polyline points, in whatever units the caller uses. */
export function rectPoints(x0: number, y0: number, x1: number, y1: number): Point[] {
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
}

export function rectArray(x0: number, y0: number, x1: number, y1: number): Float64Array {
  return Float64Array.from([x0, y0, x1, y0, x1, y1, x0, y1])
}
