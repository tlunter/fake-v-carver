import { useCallback, useRef, useState } from 'react'
import { saveDepths } from '../lib/depthStorage'
import { allowedStyles, compactLayer, layerStyle } from '../lib/layerSettings'
import type { LayerMap, LayerSettings, LayerStyle } from '../lib/layerSettings'
import type { CutType, SvgPathInfo } from '../lib/svgParser'

/**
 * Each layer's settings, saved under the file's name as they change.
 *
 * The latest map is kept in a ref so several quick changes in one event don't overwrite each other.
 */
export function useLayerSettings(fileName: string) {
  const [layers, setLayers] = useState<LayerMap>({})
  const latest = useRef<LayerMap>(layers)
  const file = useRef(fileName)
  file.current = fileName

  /** Replace everything (when a file is loaded); the caller persists it. */
  const replaceAll = useCallback((next: LayerMap) => {
    latest.current = next
    setLayers(next)
  }, [])

  /** Change some of one layer's settings. A field set to undefined or '' is cleared. */
  const update = useCallback((id: string, patch: Partial<LayerSettings>) => {
    const merged = compactLayer({ ...latest.current[id], ...patch })
    const next = { ...latest.current }
    if (Object.keys(merged).length === 0) delete next[id]
    else next[id] = merged
    latest.current = next
    setLayers(next)
    saveDepths(file.current, { layers: { [id]: merged } })
  }, [])

  /**
   * Change how a layer is cut. `current` is the layer with its settings applied, so a style the layer's cut
   * type doesn't allow is ignored.
   */
  const setStyle = useCallback((current: SvgPathInfo, style: LayerStyle) => {
    if (!allowedStyles(current.cutType, current.isClosed).includes(style)) return
    update(current.id, { style })
  }, [update])

  /**
   * Change a closed layer's Shaper cut type. The style in effect is pinned first, so switching an on-line layer
   * to a pocket (say) doesn't also change how it is cut.
   */
  const setCutType = useCallback((raw: SvgPathInfo, type: CutType) => {
    const settings = latest.current[raw.id]
    const pinned = layerStyle(raw, settings)
    update(raw.id, { cutType: type === raw.cutType ? undefined : type, style: pinned })
  }, [update])

  return { layers, update, replaceAll, setStyle, setCutType }
}
