/** Formatting helpers. Times are shown in the browser's time zone, with its abbreviation. */

export function formatDuration(seconds: number): string {
  const totalMinutes = Math.round(seconds / 60)
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60
  if (h === 0) return `${m} min`
  if (m === 0) return `${h} h`
  return `${h} h ${String(m).padStart(2, '0')} min`
}

export function formatMiles(miles: number): string {
  return `${miles.toLocaleString('en-US', { maximumFractionDigits: miles < 10 ? 1 : 0 })} mi`
}

/** The viewer's own zone: used until the origin's zone is known. */
export function browserZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

const clocks = new Map<string, Intl.DateTimeFormat>()
function clockFor(zone: string, withZone: boolean): Intl.DateTimeFormat {
  const key = `${zone}|${withZone}`
  let f = clocks.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: zone,
      ...(withZone ? { timeZoneName: 'short' } : {}),
    })
    clocks.set(key, f)
  }
  return f
}

/** "Thu, 6:53 AM CST": a moment shown in the trip's time zone. */
export function formatClock(iso: string | Date, zone: string, withZone = true): string {
  return clockFor(zone, withZone).format(typeof iso === 'string' ? new Date(iso) : iso)
}

/** "Central Time" for America/Chicago; the IANA name if the browser has no friendly name. */
export function zoneLabel(zone: string, at: Date = new Date(0)): string {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longGeneric' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')
    return part?.value ?? zone
  } catch {
    return zone
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

interface WallClock {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>()
function wallClock(date: Date, zone: string): WallClock {
  let f = partsFormatters.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
    partsFormatters.set(zone, f)
  }
  const get = (type: string) => Number(f.formatToParts(date).find((p) => p.type === type)?.value)
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') }
}

/** Value for <input type="datetime-local">: the wall-clock time in `zone`. */
export function toZonedInputValue(date: Date, zone: string): string {
  const w = wallClock(date, zone)
  return `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}`
}

/** Minutes `zone` is ahead of UTC at `ms`. */
function offsetMs(ms: number, zone: string): number {
  const w = wallClock(new Date(ms), zone)
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - Math.floor(ms / 60_000) * 60_000
}

/**
 * "2026-12-16T08:00" read as wall-clock time in `zone` → the moment (UTC).
 * Tries the zone's offset before and after any DST change and keeps the reading whose
 * wall clock really shows `value`. In the repeated fall-back hour the first one wins;
 * a time skipped by spring-forward moves one hour later, as clocks do.
 */
export function fromZonedInputValue(value: string, zone: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!m) return null
  const asUtc = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!)
  if (Number.isNaN(asUtc)) return null
  const first = offsetMs(asUtc, zone)
  const second = offsetMs(asUtc - first, zone)
  const valid = [asUtc - first, asUtc - second].filter(
    (ms) => toZonedInputValue(new Date(ms), zone) === value,
  )
  if (valid.length) return new Date(Math.min(...valid))
  return new Date(asUtc - Math.min(first, second))
}

/** The next whole hour from `now` (a whole hour in every US zone). */
export function nextWholeHour(now: Date = new Date()): Date {
  const d = new Date(now)
  d.setUTCMinutes(0, 0, 0)
  d.setUTCHours(d.getUTCHours() + 1)
  return d
}
