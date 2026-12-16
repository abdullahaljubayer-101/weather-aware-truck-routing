import type { Cause, LevelKey } from '../api/types'

export interface LevelStyle {
  key: LevelKey
  label: string
  /** Fill colour on the map and in bars. */
  color: string
  /** Text colour that stays readable on `color` (WCAG AA). */
  ink: string
}

/** Ordered Low → No Travel, then Unknown. Index 0–4 matches the API's numeric levels. */
export const LEVELS: readonly LevelStyle[] = [
  { key: 'low', label: 'Low', color: '#1f7a44', ink: '#ffffff' },
  { key: 'moderate', label: 'Moderate', color: '#e6c229', ink: '#1f1a05' },
  { key: 'high', label: 'High', color: '#f07f22', ink: '#1f1205' },
  { key: 'severe', label: 'Severe', color: '#d1281e', ink: '#ffffff' },
  { key: 'no_travel', label: 'No Travel', color: '#5b0a3e', ink: '#ffffff' },
  { key: 'unknown', label: 'Unknown', color: '#9aa1ab', ink: '#111827' },
]

const BY_KEY = new Map(LEVELS.map((l) => [l.key, l]))

export function levelStyle(key: LevelKey): LevelStyle {
  return BY_KEY.get(key) ?? LEVELS[5]!
}

/** Numeric heatmap level (0–4, null) → style. */
export function levelFromIndex(index: number | null): LevelStyle {
  return index === null ? LEVELS[5]! : (LEVELS[index] ?? LEVELS[5]!)
}

const CAUSE_LABEL: Record<Cause, string> = { wind: 'wind', rain: 'rain', snow: 'snow', load: 'load weight' }

export function describeCauses(causes: Cause[]): string {
  return causes.map((c) => CAUSE_LABEL[c]).join(' + ')
}

/** MapLibre `match` expression that colours a feature by its `level` property. */
export function levelColorExpression(property = 'level'): unknown[] {
  return ['match', ['get', property], ...LEVELS.flatMap((l) => [l.key, l.color]), LEVELS[5]!.color]
}
