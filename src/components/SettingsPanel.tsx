import { useRef, useState } from 'react'
import type { Unit } from '../lib/vcarve'
import { DEFAULT_DPI } from '../lib/vcarve'
import type { Tooling } from '../lib/bits'
import { DEFAULT_THICKNESS_IN, MIN_MARGIN_IN, fmtLength, fmtVBitOption, getVBits } from '../lib/bits'
import type { StockBlock, BlockBasis } from '../lib/stockBlock'
import { NumberField } from './NumberField'
import { BitsModal } from './BitsModal'

interface SettingsPanelProps {
  tooling: Tooling
  onTooling: (t: Tooling) => void
  /** The current project's default V-bit */
  defaultVBitId: string
  onDefaultVBit: (id: string) => void
  passes: number
  onPasses: (v: number) => void
  unit: Unit
  onUnit: (u: Unit) => void
  /** DPI is always stored in inches internally */
  dpi: number
  onDpi: (v: number) => void
  /** Download a JSON backup of the bit library and all saved per-file work */
  onExportBackup: () => void
  /** Restore from the text of a backup file */
  onImportBackup: (text: string) => void
  /** The minimum stock block around the cuts, or null when nothing is cut yet */
  block: StockBlock | null
  blockBasis: BlockBasis
  onBlockBasis: (b: BlockBasis) => void
  /** Whether the block is outlined on the 2D canvas */
  showBlock: boolean
  onShowBlock: (v: boolean) => void
}

const DEFAULT_DPMM = DEFAULT_DPI / 25.4

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500">{title}</h3>
      {children}
    </section>
  )
}

