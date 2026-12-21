/**
 * Ruler maths: choosing a tick spacing that suits the zoom, generating the ticks that fall inside the
 * visible range, and labelling them. All values are in the display unit (inches or millimetres).
 */

import type { Unit } from './vcarve'

export interface RulerStep {
  /** Spacing of labelled ticks */
  major: number
  /** Spacing of the small ticks between them */
  minor: number
}

const STEPS_IN: RulerStep[] = [
  { major: 1 / 16, minor: 1 / 64 },
  { major: 1 / 8, minor: 1 / 32 },
  { major: 1 / 4, minor: 1 / 16 },
  { major: 1 / 2, minor: 1 / 8 },
  { major: 1, minor: 1 / 4 },
  { major: 2, minor: 1 / 2 },
  { major: 5, minor: 1 },
  { major: 10, minor: 2 },
  { major: 20, minor: 5 },
  { major: 50, minor: 10 },
  { major: 100, minor: 20 },
]

const STEPS_MM: RulerStep[] = [
  { major: 1, minor: 0.2 },
  { major: 2, minor: 0.5 },
  { major: 5, minor: 1 },
  { major: 10, minor: 2 },
  { major: 20, minor: 5 },
  { major: 50, minor: 10 },
  { major: 100, minor: 20 },
  { major: 200, minor: 50 },
  { major: 500, minor: 100 },
]

/** The finest step whose labelled ticks are at least `minMajorPx` apart on screen. */
export function pickStep(unit: Unit, screenPxPerUnit: number, minMajorPx = 64): RulerStep {
  const steps = unit === 'in' ? STEPS_IN : STEPS_MM
  for (const step of steps) if (step.major * screenPxPerUnit >= minMajorPx) return step
  return steps[steps.length - 1]
}

export interface Tick {
  value: number
  major: boolean
}

/** Ticks with values in [min, max]. Uses integer multiples so repeated addition can't drift. */
export function ticksBetween(min: number, max: number, step: RulerStep): Tick[] {
  const ticks: Tick[] = []
  const first = Math.ceil(min / step.minor - 1e-9)
  const last = Math.floor(max / step.minor + 1e-9)
  // Guard against absurd counts if a caller passes a tiny step for a huge range
  if (last - first > 2000) return ticks
  for (let i = first; i <= last; i++) {
    // `+ 0` turns -0 (from ceil of a tiny negative) into 0
    const value = i * step.minor + 0
    const ratio = value / step.major
    ticks.push({ value, major: Math.abs(ratio - Math.round(ratio)) < 1e-6 })
  }
  return ticks
}

/** A ruler label: inch fractions (3/4, 1 1/4) when the value is a multiple of 1/64 in, otherwise a decimal. */
export function formatRulerValue(value: number, unit: Unit): string {
  if (Math.abs(value) < 1e-9) return '0'
  if (unit === 'mm') return String(parseFloat(value.toFixed(1)))
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  const sixtyFourths = abs * 64
  const rounded = Math.round(sixtyFourths)
  if (Math.abs(sixtyFourths - rounded) < 1e-6) {
    const whole = Math.floor(rounded / 64)
    let num = rounded % 64
    let den = 64
    while (num > 0 && num % 2 === 0) { num /= 2; den /= 2 }
    if (num === 0) return `${sign}${whole}`
    return `${sign}${whole > 0 ? `${whole} ` : ''}${num}/${den}`
  }
  return `${sign}${parseFloat(abs.toFixed(3))}`
}
