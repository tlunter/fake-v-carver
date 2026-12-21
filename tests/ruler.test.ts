import { describe, expect, it } from 'vitest'
import { formatRulerValue, pickStep, ticksBetween } from '../src/lib/ruler'

describe('ruler', () => {
  it('picks the finest step whose labels stay 64px apart', () => {
    expect(pickStep('in', 200).major).toBe(0.5)
    expect(pickStep('in', 1000).major).toBe(1 / 8)
    expect(pickStep('mm', 10).major).toBe(10)
    expect(pickStep('mm', 0.1).major).toBe(500)
  })
  it('generates ticks without drift', () => {
    expect(ticksBetween(0, 1, { major: 0.5, minor: 0.125 }).map(t => t.value)).toEqual([0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1])
    expect(ticksBetween(0, 100, { major: 10, minor: 0.2 }).at(-1)).toEqual({ value: 100, major: true })
  })
  it('formats inch fractions and decimals', () => {
    expect(formatRulerValue(0.75, 'in')).toBe('3/4')
    expect(formatRulerValue(1.25, 'in')).toBe('1 1/4')
    expect(formatRulerValue(0.3, 'in')).toBe('0.3')
    expect(formatRulerValue(2.6, 'mm')).toBe('2.6')
  })
})
