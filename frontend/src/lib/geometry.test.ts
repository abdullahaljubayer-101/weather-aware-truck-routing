import { describe, expect, it } from 'vitest'
import { makeCheckpoint } from '../test/plan'
import { cumulativeMiles, haversineMi, riskSegments, sliceLine } from './geometry'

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
