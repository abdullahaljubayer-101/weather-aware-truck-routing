import { describe, expect, it } from 'vitest'
import { makeCheckpoint } from '../test/plan'
import type { Stop } from '../api/types'
import { cumulativeMiles, haversineMi, pointAtMile, riskSegments, sliceLine, truckMileAt } from './geometry'

const LINE: [number, number][] = Array.from({ length: 11 }, (_, i) => [-90 + i * 0.1, 40])

describe('geometry', () => {
  it('measures great-circle miles', () => {
    expect(haversineMi([-87.6298, 41.8781], [-93.265, 44.9778])).toBeCloseTo(355, 0) // Chicago–Minneapolis
  })

  it('slices a line between two distances, interpolating the ends', () => {
    const cum = cumulativeMiles(LINE)
    const total = cum[cum.length - 1]!
    const part = sliceLine(LINE, cum, total * 0.25, total * 0.55)
    expect(part[0]![0]).toBeCloseTo(-89.75, 6)
    expect(part[part.length - 1]![0]).toBeCloseTo(-89.45, 6)
    expect(part.slice(1, -1).map((p) => p[0])).toEqual([-89.7, -89.6, -89.5].map((x) => expect.closeTo(x, 9)))
  })

  it('colours the route by checkpoint coverage and merges neighbours with the same level', () => {
    const total = 50
    const cps = [
      makeCheckpoint(0, 0, 'low', { covers_mi: [0, 10] }),
      makeCheckpoint(1, 20, 'low', { covers_mi: [10, 25] }),
      makeCheckpoint(2, 30, 'severe', { covers_mi: [25, 40] }),
      makeCheckpoint(3, 50, 'unknown', { covers_mi: [40, 50] }),
    ]
    const segs = riskSegments(LINE, cps, total)
    expect(segs.map((s) => s.level)).toEqual(['low', 'severe', 'unknown'])
    // The pieces join end to end and span the whole drawn line.
    expect(segs[0]!.coordinates[0]).toEqual(LINE[0])
    expect(segs[2]!.coordinates.at(-1)![0]).toBeCloseTo(LINE.at(-1)![0], 9)
    expect(segs[0]!.coordinates.at(-1)).toEqual(segs[1]!.coordinates[0])
    // Miles are scaled: 25 of 50 route miles is the middle of the drawn line.
    expect(segs[1]!.coordinates[0]![0]).toBeCloseTo(-89.5, 6)
  })

  it('returns nothing for empty input', () => {
    expect(riskSegments([], [], 10)).toEqual([])
  })
})

describe('truck position along a route', () => {
  const t = (h: number) => new Date(Date.UTC(2026, 11, 16, 12) + h * 3_600_000).toISOString()
  const cps = [
    makeCheckpoint(0, 0, 'low', { eta: t(0) }),
    makeCheckpoint(1, 60, 'low', { eta: t(1) }),
    makeCheckpoint(2, 100, 'low', { eta: t(3) }),
  ]

  it('interpolates the mile between checkpoint ETAs', () => {
    expect(truckMileAt(cps, Date.parse(t(0.5)))).toEqual({ mile: 30, state: 'driving', stop: null })
    expect(truckMileAt(cps, Date.parse(t(2)))).toEqual({ mile: 80, state: 'driving', stop: null })
  })

  it('waits before departure and stops at the destination', () => {
    expect(truckMileAt(cps, Date.parse(t(-1)))).toEqual({ mile: 0, state: 'waiting', stop: null })
    expect(truckMileAt(cps, Date.parse(t(5)))).toEqual({ mile: 100, state: 'arrived', stop: null })
  })

  it('stays parked during a rest stop and then drives on', () => {
    // 60 mi in the first hour, a 10 h rest at mile 60, then 40 mi in 2 h.
    const rest: Stop = {
      kind: 'rest',
      mile: 60,
      lat: 40,
      lon: -90,
      start: t(1),
      end: t(11),
      duration_s: 36_000,
    }
    const withRest = [cps[0]!, cps[1]!, makeCheckpoint(2, 100, 'low', { eta: t(13) })]
    expect(truckMileAt(withRest, Date.parse(t(0.5)), [rest])).toMatchObject({ mile: 30, state: 'driving' })
    expect(truckMileAt(withRest, Date.parse(t(6)), [rest])).toEqual({
      mile: 60,
      state: 'stopped',
      stop: rest,
    })
    expect(truckMileAt(withRest, Date.parse(t(12)), [rest])).toMatchObject({ mile: 80, state: 'driving' })
    expect(truckMileAt(withRest, Date.parse(t(13)), [rest])).toMatchObject({ mile: 100, state: 'arrived' })
  })

  it('maps a route mile onto the drawn line', () => {
    const total = cumulativeMiles(LINE).at(-1)!
    // Real route 2x longer than the drawn line: route mile 50 of 100 is the middle.
    expect(pointAtMile(LINE, total * 2, total)[0]).toBeCloseTo(-89.5, 6)
    expect(pointAtMile(LINE, total, total * 9)).toEqual(LINE.at(-1)) // clamped to the end
  })
})
