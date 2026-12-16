import { describe, expect, it } from 'vitest'
import {
  formatClock,
  formatDuration,
  formatMiles,
  fromZonedInputValue,
  nextWholeHour,
  toZonedInputValue,
  zoneLabel,
} from './format'

describe('format', () => {
  it.each([
    [59, '1 min'],
    [3600, '1 h'],
    [36_000, '10 h'],
    [3660, '1 h 01 min'],
    [23160, '6 h 26 min'],
    [179_340, '49 h 49 min'],
  ])('formats %i s as %s', (s, text) => expect(formatDuration(s)).toBe(text))

  it('formats miles', () => {
    expect(formatMiles(408.94)).toBe('409 mi')
    expect(formatMiles(1234.4)).toBe('1,234 mi')
    expect(formatMiles(2.46)).toBe('2.5 mi')
  })

  it('rounds up to the next whole hour', () => {
    expect(nextWholeHour(new Date('2026-12-16T14:05:00Z')).toISOString()).toBe('2026-12-16T15:00:00.000Z')
  })
})

describe('trip time zone', () => {
  it('shows moments in the trip zone with its abbreviation', () => {
    expect(formatClock('2026-12-17T12:53:00Z', 'America/Chicago')).toBe('Thu, 6:53 AM CST')
    expect(formatClock('2026-07-01T15:00:00Z', 'America/Phoenix')).toBe('Wed, 8:00 AM MST') // no DST
    expect(formatClock('2026-07-01T15:00:00Z', 'America/Denver')).toBe('Wed, 9:00 AM MDT')
    expect(formatClock('2026-12-17T12:53:00Z', 'America/Chicago', false)).toBe('Thu 6:53 AM')
  })

  it('names zones the way people say them', () => {
    expect(zoneLabel('America/Chicago')).toBe('Central Time')
    expect(zoneLabel('America/Kentucky/Louisville')).toBe('Eastern Time')
  })

  it.each([
    ['2026-12-16T08:00', 'America/Chicago', '2026-12-16T14:00:00.000Z'],
    ['2026-07-01T08:00', 'America/Chicago', '2026-07-01T13:00:00.000Z'], // CDT
    ['2026-07-01T08:00', 'America/Phoenix', '2026-07-01T15:00:00.000Z'],
    ['2026-12-31T23:30', 'Pacific/Honolulu', '2027-01-01T09:30:00.000Z'],
    ['2026-03-08T01:30', 'America/Chicago', '2026-03-08T07:30:00.000Z'], // just before spring forward
    ['2026-03-08T03:30', 'America/Chicago', '2026-03-08T08:30:00.000Z'], // just after
  ])('reads %s in %s as %s', (value, zone, iso) => {
    expect(fromZonedInputValue(value, zone)?.toISOString()).toBe(iso)
    expect(toZonedInputValue(new Date(iso), zone)).toBe(value)
  })

  it('moves a time skipped by the spring-forward jump one hour later', () => {
    // 02:30 does not exist in Chicago on 8 Mar 2026; clocks read 03:30 CDT.
    expect(fromZonedInputValue('2026-03-08T02:30', 'America/Chicago')?.toISOString()).toBe(
      '2026-03-08T08:30:00.000Z',
    )
  })

  it('takes the first 1:30 AM on the fall-back night', () => {
    // 1:30 happens twice in Chicago on 1 Nov 2026 (CDT, then CST); a planner means the first.
    expect(fromZonedInputValue('2026-11-01T01:30', 'America/Chicago')?.toISOString()).toBe(
      '2026-11-01T06:30:00.000Z',
    )
  })

  it('labels each ETA with the offset in force at that moment across a DST change', () => {
    // Overnight trip through the spring-forward night (14 Mar 2027, 2:00 AM CST → 3:00 AM CDT).
    expect(formatClock('2027-03-14T07:30:00Z', 'America/Chicago')).toBe('Sun, 1:30 AM CST')
    expect(formatClock('2027-03-14T08:30:00Z', 'America/Chicago')).toBe('Sun, 3:30 AM CDT')
    // Arizona keeps standard time all year.
    expect(formatClock('2027-03-14T08:30:00Z', 'America/Phoenix')).toBe('Sun, 1:30 AM MST')
  })

  it('rejects empty or malformed picker values', () => {
    expect(fromZonedInputValue('', 'America/Chicago')).toBeNull()
    expect(fromZonedInputValue('2026-12-16', 'America/Chicago')).toBeNull()
  })
})
