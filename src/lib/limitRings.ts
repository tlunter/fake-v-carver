import type { GeneratedRing } from './svgExporter'
import type { Unit } from './vcarve'

/**
 * Stop each layer's V-carve at the deepest ring that fits (within `limitInches`, the shallower of the stock
 * thickness and the bit's max depth). The area inside that last ring is left uncarved, so it is cleared with a
 * pocket at the same depth: the last kept ring is repeated as a pocket ring.
 */
export function limitRings(
  rings: GeneratedRing[],
  limitInches: (sourceId: string) => number,
  unit: Unit
): GeneratedRing[] {
  const EPS = 1e-9
  const toInches = (r: GeneratedRing) => (unit === 'mm' ? r.passInfo.depth / 25.4 : r.passInfo.depth)

  const deepestKept = new Map<string, number>()
  const hasPocket = new Set<string>()
  let anyDropped = false
  for (const ring of rings) {
    if (toInches(ring) > limitInches(ring.sourceId) + EPS) {
      anyDropped = true
      continue
    }
    // A pocket already made for a floor depth stands in for the one made here
    if (ring.pocket) {
      hasPocket.add(ring.sourceId)
      continue
    }
    const n = ring.passInfo.passNumber
    if (n > (deepestKept.get(ring.sourceId) ?? 0)) deepestKept.set(ring.sourceId, n)
  }
  if (!anyDropped) return rings

  const out: GeneratedRing[] = []
  const pockets: GeneratedRing[] = []
  for (const ring of rings) {
    if (toInches(ring) > limitInches(ring.sourceId) + EPS) continue
    out.push(ring)
    if (!ring.pocket && !hasPocket.has(ring.sourceId) && ring.passInfo.passNumber === deepestKept.get(ring.sourceId)) pockets.push({ ...ring, pocket: true })
  }
  return [...out, ...pockets]
}
