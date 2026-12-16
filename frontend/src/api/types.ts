/** Types for the API contract in docs/DECISIONS.md, section 9. */

export type RiskKey = 'low' | 'moderate' | 'high' | 'severe' | 'no_travel'
export type LevelKey = RiskKey | 'unknown'
export type Cause = 'wind' | 'rain' | 'snow' | 'load'

export interface Place {
  label: string
  lat: number
  lon: number
  /** IANA zone, when already known (example trips); otherwise looked up from /api/timezone. */
  timezone?: string
}

export interface Conditions {
  wind_mph: number
  gust_mph: number | null
  rain_in_hr: number
  snow_in_hr: number
}

export interface Checkpoint {
  index: number
  mile: number
  covers_mi: [number, number]
  lat: number
  lon: number
  eta: string
  conditions: Conditions | null
  factor_levels: {
    wind: RiskKey | null
    rain: RiskKey | null
    snow: RiskKey | null
    load_rule: RiskKey | null
  }
  level: LevelKey
  causes: Cause[]
}

/** A rest stop under US hours of service: a 30 min break or a 10 h rest. */
export interface Stop {
  kind: 'break' | 'rest'
  mile: number
  lat: number
  lon: number
  start: string
  end: string
  duration_s: number
}

export type DecidedBy = 'no_travel' | 'severe' | 'high' | 'avg_risk' | 'time' | 'tie' | 'only_route'

export interface RouteSummary {
  miles_by_level: Record<LevelKey, number>
  avg_risk: number | null
  worst_level: LevelKey
}

export interface PlannedRoute {
  id: string
  label: string
  via: string | null
  provider: 'valhalla' | 'osrm'
  generated: boolean
  distance_mi: number
  /** Driving time only. */
  duration_s: number
  /** Departure to arrival: driving plus rest stops. */
  travel_time_s: number
  arrival_time: string
  rank: number
  geometry: { type: 'LineString'; coordinates: [number, number][] }
  summary: RouteSummary
  checkpoints: Checkpoint[]
  stops: Stop[]
}

export interface Heatmap {
  start_time: string
  hours: number
  spacing_mi: number
  cell_deg: [number, number]
  points: [number, number][]
  /** levels[point][hour]: 0 = Low … 4 = No Travel, null = no forecast. */
  levels: (number | null)[][]
}

export interface PlanRequest {
  origin: Place
  destination: Place
  departure_time: string
  load_weight_lb: number
  checkpoint_spacing_mi: 10 | 25 | 50
  /** Add US hours-of-service rest stops to the ETAs. */
  rest_breaks: boolean
  /** Zone the trip's times are shown in: the origin's. */
  timezone: string
}

export interface PlanResponse {
  departure_time: string
  timezone: string
  load_weight_lb: number
  checkpoint_spacing_mi: number
  rest_breaks: boolean
  recommendation: {
    route_id: string
    ranking: string[]
    reason: string
    safe_route_exists: boolean
    /** The ranking step that separated the winner from the runner-up. */
    decided_by: DecidedBy
  }
  routes: PlannedRoute[]
  heatmap: Heatmap
  warnings: string[]
  timing_ms: { routing: number; weather: number; compute: number; total: number }
  attribution: string[]
}
