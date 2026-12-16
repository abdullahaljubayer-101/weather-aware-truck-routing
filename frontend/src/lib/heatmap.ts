import type { Heatmap } from '../api/types'
import { LEVELS } from './risk'

export const NO_DATA = -1

/** Property name holding the level for hour `h` (0–48). */
export const hourKey = (h: number) => `h${h}`

/**
 * One square per grid point, carrying all 49 hourly levels as properties (h0…h48).
 * The slider then only changes which property the fill colour reads: no data upload per frame.
 */
export function heatmapFeatures(heatmap: Heatmap): GeoJSON.FeatureCollection {
  const [dlon, dlat] = heatmap.cell_deg
  const hx = dlon / 2
  const hy = dlat / 2
  return {
    type: 'FeatureCollection',
    features: heatmap.points.map(([lon, lat], i) => {
      const props: Record<string, number> = {}
      const row = heatmap.levels[i] ?? []
      for (let h = 0; h < heatmap.hours; h++) props[hourKey(h)] = row[h] ?? NO_DATA
      return {
        type: 'Feature',
        properties: props,
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [lon - hx, lat - hy],
              [lon + hx, lat - hy],
              [lon + hx, lat + hy],
              [lon - hx, lat + hy],
              [lon - hx, lat - hy],
            ],
          ],
        },
      }
    }),
  }
}

/** Fill colour for hour `h`: risk colour by level, grey for no data. */
export function heatColorExpression(h: number): unknown[] {
  return [
    'match',
    ['get', hourKey(h)],
    ...LEVELS.slice(0, 5).flatMap((l, i) => [i, l.color]),
    LEVELS[5]!.color,
  ]
}

/** Low is kept faint so the map stays readable; higher risk stands out. */
export function heatOpacityExpression(h: number): unknown[] {
  return ['match', ['get', hourKey(h)], 0, 0.14, 1, 0.38, 2, 0.45, 3, 0.5, 4, 0.55, 0.18]
}

/** Count of grid cells per level at hour `h` (for the legend and tests). */
export function levelCounts(heatmap: Heatmap, h: number): number[] {
  const counts = [0, 0, 0, 0, 0, 0]
  for (const row of heatmap.levels) {
    const v = row[h]
    counts[v === null || v === undefined ? 5 : v]! += 1
  }
  return counts
}
