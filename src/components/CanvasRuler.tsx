import { fmtLength } from '../lib/bits'
import { formatRulerValue, pickStep, ticksBetween } from '../lib/ruler'
import type { Unit } from '../lib/vcarve'

/** Bounding box in SVG px. */
export interface ArtworkBounds {
  x0: number
  y0: number
  x1: number
  y1: number
}

interface CanvasRulerProps {
  /** Current pan and zoom: SVG px at the viewport's top-left, and screen px per SVG px */
  view: { scale: number; originX: number; originY: number }
  /** Viewport size in screen px */
  width: number
  height: number
  /** SVG px per display unit (inch or mm) */
  pxPerUnit: number
  unit: Unit
  /** The design's extent; zero on both rulers is its top-left corner */
  artwork: ArtworkBounds | null
  /** The canvas has a light background (Shaper preview) */
  light: boolean
}

const TOP = 22 // height of the top ruler
const LEFT = 30 // width of the left ruler
const ACCENT = '#10b981'

/**
 * Rulers along the top and left of the canvas, following pan and zoom. Zero is the artwork's top-left corner,
 * so the distance from zero to the far end of the shaded band is the design's width and height.
 */
export function CanvasRuler({ view, width, height, pxPerUnit, unit, artwork, light }: CanvasRulerProps) {
  const { scale, originX, originY } = view
  const zeroX = artwork?.x0 ?? 0
  const zeroY = artwork?.y0 ?? 0
  const screenPxPerUnit = pxPerUnit * scale
  const step = pickStep(unit, screenPxPerUnit)

  // Screen position of a ruler value, and the visible value range
  const sx = (value: number) => (zeroX + value * pxPerUnit - originX) * scale
  const sy = (value: number) => (zeroY + value * pxPerUnit - originY) * scale
  const valueAtX = (screenX: number) => (originX + screenX / scale - zeroX) / pxPerUnit
  const valueAtY = (screenY: number) => (originY + screenY / scale - zeroY) / pxPerUnit

  const xTicks = ticksBetween(valueAtX(LEFT), valueAtX(width), step)
  const yTicks = ticksBetween(valueAtY(TOP), valueAtY(height), step)

  const bg = light ? 'rgba(245,245,245,0.94)' : 'rgba(20,20,22,0.92)'
  const line = light ? '#737373' : '#737373'
  const text = light ? '#404040' : '#a3a3a3'

  // The artwork's extent on each ruler, clamped to the visible part
  const bandX = artwork
    ? { from: Math.max(LEFT, sx(0)), to: Math.min(width, sx((artwork.x1 - artwork.x0) / pxPerUnit)) }
    : null
  const bandY = artwork
    ? { from: Math.max(TOP, sy(0)), to: Math.min(height, sy((artwork.y1 - artwork.y0) / pxPerUnit)) }
    : null

  const pxPerInch = unit === 'in' ? pxPerUnit : pxPerUnit * 25.4
  const widthIn = artwork ? (artwork.x1 - artwork.x0) / pxPerInch : 0
  const heightIn = artwork ? (artwork.y1 - artwork.y0) / pxPerInch : 0
  const other: Unit = unit === 'in' ? 'mm' : 'in'

  return (
    <>
      <svg
        className="absolute inset-0 pointer-events-none"
        width={width}
        height={height}
        aria-label="Rulers"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fontSize="10"
      >
        {/* Bars */}
        <rect x={LEFT} y={0} width={Math.max(0, width - LEFT)} height={TOP} fill={bg} />
        <rect x={0} y={TOP} width={LEFT} height={Math.max(0, height - TOP)} fill={bg} />
        <line x1={LEFT} y1={TOP} x2={width} y2={TOP} stroke={line} strokeWidth={1} />
        <line x1={LEFT} y1={TOP} x2={LEFT} y2={height} stroke={line} strokeWidth={1} />

        {/* The design's extent */}
        {bandX && bandX.to > bandX.from && (
          <>
            <rect x={bandX.from} y={0} width={bandX.to - bandX.from} height={TOP} fill={ACCENT} opacity={0.16} />
            <rect x={bandX.from} y={TOP - 3} width={bandX.to - bandX.from} height={3} fill={ACCENT} />
          </>
        )}
        {bandY && bandY.to > bandY.from && (
          <>
            <rect x={0} y={bandY.from} width={LEFT} height={bandY.to - bandY.from} fill={ACCENT} opacity={0.16} />
            <rect x={LEFT - 3} y={bandY.from} width={3} height={bandY.to - bandY.from} fill={ACCENT} />
          </>
        )}

        {/* Top ruler ticks */}
        {xTicks.map(t => {
          const x = sx(t.value)
          return (
            <g key={`x${t.value}`}>
              <line x1={x} y1={TOP} x2={x} y2={TOP - (t.major ? 10 : 5)} stroke={line} strokeWidth={1} />
              {t.major && <text x={x + 3} y={10} fill={text}>{formatRulerValue(t.value, unit)}</text>}
            </g>
          )
        })}

        {/* Left ruler ticks, with labels turned to read upward */}
        {yTicks.map(t => {
          const y = sy(t.value)
          return (
            <g key={`y${t.value}`}>
              <line x1={LEFT} y1={y} x2={LEFT - (t.major ? 10 : 5)} y2={y} stroke={line} strokeWidth={1} />
              {t.major && (
                <text transform={`translate(11 ${y - 3}) rotate(-90)`} fill={text}>
                  {formatRulerValue(t.value, unit)}
                </text>
              )}
            </g>
          )
        })}

        {/* Corner */}
        <rect x={0} y={0} width={LEFT} height={TOP} fill={bg} />
        <line x1={0} y1={TOP} x2={LEFT} y2={TOP} stroke={line} strokeWidth={1} />
        <line x1={LEFT} y1={0} x2={LEFT} y2={TOP} stroke={line} strokeWidth={1} />
        <text x={LEFT / 2} y={TOP / 2 + 3} textAnchor="middle" fill={ACCENT} fontWeight="bold">{unit}</text>
      </svg>

      {artwork && (
        <div
          className={[
            'absolute pointer-events-none rounded px-2 py-1 text-xs font-mono',
            light ? 'bg-neutral-100/90 text-neutral-800 border border-neutral-300' : 'bg-neutral-950/80 text-neutral-200 border border-neutral-800',
          ].join(' ')}
          style={{ left: LEFT + 10, top: TOP + 10 }}
          data-testid="design-size"
        >
          <span className="text-emerald-500">Design</span> {fmtLength(widthIn, unit)} × {fmtLength(heightIn, unit)}
          <span className={light ? 'text-neutral-500' : 'text-neutral-500'}>
            {' '}· {fmtLength(widthIn, other)} × {fmtLength(heightIn, other)}
          </span>
        </div>
      )}
    </>
  )
}
