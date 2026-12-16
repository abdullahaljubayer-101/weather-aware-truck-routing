import { describe, expect, it } from 'vitest'
import { formatDuration, formatMiles, fromLocalInputValue, nextWholeHour, toLocalInputValue } from './format'

describe('format', () => {
  it.each([
    [59, '1 min'],
    [3600, '1 h 00 min'],
    [23160, '6 h 26 min'],
    [179_340, '49 h 49 min'],
  ])('formats %i s as %s', (s, text) => expect(formatDuration(s)).toBe(text))

  it('formats miles', () => {
    expect(formatMiles(408.94)).toBe('409 mi')
    expect(formatMiles(1234.4)).toBe('1,234 mi')
    expect(formatMiles(2.46)).toBe('2.5 mi')
  })

  it('round-trips the datetime-local value in the browser time zone', () => {
    const d = new Date(2026, 11, 16, 14, 30)
    expect(toLocalInputValue(d)).toBe('2026-12-16T14:30')
    expect(fromLocalInputValue('2026-12-16T14:30')?.getTime()).toBe(d.getTime())
  })

  it('rejects empty or malformed picker values', () => {
    expect(fromLocalInputValue('')).toBeNull()
    expect(fromLocalInputValue('2026-12-16')).toBeNull()
  })

  it('rounds up to the next whole hour', () => {
    const d = nextWholeHour(new Date(2026, 11, 16, 14, 5))
    expect([d.getHours(), d.getMinutes()]).toEqual([15, 0])
  })
})
