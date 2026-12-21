import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import type { Bit, CoreBoxBit, FlatBit, Tooling, VBit } from '../lib/bits'
import { newBitId, normalizeTooling } from '../lib/bits'
import type { Unit } from '../lib/vcarve'
import { NumberField } from './NumberField'

interface BitsModalProps {
  tooling: Tooling
  onTooling: (t: Tooling) => void
  /** The current project's default V-bit */
  defaultVBitId: string
  onDefaultVBit: (id: string) => void
  unit: Unit
  onClose: () => void
}

const fieldClass =
  'w-full bg-neutral-900 border border-neutral-700 rounded-md px-2.5 py-1.5 text-sm font-mono text-neutral-100 ' +
  'focus:outline-none focus:border-blue-500 transition-colors'

const headClass = 'text-[11px] font-medium uppercase tracking-wider text-neutral-500'

export function BitsModal({ tooling, onTooling, defaultVBitId, onDefaultVBit, unit, onClose }: BitsModalProps) {
  const isIn = unit === 'in'
  const u = isIn ? 'in' : 'mm'
  const toDisp = (inches: number) => (isIn ? inches : parseFloat((inches * 25.4).toFixed(4)))
  const fromDisp = (v: number) => (isIn ? v : v / 25.4)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const vbits = tooling.bits.filter((b): b is VBit => b.kind === 'v')
  const flats = tooling.bits.filter((b): b is FlatBit => b.kind === 'flat')
  const coreBoxes = tooling.bits.filter((b): b is CoreBoxBit => b.kind === 'corebox')

  const updateBit = (id: string, patch: Partial<Bit>) =>
    onTooling({ ...tooling, bits: tooling.bits.map(b => (b.id === id ? ({ ...b, ...patch } as Bit) : b)) })
  const removeBit = (id: string) =>
    onTooling(normalizeTooling({ ...tooling, bits: tooling.bits.filter(b => b.id !== id) }))
  const addBit = (bit: Bit) => onTooling({ ...tooling, bits: [...tooling.bits, bit] })

  const removeBtn = (id: string, disabled = false) => (
    <button
      onClick={() => removeBit(id)}
      disabled={disabled}
      title={disabled ? 'At least one V-bit is required' : 'Remove bit'}
      aria-label="Remove bit"
      className="p-1.5 rounded text-neutral-500 hover:text-red-400 hover:bg-neutral-800 disabled:opacity-30 disabled:hover:text-neutral-500 disabled:hover:bg-transparent transition-colors"
    >
      <svg viewBox="0 0 16 16" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <path d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.5 8h5l.5-8" />
      </svg>
    </button>
  )

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Bits"
        className="w-full max-w-2xl max-h-full flex flex-col rounded-xl border border-neutral-700 bg-neutral-950 shadow-2xl"
      >
        <header className="flex items-center justify-between px-6 py-4 border-b border-neutral-800">
          <div>
            <h2 className="text-base font-semibold text-neutral-100">Bits</h2>
            <p className="text-xs text-neutral-500 mt-0.5">Your tool kit — shared across projects.</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors"
          >
            <svg viewBox="0 0 16 16" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
            </svg>
          </button>
        </header>

        <div className="overflow-y-auto px-6 py-5 flex flex-col gap-7">
          <section className="flex flex-col gap-3">
            <div>
              <h3 className="text-sm font-semibold text-neutral-200">V-bits</h3>
              <p className="text-xs text-neutral-500 mt-0.5">
                Used for online paths and V-carving. The project default applies to every layer unless that layer picks its own.
              </p>
            </div>
            <div className="grid grid-cols-[7rem_1fr_1fr_1fr_2rem] gap-x-3 gap-y-2 items-center">
              <span className={headClass}>Default</span>
              <span className={headClass}>Angle (°)</span>
              <span className={headClass}>Diameter ({u})</span>
              <span className={headClass}>Max depth ({u})</span>
              <span />
              {vbits.map(bit => {
                const isDefault = bit.id === defaultVBitId
                return (
                  <div key={bit.id} className="contents">
                    <button
                      onClick={() => onDefaultVBit(bit.id)}
                      disabled={isDefault}
                      className={[
                        'text-left text-xs rounded-md px-2 py-1.5 border transition-colors',
                        isDefault
                          ? 'border-blue-500/60 bg-blue-500/10 text-blue-300'
                          : 'border-neutral-700 text-neutral-400 hover:border-neutral-500 hover:text-neutral-200',
                      ].join(' ')}
                    >
                      {isDefault ? '● Default' : 'Set default'}
                    </button>
                    <NumberField
                      value={bit.angle}
                      onCommit={v => { if (v < 180) updateBit(bit.id, { angle: v }) }}
                      aria-label="V-bit angle"
                      className={fieldClass}
                    />
                    <NumberField
                      value={toDisp(bit.diameter)}
                      onCommit={v => updateBit(bit.id, { diameter: fromDisp(v) })}
                      aria-label="V-bit diameter"
                      className={fieldClass}
                    />
                    <NumberField
                      value={toDisp(bit.maxDepth)}
                      onCommit={v => updateBit(bit.id, { maxDepth: fromDisp(v) })}
                      aria-label="V-bit max cut depth"
                      className={fieldClass}
                    />
                    {removeBtn(bit.id, vbits.length <= 1)}
                  </div>
                )
              })}
            </div>
            <button
              onClick={() => addBit({ id: newBitId(), kind: 'v', angle: 90, diameter: 0.5, maxDepth: 1.5 })}
              className="self-start text-xs text-neutral-400 hover:text-neutral-100 transition-colors"
            >
              + Add V-bit
            </button>
          </section>

          <section className="flex flex-col gap-3">
            <div>
              <h3 className="text-sm font-semibold text-neutral-200">Flat bits</h3>
              <p className="text-xs text-neutral-500 mt-0.5">
                Used for exterior, interior and pocket cuts. Each layer gets the smallest bit whose max depth reaches its depth. The largest one also sets the side gap of the minimum stock block.
              </p>
            </div>
            {flats.length === 0 ? (
              <p className="text-xs text-amber-400">No flat bits — exterior, interior and pocket layers can't be cut.</p>
            ) : (
              <div className="grid grid-cols-[1fr_1fr_2rem] gap-x-3 gap-y-2 items-center">
                <span className={headClass}>Diameter ({u})</span>
                <span className={headClass}>Max depth ({u})</span>
                <span />
                {flats.map(bit => (
                  <div key={bit.id} className="contents">
                    <NumberField
                      value={toDisp(bit.diameter)}
                      onCommit={v => updateBit(bit.id, { diameter: fromDisp(v) })}
                      aria-label="Bit diameter"
                      className={fieldClass}
                    />
                    <NumberField
                      value={toDisp(bit.maxDepth)}
                      onCommit={v => updateBit(bit.id, { maxDepth: fromDisp(v) })}
                      aria-label="Bit max cut depth"
                      className={fieldClass}
                    />
                    {removeBtn(bit.id)}
                  </div>
                ))}
              </div>
            )}
            <button
              onClick={() => addBit({ id: newBitId(), kind: 'flat', diameter: 0.25, maxDepth: 1 })}
              className="self-start text-xs text-neutral-400 hover:text-neutral-100 transition-colors"
            >
              + Add flat bit
            </button>
          </section>

          <section className="flex flex-col gap-3">
            <div>
              <h3 className="text-sm font-semibold text-neutral-200">Core box bits</h3>
              <p className="text-xs text-neutral-500 mt-0.5">
                Round-nose bits that leave a rounded edge instead of a chamfer. Pick one on a pocket layer to round its edge; the flat bottom is pocketed inside the curve.
              </p>
            </div>
            {coreBoxes.length > 0 && (
              <div className="grid grid-cols-[1fr_1fr_2rem] gap-x-3 gap-y-2 items-center">
                <span className={headClass}>Diameter ({u})</span>
                <span className={headClass}>Max depth ({u})</span>
                <span />
                {coreBoxes.map(bit => (
                  <div key={bit.id} className="contents">
                    <NumberField
                      value={toDisp(bit.diameter)}
                      onCommit={v => updateBit(bit.id, { diameter: fromDisp(v) })}
                      aria-label="Core box bit diameter"
                      className={fieldClass}
                    />
                    <NumberField
                      value={toDisp(bit.maxDepth)}
                      onCommit={v => updateBit(bit.id, { maxDepth: fromDisp(v) })}
                      aria-label="Core box bit max cut depth"
                      className={fieldClass}
                    />
                    {removeBtn(bit.id)}
                  </div>
                ))}
              </div>
            )}
            <button
              onClick={() => addBit({ id: newBitId(), kind: 'corebox', diameter: 0.25, maxDepth: 0.5 })}
              className="self-start text-xs text-neutral-400 hover:text-neutral-100 transition-colors"
            >
              + Add core box bit
            </button>
          </section>
        </div>

        <footer className="flex justify-end px-6 py-3 border-t border-neutral-800">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-sm font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-100 transition-colors"
          >
            Done
          </button>
        </footer>
      </div>
    </div>,
    document.body
  )
}
