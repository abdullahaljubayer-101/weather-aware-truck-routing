import type { PlannedRoute, Stop } from '../api/types'
import { formatDuration } from './format'

/** What a rest stop is, in words: "30 min break" or "10 h rest". */
export function stopName(stop: Stop): string {
  return `${formatDuration(stop.duration_s)} ${stop.kind === 'rest' ? 'rest' : 'break'}`
}

export function stopReason(stop: Stop): string {
  return stop.kind === 'rest'
    ? 'Off duty for 10 hours after 11 hours of driving (US hours of service).'
    : 'A 30-minute break is required after 8 hours of driving (US hours of service).'
}

/** "1 break, 1 rest · +10 h 30 min" */
export function stopSummary(route: PlannedRoute): string | null {
  if (route.stops.length === 0) return null
  const count = (kind: Stop['kind'], word: string) => {
    const n = route.stops.filter((s) => s.kind === kind).length
    return n === 0 ? null : `${n} ${word}${n > 1 ? 's' : ''}`
  }
  const parts = [count('break', 'break'), count('rest', 'rest')].filter(Boolean).join(', ')
  return `${parts} · +${formatDuration(route.travel_time_s - route.duration_s)}`
}
