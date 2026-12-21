import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DropZone } from './components/DropZone'
import { SvgCanvas } from './components/SvgCanvas'
import { SettingsPanel } from './components/SettingsPanel'
import { InfoPanel } from './components/InfoPanel'
import { LayersPanel } from './components/LayersPanel'
import type { ArtworkBounds } from './components/CanvasRuler'
import { useCutModel } from './hooks/useCutModel'
import { useGeometry } from './hooks/useGeometry'
import { useLayerSettings } from './hooks/useLayerSettings'
import { usePreview3d } from './hooks/usePreview3d'
import { useProjectSettings } from './hooks/useProjectSettings'
import { createBackup, parseBackup, applyBackup } from './lib/backup'
import { loadTooling, saveTooling, resolveDefaultVBit, resolveLayerVBit, getVBits, getCoreBoxBits, largestFlatDiameter, FALLBACK_SIDE_GAP_IN } from './lib/bits'
import type { FlatBit, Tooling } from './lib/bits'
import { resolveImportedBits } from './lib/convertedFile'
import { loadDepths, saveDepths } from './lib/depthStorage'
import { saveBlob, chooseSaveTarget, baseName } from './lib/download'
import { exportConfig, exportDepthAttrs, guidePaths } from './lib/layerModel'
import { layersFromConverted, migrateLegacy, pickKnownLayers } from './lib/layerSettings'
import type { LayerMap } from './lib/layerSettings'
import { meshToBinaryStl } from './lib/stl'
import { remeshAsync } from './lib/heightfieldClient'
import { SHAPER_GUIDE_FILL } from './lib/shaperColors'
import type { StockBlock } from './lib/stockBlock'
import { buildOutputSvg, downloadSvg } from './lib/svgExporter'
import { parseSvg, SELECTABLE_CUT_TYPES } from './lib/svgParser'
import type { SvgPathInfo } from './lib/svgParser'
import { computePxPerMm, DEFAULT_DPI } from './lib/vcarve'
import type { Unit } from './lib/vcarve'
import { usePanels } from './lib/usePanels'

// three.js is large; load it only when the 3D view is first opened
const Viewer3D = lazy(() => import('./components/Viewer3D').then(m => ({ default: m.Viewer3D })))

/** The block as a rectangle in SVG px, for drawing on the 2D canvas. */
function blockRectPx(block: StockBlock, pxPerInch: number) {
  return { x: block.x * pxPerInch, y: block.y * pxPerInch, w: block.width * pxPerInch, h: block.height * pxPerInch }
}

/** Header button that shows or hides a side panel. */
function PanelToggle({ side, open, onClick }: { side: 'left' | 'right'; open: boolean; onClick: () => void }) {
  const label = side === 'left' ? 'layers' : 'settings'
  return (
    <button
      onClick={onClick}
      aria-pressed={open}
      aria-label={`${open ? 'Hide' : 'Show'} ${label} panel`}
      title={`${open ? 'Hide' : 'Show'} the ${label} panel`}
      className={[
        'flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg border transition-colors',
        open
          ? 'border-neutral-500 bg-neutral-700 text-neutral-100'
          : 'border-neutral-700 bg-neutral-900 text-neutral-400 hover:text-neutral-200',
      ].join(' ')}
    >
      <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
        <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
        {side === 'left' ? <path d="M6 2.75v10.5" /> : <path d="M10 2.75v10.5" />}
        {open && (side === 'left' ? <rect x="1.75" y="2.75" width="4.25" height="10.5" rx="1.5" fill="currentColor" stroke="none" opacity="0.55" /> : <rect x="10" y="2.75" width="4.25" height="10.5" rx="1.5" fill="currentColor" stroke="none" opacity="0.55" />)}
      </svg>
    </button>
  )
}