export function SettingsPanel({
  tooling,
  onTooling,
  defaultVBitId,
  onDefaultVBit,
  passes,
  onPasses,
  unit,
  onUnit,
  dpi,
  onDpi,
  onExportBackup,
  onImportBackup,
  block,
  blockBasis,
  onBlockBasis,
  showBlock,
  onShowBlock,
}: SettingsPanelProps) {
  const [bitsOpen, setBitsOpen] = useState(false)
  const importRef = useRef<HTMLInputElement>(null)
  const isIn = unit === 'in'

  const labelClass = 'block text-xs font-medium text-neutral-400 mb-1'
  const inputClass =
    'w-full bg-neutral-800 border border-neutral-600 rounded-lg px-3 py-2 text-sm text-neutral-100 ' +
    'focus:outline-none focus:border-blue-500 transition-colors'
  const resetClass = 'text-xs text-neutral-400 hover:text-neutral-200 whitespace-nowrap transition-colors'

  const toDisp = (inches: number) => (isIn ? inches : parseFloat((inches * 25.4).toFixed(4)))
  const fromDisp = (v: number) => (isIn ? v : v / 25.4)
  const dpmDisplay = isIn ? dpi : parseFloat((dpi / 25.4).toFixed(4))

  const vbits = getVBits(tooling.bits)
  const flatCount = tooling.bits.length - vbits.length

  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-sm font-semibold text-neutral-300 uppercase tracking-wider">
        Settings
      </h2>

      <Section title="Project">
        <div>
          <label className={labelClass}>Units</label>
          <div className="flex rounded-lg overflow-hidden border border-neutral-600">
            {(['in', 'mm'] as Unit[]).map(u => (
              <button
                key={u}
                onClick={() => onUnit(u)}
                className={[
                  'flex-1 py-1.5 text-sm font-medium transition-colors',
                  unit === u
                    ? 'bg-blue-600 text-white'
                    : 'bg-neutral-800 text-neutral-400 hover:bg-neutral-700',
                ].join(' ')}
              >
                {u === 'in' ? 'Inches' : 'Millimeters'}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <label className={labelClass}>SVG resolution ({isIn ? 'DPI' : 'dots/mm'})</label>
            {Math.abs(dpi - DEFAULT_DPI) > 0.001 && (
              <button onClick={() => onDpi(DEFAULT_DPI)} className={`${resetClass} -mt-1`}>Reset</button>
            )}
          </div>
          <input
            type="number"
            min={isIn ? 1 : 0.04}
            max={isIn ? 600 : 24}
            step={isIn ? 1 : 0.01}
            value={dpmDisplay}
            title={`Shaper SVGs default to ${DEFAULT_DPI} DPI (${DEFAULT_DPMM.toFixed(2)} dots/mm)`}
            onChange={e => {
              const v = parseFloat(e.target.value)
              if (isNaN(v) || v <= 0) return
              onDpi(isIn ? v : v * 25.4)
            }}
            className={inputClass}
          />
        </div>
      </Section>

      <Section title="Stock">
        <div>
          <div className="flex items-center justify-between">
            <label className={labelClass}>Thickness ({isIn ? 'in' : 'mm'})</label>
            {Math.abs(tooling.thickness - DEFAULT_THICKNESS_IN) > 0.0001 && (
              <button
                onClick={() => onTooling({ ...tooling, thickness: DEFAULT_THICKNESS_IN })}
                className={`${resetClass} -mt-1`}
              >
                Reset
              </button>
            )}
          </div>
          <NumberField
            value={toDisp(tooling.thickness)}
            onCommit={v => onTooling({ ...tooling, thickness: fromDisp(v) })}
            aria-label="Stock thickness"
            className={inputClass}
          />
          <p className="text-xs text-neutral-500 mt-1">A cut this deep or deeper goes all the way through.</p>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <label className={labelClass}>Top clearance ({isIn ? 'in' : 'mm'})</label>
            {Math.abs(tooling.margin - MIN_MARGIN_IN) > 0.0001 && (
              <button
                onClick={() => onTooling({ ...tooling, margin: MIN_MARGIN_IN })}
                className={`${resetClass} -mt-1`}
              >
                Reset
              </button>
            )}
          </div>
          <NumberField
            value={toDisp(tooling.margin)}
            // Below the minimum is ignored rather than clamped, so typing "0.75" isn't interrupted at "0.7"
            onCommit={v => { if (fromDisp(v) >= MIN_MARGIN_IN - 1e-9) onTooling({ ...tooling, margin: fromDisp(v) }) }}
            aria-label="Top clearance"
            className={inputClass}
          />
          <p className="text-xs text-neutral-500 mt-1">
            Space above the highest cut, away from the workstation's metal. Minimum {fmtLength(MIN_MARGIN_IN, unit)}.
          </p>
        </div>

        <div className="rounded-lg border border-neutral-700 bg-neutral-900/70 p-3 flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-neutral-300">Minimum block</span>
            <label className="flex items-center gap-1.5 text-[11px] text-neutral-500 cursor-pointer">
              <input
                type="checkbox"
                checked={showBlock}
                onChange={e => onShowBlock(e.target.checked)}
                className="accent-emerald-500"
                aria-label="Outline block on canvas"
              />
              Outline on canvas
            </label>
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="text-neutral-500">Sides follow</span>
            <div className="flex rounded overflow-hidden border border-neutral-700">
              {([
                ['workstation', 'Through-cut', "The inside edge of the exterior through-cut, which is the piece's outline. Cuts that run past these sides go into open air on the workstation."],
                ['all', 'All cuts', 'The outer edge of every cut.'],
              ] as const).map(([value, label, tip]) => (
                <button
                  key={value}
                  onClick={() => onBlockBasis(value)}
                  title={tip}
                  className={[
                    'px-2 py-0.5 transition-colors',
                    blockBasis === value ? 'bg-neutral-100 text-neutral-900' : 'bg-neutral-900 text-neutral-400 hover:text-neutral-200',
                  ].join(' ')}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {block ? (
            <>
              <p className="font-mono text-sm text-emerald-300" data-testid="block-size">
                {fmtLength(block.width, unit)} × {fmtLength(block.height, unit)} × {fmtLength(block.thickness, unit)}
              </p>
              <p className="font-mono text-[11px] text-neutral-500">
                {isIn
                  ? `${(block.width * 25.4).toFixed(0)} × ${(block.height * 25.4).toFixed(0)} × ${(block.thickness * 25.4).toFixed(1)} mm`
                  : `${parseFloat(block.width.toFixed(3))} × ${parseFloat(block.height.toFixed(3))} × ${parseFloat(block.thickness.toFixed(3))} in`}
              </p>
              <div className="mt-1 flex flex-col gap-0.5 text-[11px] text-neutral-300" data-testid="block-gaps">
                <p>
                  <span className="text-neutral-500">Top: </span>
                  {fmtLength(block.topClearance, unit)} above the highest cut
                </p>
                <p>
                  <span className="text-neutral-500">Sides and bottom: </span>
                  {fmtLength(block.sideGap, unit)} past the {block.basis === 'workstation' ? 'through-cut' : 'outermost cut'}
                </p>
              </div>
              <p className="text-[11px] text-neutral-600">The side gap is the largest flat bit in your catalog.</p>
              {block.fellBack && (
                <p className="text-[11px] text-neutral-500">
                  No exterior layer cuts all the way through, so the sides follow the outermost cuts.
                </p>
              )}
              {block.outside.length > 0 && (
                <p className="text-[11px] text-neutral-500" data-testid="block-free-edges">
                  Cut past the side or bottom edge, into open air: {block.outside.map(o => o.id).join(', ')}.
                </p>
              )}
            </>
          ) : (
            <p className="text-[11px] text-neutral-500">Nothing is being cut yet. Enter a depth or v-carve a layer.</p>
          )}
        </div>
      </Section>

      <Section title="Tooling">
        <div>
          <label className={labelClass}>Default V-bit</label>
          <select
            value={defaultVBitId}
            onChange={e => onDefaultVBit(e.target.value)}
            className={inputClass}
          >
            {vbits.map(b => (
              <option key={b.id} value={b.id}>{fmtVBitOption(b, unit)}</option>
            ))}
          </select>
          <p className="text-xs text-neutral-500 mt-1">For this project. Layers can pick a different V-bit.</p>
        </div>

        <button
          onClick={() => setBitsOpen(true)}
          className="flex items-center justify-between rounded-lg border border-neutral-600 bg-neutral-800 hover:bg-neutral-700 px-3 py-2 text-sm text-neutral-100 transition-colors"
        >
          <span>Manage bits…</span>
          <span className="text-xs text-neutral-500">
            {vbits.length} V · {flatCount} flat
          </span>
        </button>
      </Section>

      <Section title="V-carve">
        <div>
          <label className={labelClass}>Number of passes</label>
          <input
            type="number"
            min={1}
            max={50}
            step={1}
            value={passes}
            onChange={e => {
              const v = parseInt(e.target.value, 10)
              if (!isNaN(v) && v >= 1) onPasses(v)
            }}
            className={inputClass}
          />
          <p className="text-xs text-neutral-500 mt-1">Concentric rings generated per shape.</p>
        </div>
      </Section>

      <Section title="Backup">
        <div className="flex gap-2">
          <button
            onClick={onExportBackup}
            className="flex-1 rounded-lg border border-neutral-600 bg-neutral-800 hover:bg-neutral-700 px-3 py-2 text-xs text-neutral-100 transition-colors"
            title="Download your bits and every file's saved depths, selections and settings"
          >
            Export settings
          </button>
          <button
            onClick={() => importRef.current?.click()}
            className="flex-1 rounded-lg border border-neutral-600 bg-neutral-800 hover:bg-neutral-700 px-3 py-2 text-xs text-neutral-100 transition-colors"
            title="Restore from a settings backup file"
          >
            Import settings
          </button>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={async e => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) onImportBackup(await file.text())
            }}
          />
        </div>
      </Section>

      {bitsOpen && (
        <BitsModal
          tooling={tooling}
          onTooling={onTooling}
          defaultVBitId={defaultVBitId}
          onDefaultVBit={onDefaultVBit}
          unit={unit}
          onClose={() => setBitsOpen(false)}
        />
      )}
    </div>
  )
}
