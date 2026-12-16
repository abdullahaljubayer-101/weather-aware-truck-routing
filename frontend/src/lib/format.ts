/** Formatting helpers. Times are shown in the browser's time zone, with its abbreviation. */

export function formatDuration(seconds: number): string {
  const totalMinutes = Math.round(seconds / 60)
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60
  if (h === 0) return `${m} min`
  return `${h} h ${String(m).padStart(2, '0')} min`
}

export function formatMiles(miles: number): string {
  return `${miles.toLocaleString('en-US', { maximumFractionDigits: miles < 10 ? 1 : 0 })} mi`
}

const clock = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})

export function formatClock(iso: string): string {
  return clock.format(new Date(iso))
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Value for <input type="datetime-local"> in the browser's time zone. */
export function toLocalInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** "2026-12-16T14:00" (browser time) → Date, or null when empty/invalid. */
export function fromLocalInputValue(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null
  const date = new Date(value) // a date-time without offset is local time per the ECMAScript spec
  return Number.isNaN(date.getTime()) ? null : date
}

/** The next whole hour from `now`. */
export function nextWholeHour(now: Date = new Date()): Date {
  const d = new Date(now)
  d.setMinutes(0, 0, 0)
  d.setHours(d.getHours() + 1)
  return d
}

export function timeZoneName(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}
