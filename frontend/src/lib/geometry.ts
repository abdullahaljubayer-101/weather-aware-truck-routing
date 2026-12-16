import type { Checkpoint, LevelKey } from '../api/types'

type LonLat = [number, number]

const EARTH_RADIUS_MI = 3958.7613

export function haversineMi(a: LonLat, b: LonLat): number {
  const toRad = Math.PI / 180
  const dLat = (b[1] - a[1]) * toRad
  const dLon = (b[0] - a[0]) * toRad
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_MI * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function cumulativeMiles(coords: LonLat[]): number[] {
  const out = [0]
  for (let i = 1; i < coords.length; i++) out.push(out[i - 1]! + haversineMi(coords[i - 1]!, coords[i]!))
  return out
}

function pointAt(coords: LonLat[], cum: number[], mile: number): { point: LonLat; index: number } {
  // index = last vertex at or before `mile`
  let lo = 0
  let hi = cum.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (cum[mid]! <= mile) lo = mid
    else hi = mid - 1
  }
  const a = coords[lo]!
  const b = coords[Math.min(lo + 1, coords.length - 1)]!
  const span = (cum[lo + 1] ?? cum[lo]!) - cum[lo]!
  const t = span > 0 ? (mile - cum[lo]!) / span : 0
  return { point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], index: lo }
}

/** The part of a line between two distances along it (miles). */
export function sliceLine(coords: LonLat[], cum: number[], fromMi: number, toMi: number): LonLat[] {
  const start = pointAt(coords, cum, fromMi)
  const end = pointAt(coords, cum, toMi)
  return [start.point, ...coords.slice(start.index + 1, end.index + 1), end.point]
}

export interface RiskSegment {
  level: LevelKey
  coordinates: LonLat[]
}

/**
 * Split a route line into stretches coloured by the checkpoint that covers them.
 * Checkpoint miles come from the full route; the drawn line is simplified and a little
 * shorter, so miles are scaled to the drawn line's length.
 */
export function riskSegments(coords: LonLat[], checkpoints: Checkpoint[], routeMiles: number): RiskSegment[] {
  if (coords.length < 2 || checkpoints.length === 0 || routeMiles <= 0) return []
  const cum = cumulativeMiles(coords)
  const scale = cum[cum.length - 1]! / routeMiles
  const segments: RiskSegment[] = []
  for (const cp of checkpoints) {
    const [from, to] = cp.covers_mi
    if (to <= from) continue
    const last = segments[segments.length - 1]
    const part = sliceLine(coords, cum, from * scale, to * scale)
    if (last && last.level === cp.level) last.coordinates.push(...part.slice(1))
    else segments.push({ level: cp.level, coordinates: part })
  }
  return segments
}
