import type { LevelKey, RouteSummary } from '../api/types'
import { LEVELS } from '../lib/risk'

/** Stacked bar of miles per risk level, with a text equivalent for screen readers. */
export function RiskBar({ summary, total }: { summary: RouteSummary; total: number }) {
  const parts = LEVELS.map((l) => ({ ...l, miles: summary.miles_by_level[l.key as LevelKey] ?? 0 })).filter(
    (p) => p.miles > 0,
  )
  const text = parts.map((p) => `${p.label} ${Math.round(p.miles)} mi`).join(', ')
  return (
    <div className="risk-bar" role="img" aria-label={`Miles by risk: ${text}`}>
      {parts.map((p) => (
        <span
          key={p.key}
          style={{ flexGrow: p.miles / Math.max(total, 1), background: p.color }}
          title={`${p.label}: ${Math.round(p.miles)} mi`}
        />
      ))}
    </div>
  )
}
