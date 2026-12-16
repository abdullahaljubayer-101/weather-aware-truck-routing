import type { Checkpoint, LevelKey, Stop } from '../api/types'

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

/** The point `mile` route-miles along a drawn line whose real length is `routeMiles`. */
export function pointAtMile(coords: LonLat[], routeMiles: number, mile: number): LonLat {
  const cum = cumulativeMiles(coords)
  const scale = routeMiles > 0 ? cum[cum.length - 1]! / routeMiles : 0
  return pointAt(coords, cum, Math.max(0, Math.min(routeMiles, mile)) * scale).point
}

export type TruckState = 'waiting' | 'driving' | 'stopped' | 'arrived'

/**
 * Where the truck is at `timeMs`. Between two known moments (checkpoint ETAs and the start and
 * end of each rest stop) it moves at a steady pace; during a stop it stays put. Before departure
 * it waits at the start; after arrival it is at the destination.
 */
export function truckMileAt(
  checkpoints: Checkpoint[],
  timeMs: number,
  stops: Stop[] = [],
): { mile: number; state: TruckState; stop: Stop | null } {
  const knots: { t: number; mile: number; stop: Stop | null }[] = checkpoints.map((c) => ({
    t: Date.parse(c.eta),
    mile: c.mile,
    stop: null,
  }))
  for (const s of stops) {
    knots.push(
      { t: Date.parse(s.start), mile: s.mile, stop: null },
      { t: Date.parse(s.end), mile: s.mile, stop: s },
    )
  }
  knots.sort((a, b) => a.t - b.t || a.mile - b.mile)
  const first = knots[0]
  const last = knots[knots.length - 1]
  if (!first || !last) return { mile: 0, state: 'waiting', stop: null }
  if (timeMs < first.t) return { mile: first.mile, state: 'waiting', stop: null }
  if (timeMs >= last.t) return { mile: last.mile, state: 'arrived', stop: null }
  for (let i = 1; i < knots.length; i++) {
    const a = knots[i - 1]!
    const b = knots[i]!
    if (timeMs < b.t) {
      if (b.stop) return { mile: b.mile, state: 'stopped', stop: b.stop }
      const f = b.t > a.t ? (timeMs - a.t) / (b.t - a.t) : 1
      return { mile: a.mile + f * (b.mile - a.mile), state: 'driving', stop: null }
    }
  }
  return { mile: last.mile, state: 'arrived', stop: null }
}
