import type { Checkpoint, PlanResponse, PlannedRoute } from '../api/types'
import { formatClock, formatDuration, formatMiles, zoneLabel } from '../lib/format'
import { describeCauses, levelStyle } from '../lib/risk'
import { RiskBar } from './RiskBar'

interface Props {
  plan: PlanResponse
  selectedId: string
  onSelect: (routeId: string) => void
  onFocusCheckpoint: (route: PlannedRoute, checkpoint: Checkpoint) => void
}

function LevelBadge({ level }: { level: Checkpoint['level'] }) {
  const s = levelStyle(level)
  return (
    <span className="badge" style={{ background: s.color, color: s.ink }}>
      {s.label}
    </span>
  )
}

export function RoutePanel({ plan, selectedId, onSelect, onFocusCheckpoint }: Props) {
  const rec = plan.recommendation
  const recommended = plan.routes.find((r) => r.id === rec.route_id)
  const selected = plan.routes.find((r) => r.id === selectedId) ?? plan.routes[0]!
  const byRank = [...plan.routes].sort((a, b) => a.rank - b.rank)

  return (
    <section className="results" id="results" aria-label="Route comparison" tabIndex={-1}>
      <div className={`recommendation ${rec.safe_route_exists ? 'safe' : 'unsafe'}`} role="status">
        <p className="eyebrow">{rec.safe_route_exists ? 'Recommended' : 'No safe route'}</p>
        <h2>
          {recommended?.label}
          {recommended?.via ? <span className="muted"> via {recommended.via}</span> : null}
        </h2>
        <p>{rec.reason}</p>
      </div>

      <p className="muted small">
        Times are in {zoneLabel(plan.timezone)}, the origin&apos;s local time. Departure{' '}
        {formatClock(plan.departure_time, plan.timezone)}.
      </p>

      {plan.warnings.length > 0 && (
        <ul className="warnings" aria-label="Warnings">
          {plan.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}

      <ol className="route-list">
        {byRank.map((route) => {
          const s = route.summary
          const isRec = route.id === rec.route_id
          return (
            <li key={route.id}>
              <button
                type="button"
                className={`route-card${route.id === selected.id ? ' selected' : ''}`}
                aria-pressed={route.id === selected.id}
                onClick={() => onSelect(route.id)}
              >
                <span className="route-head">
                  <span className="route-name">
                    <span className="rank">#{route.rank}</span> {route.label}
                    {route.via && <span className="muted"> via {route.via}</span>}
                  </span>
                  {isRec && <span className="tag">Best</span>}
                </span>
                <span className="route-stats">
                  <span>{formatMiles(route.distance_mi)}</span>
                  <span>{formatDuration(route.duration_s)}</span>
                  <span>Arrive {formatClock(route.arrival_time, plan.timezone)}</span>
                </span>
                <RiskBar summary={s} total={route.distance_mi} />
                <span className="route-risk">
                  <span>
                    Severe{' '}
                    <strong>{formatMiles(s.miles_by_level.severe + s.miles_by_level.no_travel)}</strong>
                  </span>
                  <span>
                    High <strong>{formatMiles(s.miles_by_level.high)}</strong>
                  </span>
                  <span>
                    Avg risk <strong>{s.avg_risk === null ? '–' : s.avg_risk.toFixed(2)}</strong>
                  </span>
                  <span>
                    Worst <LevelBadge level={s.worst_level} />
                  </span>
                </span>
                {(route.generated || route.provider === 'osrm') && (
                  <span className="route-note">
                    {route.generated ? 'Generated through a nearby via point. ' : ''}
                    {route.provider === 'osrm' ? 'Car routing (OSRM): times may be optimistic.' : ''}
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ol>

      <details className="checkpoints" open>
        <summary>
          {selected.label} checkpoints ({selected.checkpoints.length})
        </summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Mile</th>
              <th scope="col">ETA ({zoneLabel(plan.timezone)})</th>
              <th scope="col">Risk</th>
              <th scope="col">Wind / rain / snow</th>
            </tr>
          </thead>
          <tbody>
            {selected.checkpoints.map((cp) => (
              <tr key={cp.index}>
                <td>
                  <button type="button" className="link" onClick={() => onFocusCheckpoint(selected, cp)}>
                    {Math.round(cp.mile)}
                  </button>
                </td>
                <td>{formatClock(cp.eta, plan.timezone, false)}</td>
                <td>
                  <LevelBadge level={cp.level} />
                  {cp.causes.length > 0 && cp.level !== 'low' && (
                    <span className="muted small"> {describeCauses(cp.causes)}</span>
                  )}
                </td>
                <td className="num">
                  {cp.conditions
                    ? `${Math.round(cp.conditions.wind_mph)} mph · ${cp.conditions.rain_in_hr.toFixed(2)} · ${cp.conditions.snow_in_hr.toFixed(2)} in/hr`
                    : 'no forecast'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>

      <p className="timing muted small">
        Planned in {(plan.timing_ms.total / 1000).toFixed(1)} s (routing{' '}
        {(plan.timing_ms.routing / 1000).toFixed(1)} s, weather {(plan.timing_ms.weather / 1000).toFixed(1)}{' '}
        s).
      </p>
    </section>
  )
}
