import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Line2 } from 'three/examples/jsm/lines/Line2.js'
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import type { HeightfieldResult } from '../lib/heightfield'
import type { MeshData } from '../lib/heightfieldMesh'
import { drawCallCount, geometryFromMeshData } from '../lib/heightfieldGeometry'
import type { Unit } from '../lib/vcarve'
import type { Opaque } from '../lib/opaque'
import { chooseSaveTarget } from '../lib/download'
import { Checkbox } from './Checkbox'

export interface Viewer3DData {
  /** The simulation, kept so the mesh can be rebuilt without recomputing the cuts */
  result: HeightfieldResult
  mesh: MeshData
  width: number
  height: number
  thickness: number
  /** Where the displayed stock's top-left corner sits in SVG board inches (non-zero when cropped to the block) */
  origin: { x: number; y: number }
}

export interface Viewer3DHighlight {
  /** Polylines as interleaved x,y in inches (board coordinates, origin top-left) */
  contours: Float64Array[]
  closed: boolean
}

export interface ProbeResult {
  id: string
  title: string
  detail: string
}

interface Viewer3DProps {
  /** Wrapped so React's dev-mode prop diffing doesn't walk the huge arrays inside (see Opaque) */
  data: Opaque<Viewer3DData> | null
  /** Path outline to draw on top of the model (e.g. the hovered layer) */
  highlight: Opaque<Viewer3DHighlight> | null
  busy: boolean
  busyLabel: string
  error: string | null
  /** Layers that aren't being cut */
  skippedCount: number
  unit: Unit
  hideWaste: boolean
  onHideWaste: (v: boolean) => void
  /** Recompute automatically as values change; when off, changes wait for "Update" */
  liveUpdate: boolean
  onLiveUpdate: (v: boolean) => void
  /** Edits made since the model was last computed (only meaningful when live update is off) */
  stale: boolean
  onRefresh: () => void
  /** Which stock to show: the minimum block around the cuts, or the SVG's full area */
  stockMode: 'block' | 'full'
  onStockMode: (m: 'block' | 'full') => void
  blockAvailable: boolean
  /**
   * Looks up what is at a point on the stock's top face (board inches, origin top-left). Called only once the
   * pointer has rested, so it can afford to be a little slow.
   */
  onProbe: (xIn: number, yIn: number) => ProbeResult | null
  /** Reports the probed layer (null when the pointer moves away) so it can be outlined */
  onProbeHover: (id: string | null) => void
  /** File name (no extension) used for exported images */
  fileBase: string
  /** Builds and downloads an STL of the model */
  onExportStl: () => void
  exportingStl: boolean
}

type ViewPreset = 'angled' | 'top'

interface SceneRefs {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  controls: OrbitControls
  mesh: THREE.Mesh | null
  material: THREE.MeshStandardMaterial | null
  shadow: THREE.Mesh
  highlightGroup: THREE.Group
  lineMaterial: LineMaterial
  grain: { half: { value: THREE.Vector2 } }
  setView: (preset: ViewPreset, width: number, height: number, thickness: number) => void
  /** Request a redraw; the scene only renders when something changed */
  invalidate: () => void
  framedFor: string
  dims: { width: number; height: number; thickness: number }
}

/**
 * Procedural wood grain, layered over the vertex colors in the fragment shader so it stays sharp at
 * any mesh density. Grain runs along the board's width. Falls back to plain color if it fails to compile.
 */
const GRAIN_GLSL = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 s = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}
float woodTone(vec2 p) {
  float wobble = vnoise(vec2(p.x * 0.3, p.y * 1.4));
  float rings = 0.5 + 0.5 * sin(p.y * 7.0 + wobble * 7.0);
  rings = smoothstep(0.15, 0.85, rings);
  float fibers = vnoise(vec2(p.x * 3.0, p.y * 55.0));
  float streaks = vnoise(vec2(p.x * 0.8, p.y * 14.0));
  return clamp(0.05 + 0.6 * rings + 0.25 * fibers + 0.2 * streaks, 0.0, 1.0);
}
`

function makeStockMaterial(grain: { half: { value: THREE.Vector2 } }): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.82,
    metalness: 0,
    side: THREE.DoubleSide,
  })
  material.customProgramCacheKey = () => 'stock-grain'
  material.onBeforeCompile = shader => {
    shader.uniforms.uHalf = grain.half
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vBoardXZ;\nuniform vec2 uHalf;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBoardXZ = position.xz + uHalf;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vBoardXZ;\n${GRAIN_GLSL}`)
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= mix(0.66, 1.18, woodTone(vBoardXZ));')
  }
  return material
}

