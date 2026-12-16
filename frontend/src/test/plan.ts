import type { Checkpoint, LevelKey, PlanRequest, PlanResponse, PlannedRoute } from '../api/types'

const ZERO: Record<LevelKey, number> = { low: 0, moderate: 0, high: 0, severe: 0, no_travel: 0, unknown: 0 }

export function makeCheckpoint(
  index: number,
  mile: number,
  level: LevelKey,
  over: Partial<Checkpoint> = {},
): Checkpoint {
  return {
    index,
    mile,
    covers_mi: [Math.max(0, mile - 5), mile + 5],
    lat: 41 + index * 0.1,
    lon: -88 - index * 0.1,
    eta: new Date(Date.UTC(2026, 11, 16, 15 + index)).toISOString(),
    conditions: { wind_mph: 12, gust_mph: 20, rain_in_hr: 0, snow_in_hr: 0 },
    factor_levels: { wind: 'low', rain: 'low', snow: 'low', load_rule: null },
    level,
    causes: ['wind', 'rain', 'snow'],
    ...over,
  }
}

export function makeRoute(id: string, label: string, over: Partial<PlannedRoute> = {}): PlannedRoute {
  return {
    id,
    label,
    via: 'I 90 West',
    provider: 'valhalla',
    generated: false,
    distance_mi: 20,
    duration_s: 1800,
    arrival_time: new Date(Date.UTC(2026, 11, 16, 16)).toISOString(),
    rank: 1,
    geometry: {
      type: 'LineString',
      coordinates: [
        [-88, 41],
        [-88.1, 41.1],
        [-88.2, 41.2],
      ],
    },
    summary: { miles_by_level: { ...ZERO, low: 20 }, avg_risk: 0, worst_level: 'low' },
    checkpoints: [makeCheckpoint(0, 0, 'low'), makeCheckpoint(1, 10, 'low'), makeCheckpoint(2, 20, 'low')],
    stops: [],
    ...over,
    travel_time_s: over.travel_time_s ?? over.duration_s ?? 1800,
  }
}

export function makePlan(over: Partial<PlanResponse> = {}): PlanResponse {
  return {
    departure_time: '2026-12-16T15:00:00Z',
    timezone: 'America/Chicago',
    load_weight_lb: 45000,
    checkpoint_spacing_mi: 10,
    rest_breaks: true,
    recommendation: {
      route_id: 'r2',
      ranking: ['r2', 'r1'],
      reason: 'Fewest Severe miles: 0 mi vs 8 mi on Route A.',
      safe_route_exists: true,
      decided_by: 'severe',
    },
    routes: [
      makeRoute('r1', 'Route A', {
        rank: 2,
        summary: { miles_by_level: { ...ZERO, low: 12, severe: 8 }, avg_risk: 1.2, worst_level: 'severe' },
      }),
      makeRoute('r2', 'Route B', { via: 'US 20', duration_s: 2400 }),
    ],
    heatmap: {
      start_time: '2026-12-16T15:00:00Z',
      hours: 49,
      spacing_mi: 10,
      cell_deg: [0.18, 0.14],
      points: [],
      levels: [],
    },
    warnings: [],
    timing_ms: { routing: 1200, weather: 800, compute: 90, total: 2100 },
    attribution: [],
    ...over,
  }
}

export function makeRequest(over: Partial<PlanRequest> = {}): PlanRequest {
  return {
    origin: { label: 'Chicago, Illinois', lat: 41.8781, lon: -87.6298, timezone: 'America/Chicago' },
    destination: { label: 'Minneapolis, Minnesota', lat: 44.9778, lon: -93.265 },
    departure_time: '2026-12-16T15:00:00.000Z',
    load_weight_lb: 45000,
    checkpoint_spacing_mi: 10,
    rest_breaks: true,
    timezone: 'America/Chicago',
    ...over,
  }
}
