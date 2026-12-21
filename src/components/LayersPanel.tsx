import { useEffect, useMemo, useRef, useState } from 'react'
import type { CutType, SvgPathInfo } from '../lib/svgParser'
import { SELECTABLE_CUT_TYPES } from '../lib/svgParser'
import type { CoreBoxBit, CutStatus, FlatBit, VBit } from '../lib/bits'
import { fmtBit, fmtDepthNumber, fmtLength, fmtVBitOption, usesVBit } from '../lib/bits'
import { CHANGEABLE_CUT_TYPES, CUT_TYPE_LABEL } from '../lib/cutTypes'
import { allowedStyles } from '../lib/layerSettings'
import type { LayerMap, LayerSettings, LayerStyle } from '../lib/layerSettings'
import type { Unit } from '../lib/vcarve'

interface LayersPanelProps {
  /** Layers with their cut types already applied */
  paths: SvgPathInfo[]
  layers: LayerMap
  /** The style each layer is cut with */
  styles: Map<string, LayerStyle>
  cutStatuses: Map<string, CutStatus>
  /** Why a layer meant to be cut produces nothing */
  warnings: Map<string, string>
  unit: Unit
  vbits: VBit[]
  defaultVBit: VBit
  flatBits: FlatBit[]
  coreBoxBits: CoreBoxBit[]
  onChange: (id: string, patch: Partial<LayerSettings>) => void
  onStyle: (id: string, style: LayerStyle) => void
  onCutType: (id: string, type: CutType) => void
  onHoverPath: (id: string | null) => void
  onFocusPath: (id: string | null) => void
}

const GROUP_ORDER: CutType[] = ['exterior', 'interior', 'pocket', 'online', 'unknown']

const CUT_TYPE_META: Record<string, { label: string; color: string }> = {
  exterior: { label: 'Exterior', color: '#e5e5e5' },
  interior: { label: 'Interior', color: '#a3a3a3' },
  pocket: { label: 'Pocket', color: '#f59e0b' },
  online: { label: 'On-line', color: '#38bdf8' },
  unknown: { label: 'Other', color: '#737373' },
}

const MODE_LABEL: Record<LayerStyle, string> = { straight: 'Straight', vcarve: 'V-carve', rounded: 'Rounded' }

/** How a layer is cut: as drawn, V-carved into rings, or with a core box bit rounding the pocket edge. */
function CutStyleControl({
  id, mode, options, drawnLabel, roundedDisabled, onChange, onFocus, onBlur,
}: {
  id: string
  mode: LayerStyle
  /** What the plain cut is called: straight walls for a flat bit, a line for a V-bit groove */
  drawnLabel: string
  options: LayerStyle[]
  roundedDisabled: boolean
  onChange: (mode: LayerStyle) => void
  onFocus: () => void
  onBlur: () => void
}) {
  return (
    <div role="radiogroup" aria-label={`Cut style for ${id}`} className="flex w-full overflow-hidden rounded border border-neutral-700 text-[11px]">
      {options.map(m => {
        const disabled = m === 'rounded' && roundedDisabled
        return (
          <button
            key={m}
            role="radio"
            aria-checked={mode === m}
            disabled={disabled}
            onClick={() => onChange(m)}
            onFocus={onFocus}
            onBlur={onBlur}
            title={
              disabled
                ? 'Add a core box bit in the bit library to round pocket edges'
                : m === 'straight'
                  ? drawnLabel === 'Line'
                    ? 'A V-bit groove along the line, to the depth you enter'
                    : 'Cut with straight walls to the depth you enter'
                  : m === 'vcarve'
                    ? 'Fill the shape with chamfered V-bit passes; set a floor depth to stop short and clear the middle flat'
                    : 'Round the pocket edge with a core box bit, with a flat floor inside'
            }
            className={[
              'flex-1 px-2 py-0.5 transition-colors',
              mode === m
                ? m === 'vcarve'
                  ? 'bg-blue-500/25 text-blue-200'
                  : m === 'rounded'
                    ? 'bg-amber-500/25 text-amber-200'
                    : 'bg-neutral-700 text-neutral-100'
                : 'bg-neutral-950 text-neutral-400 hover:text-neutral-200',
              disabled ? 'cursor-not-allowed opacity-40 hover:text-neutral-400' : '',
            ].join(' ')}
          >
            {m === 'straight' ? drawnLabel : MODE_LABEL[m]}
          </button>
        )
      })}
    </div>
  )
}