function fmtDim(inches: number, unit: Unit): string {
  return unit === 'mm' ? `${(inches * 25.4).toFixed(1)}` : `${parseFloat(inches.toFixed(3))}`
}

/** Soft radial shadow texture drawn under the stock so see-through holes read clearly. */
function makeShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const g = canvas.getContext('2d')!
  const grad = g.createRadialGradient(64, 64, 20, 64, 64, 64)
  grad.addColorStop(0, 'rgba(0,0,0,0.65)')
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 128, 128)
  return new THREE.CanvasTexture(canvas)
}

export function Viewer3D({
  data: dataBox, highlight: highlightBox, busy, busyLabel, error, skippedCount, unit,
  hideWaste, onHideWaste, liveUpdate, onLiveUpdate, stale, onRefresh,
  stockMode, onStockMode, blockAvailable, onProbe, onProbeHover, fileBase, onExportStl, exportingStl,
}: Viewer3DProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<SceneRefs | null>(null)
  const data = dataBox?.value ?? null
  const highlight = highlightBox?.value ?? null
  const hasWaste = !!data?.result.part
  const [contextLost, setContextLost] = useState(false)
  const [noWebGl, setNoWebGl] = useState(false)
  const [tip, setTip] = useState<{ x: number; y: number; result: ProbeResult } | null>(null)
  // Latest callbacks/data for the long-lived pointer handler below
  const probeRef = useRef({ onProbe, onProbeHover, data })
  probeRef.current = { onProbe, onProbeHover, data }

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    // Browsers without WebGL (or with it switched off) throw here; show a message instead of blanking the app
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true })
    } catch {
      setNoWebGl(true)
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    host.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#0d0d0f')
    scene.add(new THREE.HemisphereLight('#fff6e8', '#3a2a1a', 1.0))
    const sun = new THREE.DirectionalLight('#fffaf0', 2.4)
    sun.position.set(-1.2, 2, 1.4)
    scene.add(sun)
    const fill = new THREE.DirectionalLight('#b8c8ff', 0.5)
    fill.position.set(1.5, 0.6, -1)
    scene.add(fill)
    // Light from below so the underside of the stock isn't black
    const under = new THREE.DirectionalLight('#ffe9cf', 1.6)
    under.position.set(0.6, -2, 0.8)
    scene.add(under)

    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: makeShadowTexture(), transparent: true, depthWrite: false })
    )
    shadow.rotation.x = -Math.PI / 2
    shadow.position.y = -0.004
    scene.add(shadow)

    const highlightGroup = new THREE.Group()
    scene.add(highlightGroup)
    const lineMaterial = new LineMaterial({
      color: 0xfacc15,
      linewidth: 3,
      depthTest: false,
      transparent: true,
    })
    const grain = { half: { value: new THREE.Vector2(1, 1) } }

    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 2000)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true

    const setView = (preset: ViewPreset, width: number, height: number, thickness: number) => {
      // Distance that fits the stock in view for the current aspect ratio. Seen at an angle the front face
      // takes up screen height too, which matters when the stock is thick compared with its size.
      const vFov = (camera.fov * Math.PI) / 180
      const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect)
      const seenHeight = preset === 'top' ? height : height + thickness
      const fit = Math.max(seenHeight / 2 / Math.tan(vFov / 2), width / 2 / Math.tan(hFov / 2)) * 1.15
      // Aim at the middle of the block, not its bottom face
      const targetY = thickness / 2
      if (preset === 'top') camera.position.set(0, targetY + fit, 0.001)
      else camera.position.set(0, targetY + fit * 0.78, fit * 0.62)
      controls.target.set(0, targetY, 0)
      controls.update()
    }

    const refs: SceneRefs = {
      renderer, scene, camera, controls, mesh: null, material: null, shadow, highlightGroup, lineMaterial, grain,
      setView, invalidate: () => {}, framedFor: '', dims: { width: 1, height: 1, thickness: 1 },
    }
    sceneRef.current = refs

    // If the grain shader fails to compile, fall back to plain vertex colors so the model still renders
    renderer.debug.onShaderError = () => {
      const m = refs.material
      if (!m) return
      m.onBeforeCompile = () => {}
      m.customProgramCacheKey = () => 'stock-plain'
      m.needsUpdate = true
    }

    const resize = () => {
      const w = host.clientWidth, h = host.clientHeight
      if (w === 0 || h === 0) return
      renderer.setSize(w, h)
      lineMaterial.resolution.set(w, h)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    const observer = new ResizeObserver(() => {
      resize()
      refs.invalidate()
    })
    observer.observe(host)
    resize()

    // Render on demand: a multi-million-triangle scene is expensive, so only draw when something changed
    let raf = 0
    let dirty = true
    const invalidate = () => { dirty = true }
    refs.invalidate = invalidate
    controls.addEventListener('change', invalidate)
    const loop = () => {
      const moved = controls.update() // also true while damping settles
      if (moved || dirty) {
        dirty = false
        renderer.render(scene, camera)
      }
      raf = requestAnimationFrame(loop)
    }
    loop()

    const onDouble = () => setView('angled', refs.dims.width, refs.dims.height, refs.dims.thickness)
    renderer.domElement.addEventListener('dblclick', onDouble)

    // The GPU can drop the context under memory pressure; let it restore instead of leaving a dead canvas
    const onLost = (e: Event) => { e.preventDefault(); setContextLost(true) }
    const onRestored = () => { setContextLost(false); invalidate() }
    renderer.domElement.addEventListener('webglcontextlost', onLost)
    renderer.domElement.addEventListener('webglcontextrestored', onRestored)

    // Hover probe: once the pointer rests on the stock, report which layer's cut is under it
    const raycaster = new THREE.Raycaster()
    const ndc = new THREE.Vector2()
    const hit = new THREE.Vector3()
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    let probing = false
    const clearProbe = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = null
      if (probing) {
        probing = false
        setTip(null)
        probeRef.current.onProbeHover(null)
      }
    }
    const onMove = (e: PointerEvent) => {
      clearProbe()
      if (e.buttons !== 0) return // orbiting or panning
      const rect = renderer.domElement.getBoundingClientRect()
      const cx = e.clientX - rect.left, cy = e.clientY - rect.top
      idleTimer = setTimeout(() => {
        const d = probeRef.current.data
        if (!d) return
        ndc.set((cx / rect.width) * 2 - 1, -(cy / rect.height) * 2 + 1)
        raycaster.setFromCamera(ndc, camera)
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -d.thickness)
        if (!raycaster.ray.intersectPlane(plane, hit)) return
        const xIn = hit.x + d.width / 2, yIn = hit.z + d.height / 2
        if (xIn < 0 || yIn < 0 || xIn > d.width || yIn > d.height) return
        const result = probeRef.current.onProbe(xIn, yIn)
        if (!result) return
        probing = true
        setTip({ x: cx, y: cy, result })
        probeRef.current.onProbeHover(result.id)
      }, 220)
    }
    renderer.domElement.addEventListener('pointermove', onMove)
    renderer.domElement.addEventListener('pointerleave', clearProbe)
    renderer.domElement.addEventListener('pointerdown', clearProbe)
    renderer.domElement.addEventListener('wheel', clearProbe)

    return () => {
      cancelAnimationFrame(raf)
      controls.removeEventListener('change', invalidate)
      observer.disconnect()
      renderer.domElement.removeEventListener('dblclick', onDouble)
      renderer.domElement.removeEventListener('webglcontextlost', onLost)
      renderer.domElement.removeEventListener('webglcontextrestored', onRestored)
      renderer.domElement.removeEventListener('pointermove', onMove)
      renderer.domElement.removeEventListener('pointerleave', clearProbe)
      renderer.domElement.removeEventListener('pointerdown', clearProbe)
      renderer.domElement.removeEventListener('wheel', clearProbe)
      if (idleTimer) clearTimeout(idleTimer)
      controls.dispose()
      refs.mesh?.geometry.dispose()
      ;refs.material?.dispose()
      lineMaterial.dispose()
      shadow.geometry.dispose()
      ;(shadow.material as THREE.MeshBasicMaterial).map?.dispose()
      ;(shadow.material as THREE.Material).dispose()
      renderer.dispose()
      renderer.domElement.remove()
      sceneRef.current = null
    }
  }, [])

  useEffect(() => {
    const refs = sceneRef.current
    if (!refs || !data) return

    if (refs.mesh) {
      refs.scene.remove(refs.mesh)
      refs.mesh.geometry.dispose()
    }
    const geometry = geometryFromMeshData(data.mesh, data.width, data.height, data.thickness)
    const material = refs.material ?? makeStockMaterial(refs.grain)
    refs.material = material
    refs.grain.half.value.set(data.width / 2, data.height / 2)
    const calls = drawCallCount(data.mesh)
    refs.mesh = new THREE.Mesh(geometry, calls > 1 ? Array<THREE.Material>(calls).fill(material) : material)
    refs.scene.add(refs.mesh)

    refs.dims = { width: data.width, height: data.height, thickness: data.thickness }
    refs.shadow.scale.set(data.width * 1.25, data.height * 1.25, 1)

    // Re-frame the camera only when the stock size changes, so edits don't reset the view
    const key = `${data.width.toFixed(3)}x${data.height.toFixed(3)}`
    if (refs.framedFor !== key) {
      refs.framedFor = key
      refs.setView('angled', data.width, data.height, data.thickness)
    }
    refs.invalidate()
  }, [data])

  // Outline of the hovered/focused layer, drawn on top of the model
  useEffect(() => {
    const refs = sceneRef.current
    if (!refs) return
    const group = refs.highlightGroup
    for (const child of [...group.children]) {
      group.remove(child)
      ;(child as Line2).geometry.dispose()
    }
    if (!highlight || !data) return

    const lift = data.thickness + 0.003
    for (const pts of highlight.contours) {
      const n = pts.length / 2
      if (n < 2) continue
      const count = highlight.closed ? n + 1 : n
      const positions = new Float32Array(count * 3)
      for (let i = 0; i < count; i++) {
        const k = i % n
        positions[i * 3] = pts[k * 2] - data.origin.x - data.width / 2
        positions[i * 3 + 1] = lift
        positions[i * 3 + 2] = pts[k * 2 + 1] - data.origin.y - data.height / 2
      }
      const geometry = new LineGeometry()
      geometry.setPositions(positions)
      const line = new Line2(geometry, refs.lineMaterial)
      line.renderOrder = 10
      group.add(line)
    }
    refs.invalidate()
  }, [highlight, data])

  // Snapshot of the current view (without the hover outline), downloaded as a PNG
  const exportPng = async () => {
    if (!sceneRef.current) return // no renderer (e.g. WebGL unavailable): nothing to capture
    // Pick the file first, while the click still counts as a user gesture
    const target = await chooseSaveTarget(`${fileBase}-3d.png`, 'png')
    const refs = sceneRef.current
    if (!target || !refs) return
    const wasVisible = refs.highlightGroup.visible
    refs.highlightGroup.visible = false
    // Render and read back in the same task so the drawing buffer is still valid
    refs.renderer.render(refs.scene, refs.camera)
    refs.renderer.domElement.toBlob(blob => {
      if (blob) void target.write(blob)
    }, 'image/png')
    refs.highlightGroup.visible = wasVisible
    refs.invalidate()
  }

  const presetBtn =
    'px-2.5 py-1 text-xs text-neutral-300 hover:text-white hover:bg-neutral-700/80 transition-colors'

  return (
    <div className="relative w-full h-full rounded-lg overflow-hidden bg-[#0d0d0f]">
      <div ref={hostRef} className="absolute inset-0" />

      {tip && (
        <div
          key={tip.result.id}
          className="tip-in pointer-events-none absolute z-10 max-w-64 rounded-md border border-neutral-700 bg-neutral-950/95 px-2.5 py-1.5 text-xs shadow-lg"
          style={{ left: Math.min(tip.x + 14, (hostRef.current?.clientWidth ?? 9999) - 260), top: tip.y + 16 }}
        >
          <div className="font-medium text-neutral-100">{tip.result.title}</div>
          <div className="text-neutral-400">{tip.result.detail}</div>
        </div>
      )}

      <div className="absolute top-3 left-3 flex flex-col items-start gap-2 pointer-events-none">
        {data && (
          <span className="rounded-md bg-neutral-950/80 border border-neutral-800 px-2.5 py-1 text-xs text-neutral-400 font-mono">
            {fmtDim(data.width, unit)} × {fmtDim(data.height, unit)} × {fmtDim(data.thickness, unit)} {unit}
          </span>
        )}
        {skippedCount > 0 && (
          <span className="rounded-md border border-amber-500/40 bg-neutral-950/85 px-3 py-1.5 text-xs text-amber-300">
            {skippedCount} {skippedCount === 1 ? "layer isn't" : "layers aren't"} being cut — see the Layers panel
          </span>
        )}
      </div>

      <div className="absolute top-3 right-3 flex flex-col items-end gap-2">
        <div className="flex rounded-md overflow-hidden border border-neutral-700 bg-neutral-900/85 divide-x divide-neutral-700">
          <button className={presetBtn} onClick={() => data && sceneRef.current?.setView('angled', data.width, data.height, data.thickness)}>
            Angled
          </button>
          <button className={presetBtn} onClick={() => data && sceneRef.current?.setView('top', data.width, data.height, data.thickness)}>
            Top
          </button>
        </div>
        <div className="flex items-center rounded-md border border-neutral-700 bg-neutral-900/85 divide-x divide-neutral-700 overflow-hidden text-xs">
          <span className="px-2.5 py-1 text-neutral-500">Stock</span>
          {([
            ['block', 'Block', 'The smallest block that fits the cuts, with a border on every side'],
            ['full', 'Full', "The SVG's whole area"],
          ] as const).map(([mode, label, tip]) => (
            <button
              key={mode}
              onClick={() => onStockMode(mode)}
              disabled={mode === 'block' && !blockAvailable}
              title={tip}
              className={[
                'px-2.5 py-1 transition-colors disabled:text-neutral-600 disabled:cursor-not-allowed',
                stockMode === mode ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-300 hover:text-white hover:bg-neutral-700/80',
              ].join(' ')}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 rounded-md border border-neutral-700 bg-neutral-900/85 px-2.5 py-1.5 text-xs text-neutral-200">
          <label
            className="flex items-center gap-2 cursor-pointer"
            title="Recompute automatically as values change. Turn off to batch edits and update when ready."
          >
            <Checkbox checked={liveUpdate} onChange={onLiveUpdate} aria-label="Live update" />
            Live update
          </label>
          {!liveUpdate && (
            <button
              onClick={onRefresh}
              disabled={!stale && !busy}
              className={[
                'ml-1 rounded px-2 py-0.5 font-medium transition-colors',
                stale ? 'bg-blue-600 text-white hover:bg-blue-500' : 'bg-neutral-800 text-neutral-500 cursor-default',
              ].join(' ')}
            >
              {stale ? 'Update' : 'Up to date'}
            </button>
          )}
        </div>
        <div className="flex items-center rounded-md border border-neutral-700 bg-neutral-900/85 divide-x divide-neutral-700 overflow-hidden">
          <span className="px-2.5 py-1 text-xs text-neutral-500">Export</span>
          <button className={presetBtn} onClick={exportPng} disabled={!data} title="Download a PNG of the current view">
            PNG
          </button>
          <button
            className={presetBtn}
            onClick={onExportStl}
            disabled={!data || busy || exportingStl}
            title="Download the model as an STL (millimetres, Z up). Honors Hide waste."
          >
            {exportingStl ? 'Building…' : 'STL'}
          </button>
        </div>
        <label
          className={[
            'flex items-center gap-2 rounded-md border border-neutral-700 bg-neutral-900/85 px-2.5 py-1.5 text-xs',
            hasWaste ? 'text-neutral-200 cursor-pointer' : 'text-neutral-600 cursor-not-allowed',
          ].join(' ')}
          title={hasWaste ? 'Hide the stock outside the through-cut exterior outline' : 'Needs an exterior layer cut all the way through'}
        >
          <Checkbox checked={hideWaste && hasWaste} disabled={!hasWaste} onChange={onHideWaste} aria-label="Hide waste" />
          Hide waste
        </label>
      </div>

      {noWebGl && (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <p className="max-w-sm rounded-lg border border-red-500/40 bg-neutral-950/90 px-4 py-3 text-sm text-red-300">
            The 3D view needs WebGL, and this browser couldn't start it. Check that hardware acceleration is turned on,
            then reload.
          </p>
        </div>
      )}

      {contextLost && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <p className="rounded-lg border border-amber-500/40 bg-neutral-950/90 px-4 py-3 text-sm text-amber-300">
            The graphics context was lost (likely GPU memory). Restoring…
          </p>
        </div>
      )}

      {error && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <p className="rounded-lg border border-red-500/40 bg-neutral-950/90 px-4 py-3 text-sm text-red-300">{error}</p>
        </div>
      )}

      {busy && (
        <div className="absolute bottom-3 right-3 flex items-center gap-2 rounded-md bg-neutral-900/85 border border-neutral-700 px-3 py-1.5 text-xs text-neutral-200 pointer-events-none">
          <svg className="w-4 h-4 text-blue-400 animate-spin" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          {busyLabel}
        </div>
      )}

      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 pointer-events-none">
        <span className="text-xs text-neutral-600 bg-neutral-950/70 px-2 py-1 rounded">
          Drag to orbit · Scroll to zoom · Right-drag to pan · Double-click to reset
        </span>
      </div>
    </div>
  )
}
