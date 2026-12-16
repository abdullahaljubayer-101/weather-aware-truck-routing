import { describe, expect, it } from 'vitest'
import type { Heatmap } from '../api/types'
import { heatColorExpression, heatmapFeatures, levelCounts, NO_DATA } from './heatmap'
import { LEVELS } from './risk'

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

describe('heatmap', () => {
  it('builds one square per point, centred on it, sized by cell_deg', () => {
    const fc = heatmapFeatures(HEAT)
    expect(fc.features).toHaveLength(2)
    const ring = (fc.features[0]!.geometry as GeoJSON.Polygon).coordinates[0]!
    expect(ring[0]).toEqual([-97.1, 32.95])
    expect(ring[2]).toEqual([-96.9, 33.05])
    expect(ring[4]).toEqual(ring[0]) // closed ring
    // Neighbouring cells touch exactly: no gaps or overlaps between squares.
    const next = (fc.features[1]!.geometry as GeoJSON.Polygon).coordinates[0]!
    expect(next[0]![0]).toBeCloseTo(ring[1]![0], 9)
  })

  it('stores every hour on the feature, with missing forecasts as NO_DATA', () => {
    const props = heatmapFeatures(HEAT).features.map((f) => f.properties)
    expect(props[0]).toEqual({ h0: 0, h1: 1, h2: 3 })
    expect(props[1]).toEqual({ h0: NO_DATA, h1: 4, h2: 2 })
  })

  it('colours by the selected hour', () => {
    const expr = heatColorExpression(2)
    expect(expr[1]).toEqual(['get', 'h2'])
    expect(expr).toContain(LEVELS[3]!.color) // Severe
    expect(expr.at(-1)).toBe(LEVELS[5]!.color) // anything else (no data) is grey
  })

  it('counts cells per level for an hour', () => {
    expect(levelCounts(HEAT, 0)).toEqual([1, 0, 0, 0, 0, 1])
    expect(levelCounts(HEAT, 1)).toEqual([0, 1, 0, 0, 1, 0])
  })
})