export default function App() {
  const panels = usePanels()

  // --- The loaded file ---
  const [svgText, setSvgText] = useState<string | null>(null)
  const [fileName, setFileName] = useState<string>('design.svg')
  const [rawPaths, setRawPaths] = useState<SvgPathInfo[]>([])
  const svgTextRef = useRef<string | null>(null)
  svgTextRef.current = svgText
  const geometry = useGeometry()

  // --- Settings: the bit library (global), the file's project settings, and each layer's ---
  const [tooling, setTooling] = useState<Tooling>(loadTooling)
  const toolingRef = useRef(tooling)
  toolingRef.current = tooling
  const project = useProjectSettings(fileName)
  const layerSettings = useLayerSettings(fileName)
  const { unit, dpi, passes } = project
  const defaultVBit = resolveDefaultVBit(tooling.bits, project.defaultVBitId)
  // The block's left/right/bottom gap: the largest flat bit in the catalog
  const sideGap = largestFlatDiameter(tooling.bits) ?? FALLBACK_SIDE_GAP_IN

  const pxPerUnit = useMemo(() => {
    if (!svgText) return DEFAULT_DPI / 25.4
    const pxMm = computePxPerMm(svgText, dpi)
    return unit === 'mm' ? pxMm : pxMm * 25.4
  }, [svgText, dpi, unit])

  // --- What follows from them: styles, statuses, generated passes, warnings ---
  const model = useCutModel({
    svgText, rawPaths, layers: layerSettings.layers, tooling, defaultVBitId: project.defaultVBitId,
    passes, unit, pxPerUnit, geometry,
  })
  const { paths, styles, selectedIds, cutStatuses, rings, isComputing } = model
  const vbitFor = useCallback(
    (id: string) => resolveLayerVBit(tooling.bits, project.defaultVBitId, layerSettings.layers[id]?.vbit),
    [tooling.bits, project.defaultVBitId, layerSettings.layers]
  )

  // --- View state ---
  const [previewMode, setPreviewMode] = useState<'design' | 'shaper' | '3d'>('design')
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [showBlock, setShowBlock] = useState(true)
  const [exportingStl, setExportingStl] = useState(false)
  // The design's extent, measured for the rulers
  const [artwork, setArtwork] = useState<ArtworkBounds | null>(null)

  const preview = usePreview3d({
    previewMode, svgText, paths, rings, cutStatuses, isComputing, tooling, vbitFor, unit, pxPerUnit,
    getPathContours: geometry.getPathContours, liveUpdate: project.liveUpdate, stockMode: project.stockMode,
    blockBasis: project.blockBasis, hideWaste: project.hideWaste, sideGap, focusedId, hoveredId,
  })

  // The block outlined on the 2D canvas, memoized so the canvas isn't redrawn on every keystroke
  const blockRect = useMemo(
    () => (showBlock && preview.blockInfo ? blockRectPx(preview.blockInfo, unit === 'in' ? pxPerUnit : pxPerUnit * 25.4) : null),
    [showBlock, preview.blockInfo, unit, pxPerUnit]
  )

  // Short-lived message shown in the header (e.g. after loading a converted file)
  const [note, setNote] = useState<string | null>(null)
  const noteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showNote = useCallback((message: string) => {
    setNote(message)
    if (noteTimerRef.current) clearTimeout(noteTimerRef.current)
    noteTimerRef.current = setTimeout(() => setNote(null), 9000)
  }, [])

  // --- Load a file ---
  const handleFile = useCallback((text: string, name: string) => {
    const { stampedSvgText, paths: extracted, imported } = parseSvg(text)
    const known = new Set(extracted.map(p => p.id))
    const stored = loadDepths(name)

    setFileName(name)
    setSvgText(stampedSvgText)
    setRawPaths(extracted)
    geometry.load(stampedSvgText)
    preview.reset()
    setArtwork(null)

    let unitV: Unit = stored.unit ?? 'in'
    let dpiV = stored.dpi ?? DEFAULT_DPI
    let passesV = stored.passes ?? 4
    let defaultV = stored.defaultVBitId
    let layers: LayerMap

    if (imported) {
      // A converted file is the source of truth: its own settings override anything stored
      const cfg = imported.config
      if (cfg) {
        unitV = cfg.unit
        dpiV = cfg.dpi
        passesV = cfg.passes
      } else if (imported.passes) {
        passesV = imported.passes
      }
      if (!cfg) {
        const firstDepth = Object.values(imported.depthAttrs)[0]
        const m = firstDepth?.match(/(mm|in)\s*$/i)
        if (m) unitV = m[1].toLowerCase() as Unit
      }
      let resolved: ReturnType<typeof resolveImportedBits> | null = null
      if (cfg) {
        resolved = resolveImportedBits(toolingRef.current, cfg)
        setTooling(resolved.tooling)
        saveTooling(resolved.tooling)
        defaultV = resolved.defaultVBitId
      }
      layers = layersFromConverted(extracted, imported, unitV, resolved)
      const carved = Object.values(layers).filter(l => l.style === 'vcarve').length
      const depths = Object.values(layers).filter(l => l.depth).length
      showNote(
        `Loaded a converted file: ${carved} v-carved ${carved === 1 ? 'layer' : 'layers'}, ` +
        `${depths} cut ${depths === 1 ? 'depth' : 'depths'}, ${passesV} passes` +
        (cfg ? '' : ' (older export: depth offsets and bits not recorded)')
      )
    } else {
      const isCoreBit = (id: string) => toolingRef.current.bits.some(b => b.kind === 'corebox' && b.id === id)
      layers = stored.legacy ? migrateLegacy(stored.legacy, extracted, isCoreBit) : pickKnownLayers(stored.layers, known)
      setNote(null)
    }

    layerSettings.replaceAll(layers)
    project.load({ defaultVBitId: defaultV, passes: passesV, unit: unitV, dpi: dpiV, stored })
    // Make converted or migrated values stick for next time (a layer set to {} is cleared)
    if (imported || stored.legacy) {
      const cleared = Object.fromEntries(Object.keys(stored.layers).map(id => [id, {}]))
      saveDepths(name, { layers: { ...cleared, ...layers }, passes: passesV, unit: unitV, dpi: dpiV, defaultVBitId: defaultV })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNote])

  // --- Layer actions ---
  const handleStyle = useCallback((id: string, style: 'straight' | 'vcarve' | 'rounded') => {
    const p = paths.find(x => x.id === id)
    if (p) layerSettings.setStyle(p, style)
  }, [paths, layerSettings.setStyle]) // eslint-disable-line react-hooks/exhaustive-deps
  const handleCutType = useCallback((id: string, type: SvgPathInfo['cutType']) => {
    const p = rawPaths.find(x => x.id === id)
    if (p) layerSettings.setCutType(p, type)
  }, [rawPaths, layerSettings.setCutType]) // eslint-disable-line react-hooks/exhaustive-deps
  // Cmd/Ctrl-click on the canvas: V-carve a layer, or stop
  const handleTogglePath = useCallback((id: string) => handleStyle(id, styles.get(id) === 'vcarve' ? 'straight' : 'vcarve'), [handleStyle, styles])

  const handleTooling = useCallback((t: Tooling) => {
    setTooling(t)
    saveTooling(t)
  }, [])

  // --- Design extent for the rulers: the bounding box of every cuttable layer's path ---
  useEffect(() => {
    if (!project.showRuler || !svgText) return
    let cancelled = false
    ;(async () => {
      let box: ArtworkBounds | null = null
      for (const p of paths) {
        if (!SELECTABLE_CUT_TYPES.has(p.cutType)) continue
        const contours = await geometry.getPathContours(p)
        if (cancelled) return
        for (const contour of contours ?? []) {
          for (const pt of contour) {
            if (!box) box = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y }
            else {
              if (pt.x < box.x0) box.x0 = pt.x
              if (pt.y < box.y0) box.y0 = pt.y
              if (pt.x > box.x1) box.x1 = pt.x
              if (pt.y > box.y1) box.y1 = pt.y
            }
          }
        }
      }
      if (!cancelled) setArtwork(box)
    })()
    return () => { cancelled = true }
  }, [project.showRuler, svgText, paths, geometry.getPathContours]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- Settings backup ---
  const handleExportBackup = () => {
    const stamp = new Date().toISOString().slice(0, 10)
    void saveBlob(
      new Blob([JSON.stringify(createBackup(), null, 2)], { type: 'application/json' }),
      `fake-v-carver-settings-${stamp}.json`,
      'json'
    )
  }

  const handleImportBackup = (text: string) => {
    const backup = parseBackup(text)
    if (!backup) {
      showNote("That file isn't a Fake V-Carver settings backup.")
      return
    }
    const { files } = applyBackup(backup)
    setTooling(loadTooling())
    // Re-read the loaded file's stored work, now that it may have changed
    if (svgTextRef.current) handleFile(svgTextRef.current, fileName)
    showNote(`Imported settings: bit library and ${files} saved ${files === 1 ? 'file' : 'files'}.`)
  }

  // --- Export ---
  /** STL export uses a lighter mesh than the display (about a million triangles) to keep files manageable. */
  const handleExportStl = async () => {
    const current = preview.view3dRef.current?.value
    if (!current) return
    // Ask where to save first: building the mesh takes long enough that the browser would no longer
    // allow a Save dialog afterwards
    const target = await chooseSaveTarget(`${baseName(fileName)}-3d.stl`, 'stl')
    if (!target) return
    setExportingStl(true)
    try {
      const mesh = await remeshAsync(current.result, current.width, current.height, current.thickness, project.hideWaste, 400_000).promise
      await target.write(new Blob([meshToBinaryStl(mesh)], { type: 'model/stl' }))
    } catch (err) {
      console.error('STL export failed', err)
    } finally {
      setExportingStl(false)
    }
  }

  // Encoded cut depths (shaper:cutDepth) for layers cut as drawn, e.g. "0.25in"
  const depthAttrs = useMemo(
    () => exportDepthAttrs(paths, layerSettings.layers, styles, unit),
    [paths, layerSettings.layers, styles, unit]
  )

  const handleDownload = () => {
    if (!svgText) return
    const config = exportConfig({
      paths, layers: layerSettings.layers, styles, statuses: cutStatuses, tooling, defaultVBit, unit, dpi, passes,
    })
    const outputSvg = buildOutputSvg(model.paintedSvgText ?? svgText, rings, guidePaths(paths, styles), paths, depthAttrs, config)
    void downloadSvg(outputSvg, fileName)
  }

  // There is something to export if any layer is v-carved or has a depth encoded. Wait for fresh rings first.
  const canDownload = (rings.length > 0 || depthAttrs.size > 0) && !isComputing

  // ---- Render ----
  if (!svgText) {
    return (
      <div className="flex flex-col min-h-screen">
        <header className="px-6 py-4 border-b border-neutral-800 flex items-center gap-3">
          <span className="text-lg font-semibold text-neutral-100">Fake V-Carver</span>
          <span className="text-xs text-neutral-500">SVG depth encoder for Shaper Origin</span>
        </header>
        <DropZone onFile={handleFile} />
      </div>
    )
  }

  return (
    <div className="flex flex-col h-dvh overflow-hidden">
      <header className="flex-shrink-0 px-3 sm:px-6 py-2 sm:py-3 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto sm:gap-3">
          <PanelToggle side="left" open={panels.leftOpen} onClick={() => panels.toggle('left')} />
          <span className="text-base font-semibold text-neutral-100">Fake V-Carver</span>
          <span className="hidden sm:inline truncate text-xs text-neutral-500">{fileName}</span>
          {note && <span className="hidden lg:inline text-xs text-emerald-400">{note}</span>}
          {/* On small screens the settings button sits on the first row, opposite the layers button */}
          <span className="ml-auto sm:hidden">
            <PanelToggle side="right" open={panels.rightOpen} onClick={() => panels.toggle('right')} />
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <div
            className="flex rounded-lg overflow-hidden border border-neutral-600 text-xs font-medium"
            role="tablist"
            aria-label="Preview mode"
          >
            {([
              ['design', 'Design', 'Design preview'],
              ['shaper', 'Shaper', 'Shaper Origin color encoding preview'],
              ['3d', '3D', 'Simulated cut result on the stock'],
            ] as const).map(([mode, label, tip]) => (
              <button
                key={mode}
                role="tab"
                aria-selected={previewMode === mode}
                onClick={() => setPreviewMode(mode)}
                title={tip}
                className={[
                  'flex items-center gap-1.5 px-3 py-1.5 transition-colors',
                  previewMode === mode
                    ? 'bg-neutral-100 text-neutral-900'
                    : 'bg-neutral-800 text-neutral-400 hover:text-neutral-200',
                ].join(' ')}
              >
                {mode === 'shaper' && (
                  <span className="inline-block w-2 h-2 rounded-full" style={{ backgroundColor: SHAPER_GUIDE_FILL }} />
                )}
                {label}
              </button>
            ))}
          </div>
          <button
            onClick={() => {
              setSvgText(null)
              setRawPaths([])
              layerSettings.replaceAll({})
              geometry.load(null)
            }}
            className="text-xs text-neutral-400 hover:text-neutral-200 transition-colors"
          >
            <span className="sm:hidden">New file</span>
            <span className="hidden sm:inline">Load new file</span>
          </button>
          <button
            onClick={handleDownload}
            disabled={!canDownload}
            title={canDownload ? undefined : 'Nothing to export yet: enter a cut depth or v-carve a layer'}
            className={[
              'px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg text-sm font-medium transition-colors',
              canDownload
                ? 'bg-blue-600 hover:bg-blue-500 text-white'
                : 'bg-neutral-700 text-neutral-500 cursor-not-allowed',
            ].join(' ')}
          >
            Download<span className="hidden sm:inline"> SVG</span>
          </button>
          <span className="hidden sm:inline-flex">
            <PanelToggle side="right" open={panels.rightOpen} onClick={() => panels.toggle('right')} />
          </span>
        </div>
      </header>

      {/* On small screens the header note has no room, so it gets its own line */}
      {note && <p className="lg:hidden flex-shrink-0 px-3 sm:px-6 py-1 text-xs text-emerald-400 border-b border-neutral-800">{note}</p>}

      {/* Panels sit beside the canvas on wide screens and float over it on narrow ones */}
      <div className="relative flex flex-1 overflow-hidden">
        {!panels.isWide && (panels.leftOpen || panels.rightOpen) && (
          <div
            className="absolute inset-0 z-20 bg-black/50"
            onClick={() => { panels.setOpen('left', false); panels.setOpen('right', false) }}
            aria-hidden="true"
          />
        )}
        <div
          className={[
            panels.leftOpen ? 'block' : 'hidden',
            'absolute inset-y-0 left-0 z-30 w-72 max-w-[85vw] bg-[#0f0f0f] shadow-2xl',
            'lg:static lg:z-auto lg:max-w-none lg:shadow-none lg:flex-shrink-0',
            'border-r border-neutral-800 overflow-y-auto p-5',
          ].join(' ')}
        >
          <LayersPanel
            paths={paths}
            layers={layerSettings.layers}
            styles={styles}
            cutStatuses={cutStatuses}
            warnings={model.warnings}
            unit={unit}
            vbits={getVBits(tooling.bits)}
            defaultVBit={defaultVBit}
            flatBits={tooling.bits.filter((b): b is FlatBit => b.kind === 'flat')}
            coreBoxBits={getCoreBoxBits(tooling.bits)}
            onChange={layerSettings.update}
            onStyle={handleStyle}
            onCutType={handleCutType}
            onHoverPath={setHoveredId}
            onFocusPath={setFocusedId}
          />
        </div>

        <div className="flex-1 min-w-0 p-2 sm:p-4 overflow-auto">
          {previewMode === '3d' ? (
            <Suspense fallback={<p className="p-4 text-sm text-neutral-500">Loading 3D view…</p>}>
              <Viewer3D
                data={preview.view3d}
                highlight={preview.highlight3d}
                hideWaste={project.hideWaste}
                onHideWaste={project.setHideWaste}
                liveUpdate={project.liveUpdate}
                onLiveUpdate={project.setLiveUpdate}
                stale={preview.stale}
                onRefresh={preview.refresh}
                busy={preview.busy || isComputing}
                busyLabel={preview.refining ? 'Refining detail…' : 'Updating…'}
                error={preview.error}
                skippedCount={preview.skippedCount}
                unit={unit}
                stockMode={project.stockMode}
                onStockMode={project.setStockMode}
                blockAvailable={preview.blockInfo !== null}
                onProbe={preview.handleProbe}
                onProbeHover={preview.setModelHoverId}
                fileBase={baseName(fileName)}
                onExportStl={handleExportStl}
                exportingStl={exportingStl}
              />
            </Suspense>
          ) : (
            <SvgCanvas
              svgText={model.paintedSvgText ?? svgText}
              paths={paths}
              selectedIds={selectedIds}
              rings={rings}
              isComputing={isComputing}
              previewMode={previewMode}
              hoveredId={focusedId ?? hoveredId}
              onTogglePath={handleTogglePath}
              block={blockRect}
              showRuler={project.showRuler}
              onToggleRuler={project.toggleRuler}
              artwork={artwork}
              pxPerUnit={pxPerUnit}
              unit={unit}
            />
          )}
        </div>

        <div
          className={[
            panels.rightOpen ? 'flex' : 'hidden',
            'absolute inset-y-0 right-0 z-30 w-72 max-w-[85vw] bg-[#0f0f0f] shadow-2xl flex-col gap-8',
            'lg:static lg:z-auto lg:max-w-none lg:shadow-none lg:flex-shrink-0',
            'border-l border-neutral-800 overflow-y-auto p-5',
          ].join(' ')}
        >
          <SettingsPanel
            tooling={tooling}
            onTooling={handleTooling}
            defaultVBitId={defaultVBit.id}
            onDefaultVBit={project.setDefaultVBitId}
            passes={passes}
            onPasses={project.setPasses}
            unit={unit}
            onUnit={project.setUnit}
            dpi={dpi}
            onDpi={project.setDpi}
            onExportBackup={handleExportBackup}
            onImportBackup={handleImportBackup}
            block={preview.blockInfo}
            blockBasis={project.blockBasis}
            onBlockBasis={project.setBlockBasis}
            showBlock={showBlock}
            onShowBlock={setShowBlock}
          />
          <div className="border-t border-neutral-800" />
          {isComputing ? (
            <p className="text-xs text-neutral-500">Computing…</p>
          ) : (
            <InfoPanel
              passes={model.passTable}
              maxInscribedRadiusPx={model.maxR}
              pxPerUnit={pxPerUnit}
              unit={unit}
              selectedCount={selectedIds.size}
            />
          )}
        </div>
      </div>
    </div>
  )
}
