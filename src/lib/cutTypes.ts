import type { CutType } from './svgParser'
import { SHAPER_EXTERIOR_FILL, SHAPER_ONLINE_STROKE, SHAPER_POCKET_FILL } from './shaperColors'

/** The cut types a closed layer can be switched between. */
export const CHANGEABLE_CUT_TYPES: CutType[] = ['exterior', 'interior', 'pocket', 'online']

export const CUT_TYPE_LABEL: Record<string, string> = {
  exterior: 'Exterior',
  interior: 'Interior',
  pocket: 'Pocket',
  online: 'On-line',
  unknown: 'Other',
}

const PAINT: Partial<Record<CutType, { fill: string; stroke: string | null }>> = {
  exterior: { fill: SHAPER_EXTERIOR_FILL, stroke: null },
  interior: { fill: '#ffffff', stroke: '#000000' },
  pocket: { fill: SHAPER_POCKET_FILL, stroke: null },
  online: { fill: 'none', stroke: SHAPER_ONLINE_STROKE },
}

/**
 * Rewrite the fill and stroke of the given layers so they read as the chosen Shaper cut type. Shaper encodes the
 * type in the path's colours, so this is all it takes for the preview, the export and a re-import to agree.
 * `overrides` maps a layer's data-vcarve-idx to its new type.
 */
export function retypeSvg(svgText: string, overrides: Map<number, CutType>): string {
  if (overrides.size === 0) return svgText
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml')
  for (const [idx, type] of overrides) {
    const paint = PAINT[type]
    const el = doc.querySelector(`[data-vcarve-idx="${idx}"]`)
    if (!paint || !el) continue
    const cleaned = (el.getAttribute('style') ?? '')
      .replace(/\bfill\s*:[^;]+;?/gi, '')
      .replace(/\bstroke\s*:[^;]+;?/gi, '')
      .trim()
      .replace(/^;+|;+$/g, '')
      .trim()
    if (cleaned) el.setAttribute('style', cleaned)
    else el.removeAttribute('style')
    el.setAttribute('fill', paint.fill)
    if (paint.stroke) el.setAttribute('stroke', paint.stroke)
    else el.removeAttribute('stroke')
  }
  return new XMLSerializer().serializeToString(doc)
}
