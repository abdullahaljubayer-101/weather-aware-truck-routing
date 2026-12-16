import type { PlanRequest } from '../api/types'

/**
 * A shareable link holds the trip, not the results: opening it plans again with the live
 * forecast (DECISIONS.md 17.12). Short readable keys keep the link tidy:
 *   ?from=Chicago, Illinois&from_at=41.8781,-87.6298&to=…&to_at=…&depart=2026-12-16T18:00Z
 *    &tz=America/Chicago&load=45000&every=25&breaks=1
 */

const MAX_LABEL = 200
const SPACINGS = [10, 25, 50] as const

const coord = (lat: number, lon: number) => `${+lat.toFixed(5)},${+lon.toFixed(5)}`

export function encodeTrip(trip: PlanRequest): string {
  const params = new URLSearchParams({
    from: trip.origin.label,
    from_at: coord(trip.origin.lat, trip.origin.lon),
    to: trip.destination.label,
    to_at: coord(trip.destination.lat, trip.destination.lon),
    depart: trip.departure_time.replace(/:00\.000Z$/, 'Z'),
    tz: trip.timezone,
    load: String(trip.load_weight_lb),
    every: String(trip.checkpoint_spacing_mi),
    breaks: trip.rest_breaks ? '1' : '0',
  })
  return params.toString()
}

function place(label: string | null, at: string | null) {
  if (!label || label.length > MAX_LABEL || !at) return null
  const [lat, lon, extra] = at.split(',').map(Number)
  if (extra !== undefined || lat === undefined || lon === undefined) return null
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  return { label, lat, lon }
}

function validZone(tz: string | null): tz is string {
  if (!tz) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** The trip in a link, or null if the link has none or anything in it is malformed. */
export function decodeTrip(search: string): PlanRequest | null {
  const p = new URLSearchParams(search)
  const origin = place(p.get('from'), p.get('from_at'))
  const destination = place(p.get('to'), p.get('to_at'))
  const departure = Date.parse(p.get('depart') ?? '')
  const tz = p.get('tz')
  const load = Number(p.get('load') ?? NaN)
  const every = Number(p.get('every'))
  const breaks = p.get('breaks')
  const spacing = SPACINGS.find((s) => s === every)
  if (!origin || !destination || !Number.isFinite(departure) || !validZone(tz)) return null
  if (p.get('load')?.trim() === '' || !Number.isFinite(load) || load < 0 || load > 120_000) return null
  if (!spacing || (breaks !== '0' && breaks !== '1')) return null
  return {
    origin: { ...origin, timezone: tz },
    destination,
    departure_time: new Date(departure).toISOString(),
    load_weight_lb: load,
    checkpoint_spacing_mi: spacing,
    rest_breaks: breaks === '1',
    timezone: tz,
  }
}
