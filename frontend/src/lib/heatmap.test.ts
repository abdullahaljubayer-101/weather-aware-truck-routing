import { describe, expect, it } from 'vitest'
import type { Heatmap } from '../api/types'
import { heatRaster, LEVEL_OPACITY, levelCounts, paintHeat } from './heatmap'

const HEAT: Heatmap = {
  start_time: '2026-12-16T11:00:00Z',
  hours: 3,
  spacing_mi: 10,
  cell_deg: [0.2, 0.1],
  points: [
    [-97, 33],
    [-96.8, 33],
  ],
  levels: [
    [0, 1, 3],
    [null, 4, 2],
  ],
}

function paint(heat: Heatmap, hour: number) {
  const r = heatRaster(heat)!
  const out = new Uint8ClampedArray(r.width * r.height * 4)
  paintHeat(r, heat, hour, out)
  const px = (x: number, y: number) => Array.from(out.slice((y * r.width + x) * 4, (y * r.width + x) * 4 + 4))
  return { r, px }
}

describe('heatmap image', () => {
  it('covers each point with its whole cell, corners in map order', () => {
    const r = heatRaster(HEAT)!
    expect([r.cols, r.rows]).toEqual([2, 1])
    const [tl, tr, br, bl] = r.corners
    expect(tl[0]).toBeCloseTo(-97.1, 9)
    expect(tl[1]).toBeCloseTo(33.05, 9)
    expect(tr[0]).toBeCloseTo(-96.7, 9)
    expect(br[1]).toBeCloseTo(32.95, 9)
    expect(bl[0]).toBeCloseTo(-97.1, 9)
    expect(r.width / r.height).toBe(2) // square pixels per cell
  })

  it('finds the lattice even with gaps between points', () => {
    const gap: Heatmap = { ...HEAT, points: [HEAT.points[0]!, [-96.6, 33.2]] }
    const r = heatRaster(gap)!
    expect([r.cols, r.rows]).toEqual([3, 3])
    expect(Array.from(r.grid)).toEqual([0, -1, -1, -1, -1, -1, -1, -1, 1])
  })

  it('shows each point’s own colour at its centre and blends between neighbours', () => {
    const { r, px } = paint(HEAT, 1) // Moderate (#e6c229) beside No Travel (#5b0a3e)
    const mid = Math.floor(r.height / 2)
    // The pixel nearest the first point's centre: its own colour, within a few steps of rounding.
    const centreA = px(Math.floor(r.width / 4), mid)
    ;[0xe6, 0xc2, 0x29].forEach((v, i) => expect(Math.abs(centreA[i]! - v)).toBeLessThan(12))
    expect(Math.abs(centreA[3]! - LEVEL_OPACITY[1] * 255)).toBeLessThan(8)
    // Halfway between the two points the colour is a mix, not either one: no hard step.
    const between = px(r.width / 2, mid)
    expect(between[0]).toBeLessThan(0xe6)
    expect(between[0]).toBeGreaterThan(0x5b)
  })

  it('fades out at the edge of the corridor instead of stopping in a hard line', () => {
    const { r, px } = paint(HEAT, 1)
    const mid = Math.floor(r.height / 2)
    const edge = px(0, mid)[3]!
    const centre = px(Math.floor(r.width / 4), mid)[3]!
    expect(edge).toBeGreaterThan(0)
    expect(edge).toBeLessThan(centre)
  })

  it('maps rows to true latitudes on tall trips (Web Mercator)', () => {
    const tall: Heatmap = {
      ...HEAT,
      cell_deg: [1, 1],
      points: Array.from({ length: 21 }, (_, i) => [-100, 30 + i] as [number, number]),
      levels: Array.from({ length: 21 }, () => [0, 0, 0]),
    }
    const r = heatRaster(tall)!
    // Mercator stretches the north: halfway down the image (29.5°–50.5°) is 40.8° N, not 40°.
    // Halfway down an image of height h is the boundary between rows h/2 - 1 and h/2.
    const halfway = (r.rowAt[r.height / 2 - 1]! + r.rowAt[r.height / 2]!) / 2
    expect(halfway).toBeCloseTo(10.8, 1)
    expect(r.rowAt[0]!).toBeGreaterThan(r.rowAt[r.height - 1]!) // top row is the north
  })

  it('draws nothing without points', () => {
    expect(heatRaster({ ...HEAT, points: [], levels: [] })).toBeNull()
  })

  it('counts cells per level for an hour', () => {
    expect(levelCounts(HEAT, 0)).toEqual([1, 0, 0, 0, 0, 1])
    expect(levelCounts(HEAT, 1)).toEqual([0, 1, 0, 0, 1, 0])
  })
})
