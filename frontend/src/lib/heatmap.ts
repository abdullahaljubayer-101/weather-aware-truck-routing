import type { Heatmap } from '../api/types'
import { LEVELS } from './risk'

/**
 * The heatmap is drawn as one smooth image instead of one square per grid point
 * (DECISIONS.md 7.3). The API's points sit on a regular lattice (`cell_deg` apart), so each
 * pixel blends the colours of its four surrounding points (bilinear). Missing neighbours
 * (outside the corridor) count as transparent, so the edge fades out instead of stepping.
 *
 * The image is placed on the map by its four corners, and MapLibre stretches it linearly in
 * Web Mercator. Latitude is not linear in Mercator, so each pixel row is mapped back to its
 * true latitude here; otherwise colours would drift north or south on tall trips.
 */

/** Opacity per level: Low stays faint so the map stays readable; higher risk stands out. */
export const LEVEL_OPACITY = [0.14, 0.38, 0.45, 0.5, 0.55] as const
export const UNKNOWN_OPACITY = 0.18

/** Largest image we draw, in pixels (width × height). Enough for a smooth edge at any zoom. */
const MAX_PIXELS = 200_000
const MAX_SCALE = 12

export type Corners = [[number, number], [number, number], [number, number], [number, number]]

export interface HeatRaster {
  width: number
  height: number
  /** Top-left, top-right, bottom-right, bottom-left (lon, lat), as MapLibre wants them. */
  corners: Corners
  cols: number
  rows: number
  /** Lattice cell → index into `heatmap.points`, or -1 where there is no point. */
  grid: Int32Array
  /** Fractional lattice column of each pixel column, and lattice row of each pixel row. */
  colAt: Float32Array
  rowAt: Float32Array
}

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))
const latFromMercY = (y: number) => (360 / Math.PI) * Math.atan(Math.exp(y)) - 90

/** Lay the lattice out as an image. Null when there is nothing to draw. */
export function heatRaster(heatmap: Heatmap): HeatRaster | null {
  const [dlon, dlat] = heatmap.cell_deg
  if (heatmap.points.length === 0 || dlon <= 0 || dlat <= 0) return null
  const minLon = Math.min(...heatmap.points.map((p) => p[0]))
  const minLat = Math.min(...heatmap.points.map((p) => p[1]))
  const colOf = (lon: number) => Math.round((lon - minLon) / dlon)
  const rowOf = (lat: number) => Math.round((lat - minLat) / dlat)
  const cols = Math.max(...heatmap.points.map((p) => colOf(p[0]))) + 1
  const rows = Math.max(...heatmap.points.map((p) => rowOf(p[1]))) + 1
  const grid = new Int32Array(cols * rows).fill(-1)
  heatmap.points.forEach(([lon, lat], i) => (grid[rowOf(lat) * cols + colOf(lon)] = i))

  // The image covers each point's whole cell: half a cell beyond the outer points.
  const west = minLon - dlon / 2
  const east = minLon + (cols - 0.5) * dlon
  const south = minLat - dlat / 2
  const north = minLat + (rows - 0.5) * dlat
  const scale = Math.max(2, Math.min(MAX_SCALE, Math.floor(Math.sqrt(MAX_PIXELS / (cols * rows)))))
  const width = cols * scale
  const height = rows * scale

  const colAt = new Float32Array(width)
  for (let x = 0; x < width; x++) colAt[x] = ((x + 0.5) / width) * cols - 0.5
  const top = mercY(north)
  const bottom = mercY(south)
  const rowAt = new Float32Array(height)
  for (let y = 0; y < height; y++) {
    const lat = latFromMercY(top + ((y + 0.5) / height) * (bottom - top))
    rowAt[y] = (lat - minLat) / dlat
  }
  return {
    width,
    height,
    corners: [
      [west, north],
      [east, north],
      [east, south],
      [west, south],
    ],
    cols,
    rows,
    grid,
    colAt,
    rowAt,
  }
}

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
/** Premultiplied colour per level (0–4, then 5 = unknown): r·a, g·a, b·a, a. */
const PALETTE = LEVELS.map((l, i) => {
  const a = i < 5 ? LEVEL_OPACITY[i]! : UNKNOWN_OPACITY
  return [...hex(l.color).map((v) => v * a), a] as [number, number, number, number]
})

/**
 * Colour every pixel for one forecast hour into `out` (RGBA, width × height × 4).
 * About 10 ms for the largest image, so the slider can call it on every move.
 */
export function paintHeat(r: HeatRaster, heatmap: Heatmap, hour: number, out: Uint8ClampedArray): void {
  const { cols, rows, grid, width, height } = r
  // One premultiplied colour per lattice cell for this hour; transparent where there is no point.
  const cell = new Float32Array(cols * rows * 4)
  for (let g = 0; g < grid.length; g++) {
    const p = grid[g]!
    if (p < 0) continue
    const level = heatmap.levels[p]?.[hour]
    const c = PALETTE[level === null || level === undefined ? 5 : level] ?? PALETTE[5]!
    cell.set(c, g * 4)
  }
  let o = 0
  for (let y = 0; y < height; y++) {
    const fy = r.rowAt[y]!
    const r0 = Math.floor(fy)
    const ty = fy - r0
    for (let x = 0; x < width; x++, o += 4) {
      const fx = r.colAt[x]!
      const c0 = Math.floor(fx)
      const tx = fx - c0
      let pr = 0
      let pg = 0
      let pb = 0
      let pa = 0
      for (let k = 0; k < 4; k++) {
        const row = r0 + (k >> 1)
        const col = c0 + (k & 1)
        if (row < 0 || row >= rows || col < 0 || col >= cols) continue
        const w = (k & 1 ? tx : 1 - tx) * (k >> 1 ? ty : 1 - ty)
        const i = (row * cols + col) * 4
        pr += w * cell[i]!
        pg += w * cell[i + 1]!
        pb += w * cell[i + 2]!
        pa += w * cell[i + 3]!
      }
      // Canvas pixels are not premultiplied: divide the colour back out.
      out[o] = pa > 0 ? pr / pa : 0
      out[o + 1] = pa > 0 ? pg / pa : 0
      out[o + 2] = pa > 0 ? pb / pa : 0
      out[o + 3] = pa * 255
    }
  }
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