/** "⋯" button that opens a small menu for changing a layer's Shaper cut type. */
function LayerMenu({
  id, cutType, onCutType, onFocus, onBlur,
}: {
  id: string
  cutType: string
  onCutType: (type: CutType) => void
  onFocus: () => void
  onBlur: () => void
}) {
  const [pos, setPos] = useState<{ x: number; y: number; up: boolean } | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const open = pos !== null

  useEffect(() => {
    if (!open) return
    const close = () => setPos(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null
      if (!t?.closest(`[data-layer-menu="${CSS.escape(id)}"]`) && !buttonRef.current?.contains(t)) close()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [open, id])

  const toggle = () => {
    if (open) return setPos(null)
    const r = buttonRef.current?.getBoundingClientRect()
    if (!r) return
    // Open upward when there isn't room below
    const up = window.innerHeight - r.bottom < 190
    setPos({ x: r.right, y: up ? r.top : r.bottom, up })
  }

  return (
    <>
      <button
        ref={buttonRef}
        onClick={toggle}
        onFocus={onFocus}
        onBlur={onBlur}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Layer menu for ${id}`}
        title="Change this layer's cut type"
        className={[
          'flex h-5 w-5 flex-none items-center justify-center rounded transition-colors',
          open ? 'bg-neutral-700 text-neutral-100' : 'text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200',
        ].join(' ')}
      >
        <svg viewBox="0 0 16 16" className="h-4 w-4" fill="currentColor">
          <circle cx="3.5" cy="8" r="1.3" />
          <circle cx="8" cy="8" r="1.3" />
          <circle cx="12.5" cy="8" r="1.3" />
        </svg>
      </button>
      {pos && (
        <div
          role="menu"
          aria-label={`Cut type for ${id}`}
          data-layer-menu={id}
          style={{ position: 'fixed', left: Math.max(8, pos.x - 150), top: pos.up ? undefined : pos.y + 4, bottom: pos.up ? window.innerHeight - pos.y + 4 : undefined, width: 150 }}
          className="z-50 rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
        >
          <div className="px-3 pb-1 pt-0.5 text-[10px] uppercase tracking-wider text-neutral-500">Cut type</div>
          {!CHANGEABLE_CUT_TYPES.includes(cutType as never) && (
            <div className="px-3 py-1 text-neutral-500">Currently {CUT_TYPE_LABEL[cutType] ?? cutType}</div>
          )}
          {CHANGEABLE_CUT_TYPES.map(t => (
            <button
              key={t}
              role="menuitemradio"
              aria-checked={cutType === t}
              onClick={() => { setPos(null); if (t !== cutType) onCutType(t) }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
            >
              <span className="w-3 text-emerald-400">{cutType === t ? '✓' : ''}</span>
              {CUT_TYPE_LABEL[t]}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 12 12"
      className={`w-3 h-3 text-neutral-500 transition-transform ${open ? 'rotate-90' : ''}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4.5 2.5 8 6l-3.5 3.5" />
    </svg>
  )
}

/** @param showBit Whether to name the bit (omitted when a bit picker is shown beside it) */
function StatusLine({ status, unit, showBit }: { status: CutStatus | undefined; unit: Unit; showBit: boolean }) {
  if (!status) return null
  switch (status.state) {
    case 'vcarved':
      return (
        <div className="flex flex-col">
          {status.depthRange && (
            <span className="text-neutral-400">
              Depth {fmtDepthNumber(status.depthRange.min, unit)}–{fmtDepthNumber(status.depthRange.max, unit)} {unit}
            </span>
          )}
          {status.issue === 'too-deep' && (
            <span className="text-red-400">Rings deeper than the bit's max depth are skipped</span>
          )}
          {status.issue === 'clamped' && <span className="text-amber-400">Deepest rings clamped to thickness</span>}
          {showBit && <span className="text-neutral-500">{fmtBit(status.bit, unit)}</span>}
        </div>
      )
    case 'needs-depth':
      return <span className="text-amber-400">Needs depth — not cut</span>
    case 'no-bit':
      return (
        <span className="text-red-400">
          {status.chosen ? "Chosen bit can't reach" : 'No bit reaches'} {fmtLength(status.depth, unit)} — not cut
        </span>
      )
    case 'corebox':
      return (
        <span className="text-neutral-500">
          Rounded edge{showBit ? ` · ${fmtBit(status.bit, unit)}` : ''}
          {status.clamped && <span className="text-amber-400"> · clamped to thickness</span>}
        </span>
      )
    case 'ok':
      return (
        <span className="text-neutral-500">
          {showBit && fmtBit(status.bit, unit)}
          {status.clamped && <span className="text-amber-400">{showBit ? ' · ' : ''}clamped to thickness</span>}
        </span>
      )
  }
}

function LockIcon() {
  return (
    <svg viewBox="0 0 12 12" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="1.5">
      <title>Open path — can't be v-carved</title>
      <rect x="2.5" y="5.5" width="7" height="5" rx="1" />
      <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" />
    </svg>
  )
}

export function LayersPanel({
  paths,
  layers,
  styles,
  cutStatuses,
  warnings,
  unit,
  vbits,
  defaultVBit,
  flatBits,
  coreBoxBits,
  onChange,
  onStyle,
  onCutType,
  onHoverPath,
  onFocusPath,
}: LayersPanelProps) {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const layerList = useMemo(() => paths.filter(p => SELECTABLE_CUT_TYPES.has(p.cutType)), [paths])
  const carvedCount = layerList.filter(p => styles.get(p.id) === 'vcarve').length
  const skippedCount = layerList.filter(p => {
    const st = cutStatuses.get(p.id)?.state
    return st === 'needs-depth' || st === 'no-bit' || warnings.has(p.id)
  }).length

  const q = query.trim().toLowerCase()
  const groups = useMemo(() => {
    const visible = q ? layerList.filter(p => p.id.toLowerCase().includes(q)) : layerList
    return GROUP_ORDER
      .map(type => ({ type, items: visible.filter(p => p.cutType === type) }))
      .filter(g => g.items.length > 0)
  }, [layerList, q])

  const toggleCollapsed = (type: string) =>
    setCollapsed(prev => {
      const next = new Set(prev)
      if (next.has(type)) next.delete(type)
      else next.add(type)
      return next
    })

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-neutral-300 uppercase tracking-wider">Layers</h2>
        <span className="text-xs text-neutral-500">
          {carvedCount > 0 && (
            <>
              <span className="text-blue-400 font-medium">{carvedCount}</span> v-carved
            </>
          )}
        </span>
      </div>

      {skippedCount > 0 && (
        <p className="text-xs text-amber-400">
          {skippedCount} {skippedCount === 1 ? 'layer isn\'t' : 'layers aren\'t'} being cut
        </p>
      )}

      <input
        type="search"
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder="Filter layers…"
        className="w-full bg-neutral-900 border border-neutral-700 focus:border-blue-500 focus:outline-none rounded-md px-2.5 py-1.5 text-xs text-neutral-200 placeholder:text-neutral-600"
      />

      {groups.length === 0 ? (
        <p className="text-sm text-neutral-500">{q ? 'No layers match.' : 'No paths found.'}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {groups.map(({ type, items }) => {
            const meta = CUT_TYPE_META[type]
            const isOpen = !collapsed.has(type)
            return (
              <section key={type} className="flex flex-col gap-1">
                <button
                  onClick={() => toggleCollapsed(type)}
                  className="flex items-center gap-2 px-1 min-w-0 text-left"
                  aria-expanded={isOpen}
                >
                  <Chevron open={isOpen} />
                  <span className="inline-block w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: meta.color }} />
                  <span className="text-xs font-medium text-neutral-300">{meta.label}</span>
                  <span className="text-xs text-neutral-600">{items.length}</span>
                </button>

                {isOpen && (
                  <ul className="flex flex-col gap-1">
                    {items.map(p => {
                      const s = layers[p.id]
                      const style = styles.get(p.id) ?? 'straight'
                      const vcarved = style === 'vcarve'
                      const rounded = style === 'rounded'
                      const styleOptions = allowedStyles(p.cutType, p.isClosed)
                      const drawnLabel = p.cutType === 'pocket' || p.cutType === 'exterior' || p.cutType === 'interior' ? 'Straight' : 'Line'
                      const status = cutStatuses.get(p.id)
                      const warning = warnings.get(p.id)

                      // One depth field whose meaning follows the style
                      const depthValue = (vcarved ? s?.offset : s?.depth) ?? ''
                      const setDepth = (v: string) => onChange(p.id, vcarved ? { offset: v } : { depth: v })
                      const depthLabel = vcarved ? 'Depth offset' : rounded ? 'Floor depth' : 'Cut depth'
                      const depthAria = vcarved ? `Depth offset for ${p.id}` : `Cut depth for ${p.id}`
                      const focus = { onFocus: () => onFocusPath(p.id), onBlur: () => onFocusPath(null) }
                      const selectClass = 'ml-auto max-w-[9.5rem] flex-shrink-0 truncate rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-neutral-300 focus:outline-none focus:border-blue-500'

                      return (
                        <li
                          key={p.id}
                          onMouseEnter={() => onHoverPath(p.id)}
                          onMouseLeave={() => onHoverPath(null)}
                          className={[
                            'rounded-md border-l-2 px-2 py-1.5 transition-colors',
                            vcarved ? 'border-blue-500 bg-blue-500/10' : 'border-transparent bg-neutral-900/60 hover:bg-neutral-800/70',
                          ].join(' ')}
                        >
                          <div className="flex items-center gap-2 text-xs">
                            <span className={`flex-1 truncate ${vcarved ? 'text-neutral-50' : 'text-neutral-300'}`} title={p.id}>
                              {p.id}
                            </span>
                            {p.isClosed && (
                              <LayerMenu id={p.id} cutType={p.cutType} onCutType={t => onCutType(p.id, t)} {...focus} />
                            )}
                            {!p.isClosed && (
                              <span className="flex items-center gap-1 text-neutral-500">
                                <LockIcon />
                                open
                              </span>
                            )}
                          </div>

                          {styleOptions.length > 1 && (
                            <div className="mt-1.5 pl-1">
                              <CutStyleControl
                                id={p.id}
                                mode={style}
                                options={styleOptions}
                                drawnLabel={drawnLabel}
                                roundedDisabled={coreBoxBits.length === 0}
                                onChange={next => onStyle(p.id, next)}
                                {...focus}
                              />
                            </div>
                          )}

                          <NumberRow
                            label={depthLabel}
                            labelClass={vcarved ? 'text-blue-300' : rounded ? 'text-amber-300' : 'text-neutral-500'}
                            value={depthValue}
                            onChange={setDepth}
                            placeholder={vcarved ? '0' : '—'}
                            aria={depthAria}
                            unit={unit}
                            {...focus}
                          />

                          {vcarved && (
                            <NumberRow
                              label="Floor depth"
                              labelClass={(s?.floorDepth ?? '') !== '' ? 'text-blue-300' : 'text-neutral-500'}
                              title="Stop the V-carve at this depth and clear the middle flat. Leave blank to carve all the way in."
                              value={s?.floorDepth ?? ''}
                              onChange={v => onChange(p.id, { floorDepth: v })}
                              placeholder="none"
                              aria={`Floor depth for ${p.id}`}
                              unit={unit}
                              {...focus}
                            />
                          )}

                          <div className="mt-1 flex flex-wrap items-start gap-x-2 gap-y-1 pl-1 text-[11px]">
                            <div className="flex-none whitespace-nowrap">
                              <StatusLine
                                status={status}
                                unit={unit}
                                showBit={!usesVBit(p, vcarved) && !p.isClosed}
                              />
                              {warning && <div className="text-amber-400 whitespace-normal">{warning}</div>}
                            </div>

                            {(vcarved || (!rounded && usesVBit(p, false))) && (
                              <select
                                value={s?.vbit && vbits.some(b => b.id === s.vbit) ? s.vbit : ''}
                                onChange={e => onChange(p.id, { vbit: e.target.value })}
                                aria-label={`V-bit for ${p.id}`}
                                title="V-bit for this layer"
                                className={selectClass}
                                {...focus}
                              >
                                <option value="">Default · {fmtVBitOption(defaultVBit, unit)}</option>
                                {vbits.map(b => (
                                  <option key={b.id} value={b.id}>{fmtVBitOption(b, unit)}</option>
                                ))}
                              </select>
                            )}

                            {style === 'straight' && p.isClosed && !usesVBit(p, false) && (
                              <select
                                value={s?.flatBit && flatBits.some(b => b.id === s.flatBit) ? s.flatBit : ''}
                                onChange={e => onChange(p.id, { flatBit: e.target.value })}
                                aria-label={`Flat bit for ${p.id}`}
                                title="Flat bit for this layer. Auto picks the smallest bit that reaches the depth."
                                className={selectClass}
                                {...focus}
                              >
                                <option value="">
                                  {status?.state === 'ok' && !s?.flatBit ? `Auto · ${fmtBit(status.bit, unit)}` : 'Auto'}
                                </option>
                                {flatBits.map(b => (
                                  <option key={b.id} value={b.id}>
                                    {fmtLength(b.diameter, unit)} · to {fmtLength(b.maxDepth, unit)}
                                  </option>
                                ))}
                              </select>
                            )}

                            {rounded && (
                              <select
                                value={s?.coreBit && coreBoxBits.some(b => b.id === s.coreBit) ? s.coreBit : coreBoxBits[0]?.id ?? ''}
                                onChange={e => onChange(p.id, { coreBit: e.target.value })}
                                aria-label={`Core box bit for ${p.id}`}
                                title="Core box bit that rounds this pocket's edge"
                                className={selectClass}
                                {...focus}
                              >
                                {coreBoxBits.map(b => (
                                  <option key={b.id} value={b.id}>
                                    {fmtLength(b.diameter, unit)} core box · to {fmtLength(b.maxDepth, unit)}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** A labelled number field, right-aligned, with the unit beside it. */
function NumberRow({
  label, labelClass, title, value, onChange, placeholder, aria, unit, onFocus, onBlur,
}: {
  label: string
  labelClass: string
  title?: string
  value: string
  onChange: (value: string) => void
  placeholder: string
  aria: string
  unit: Unit
  onFocus: () => void
  onBlur: () => void
}) {
  return (
    <div className="mt-1.5 flex items-center gap-2 pl-1 text-[11px]">
      <span className={labelClass} title={title}>{label}</span>
      <div
        className={[
          'ml-auto flex items-center rounded border bg-neutral-950 transition-colors focus-within:border-blue-500',
          value !== '' ? 'border-neutral-500' : 'border-neutral-700',
        ].join(' ')}
      >
        <input
          type="number"
          min="0"
          step="any"
          value={value}
          onChange={e => onChange(e.target.value)}
          onFocus={onFocus}
          onBlur={onBlur}
          placeholder={placeholder}
          aria-label={aria}
          className="no-spin w-16 bg-transparent px-2 py-0.5 text-right font-mono text-neutral-100 placeholder:text-neutral-600 focus:outline-none"
        />
        <span className="pr-2 text-neutral-500">{unit}</span>
      </div>
    </div>
  )
}

/** @param showBit Whether to name the bit (omitted when a bit picker is shown beside it) */
