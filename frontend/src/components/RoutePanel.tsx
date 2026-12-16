import { useEffect, useRef, useState } from 'react'
import type { Checkpoint, PlanRequest, PlanResponse, PlannedRoute, Stop } from '../api/types'
import { isHovered, type HoverTarget } from '../lib/hover'
import { formatClock, formatDuration, formatMiles, zoneLabel } from '../lib/format'
import { stopName, stopSummary } from '../lib/stops'
import { describeCauses, levelStyle } from '../lib/risk'
import { RiskBar } from './RiskBar'
import { WhyWinner } from './WhyWinner'

interface Props {
  plan: PlanResponse
  /** The request these results answer (the form may have changed since). */
  trip: PlanRequest
  /** True when the form no longer matches `trip`. */
  stale?: boolean
  /** The destination's zone, when known, to show the arrival in local time there too. */
  destZone?: string | null
  selectedId: string
  onSelect: (routeId: string) => void
  onFocusCheckpoint: (route: PlannedRoute, checkpoint: Checkpoint) => void
  onFocusStop: (route: PlannedRoute, stopIndex: number) => void
  /** The checkpoint or stop highlighted on both the map and the table. */
  hover?: HoverTarget | null
  onHover?: (target: HoverTarget | null) => void
}

type Row = { kind: 'checkpoint'; cp: Checkpoint } | { kind: 'stop'; stop: Stop; index: number }

/** Checkpoints and rest stops in driving order (a stop at a checkpoint's mile comes after it). */
function tableRows(route: PlannedRoute): Row[] {
  const rows: Row[] = route.checkpoints.map((cp) => ({ kind: 'checkpoint', cp }))
  route.stops.forEach((stop, index) => {
    const at = rows.findIndex((r) => r.kind === 'checkpoint' && r.cp.mile > stop.mile)
    rows.splice(at === -1 ? rows.length : at, 0, { kind: 'stop', stop, index })
  })
  return rows
}

function LevelBadge({ level }: { level: Checkpoint['level'] }) {
  const s = levelStyle(level)
  return (
    <span className="badge" style={{ background: s.color, color: s.ink }}>
      {s.label}
    </span>
  )
}

const town = (label: string) => label.split(',')[0]!

/** Copies the page address, which reopens this trip (the app keeps it up to date after each plan). */
function CopyLink() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const id = window.setTimeout(() => setState('idle'), 2500)
    return () => window.clearTimeout(id)
  }, [state])
  return (
    <>
      <button
        type="button"
        className="link-button"
        onClick={() =>
          navigator.clipboard
            .writeText(window.location.href)
            .then(() => setState('copied'))
            .catch(() => setState('failed'))
        }
      >
        Copy link to this trip
      </button>
      <span role="status" className="copy-status">
        {state === 'copied'
          ? ' Link copied.'
          : state === 'failed'
            ? ' Copy blocked by the browser: the address bar has the link.'
            : ''}
      </span>
    </>
  )
}

export function RoutePanel({
  plan,
  trip,
  stale = false,
  destZone = null,
  selectedId,
  onSelect,
  onFocusCheckpoint,
  onFocusStop,
  hover = null,
  onHover = () => {},
}: Props) {
  const rec = plan.recommendation
  const recommended = plan.routes.find((r) => r.id === rec.route_id)
  const selected = plan.routes.find((r) => r.id === selectedId) ?? plan.routes[0]!
  const byRank = [...plan.routes].sort((a, b) => a.rank - b.rank)
  const tbody = useRef<HTMLTableSectionElement>(null)

  // A dot hovered on the map: bring its row into view (inside the panel only, never the page).
  useEffect(() => {
    if (hover?.from !== 'map') return
    const row = tbody.current?.querySelector<HTMLElement>('tr.hovered')
    row?.scrollIntoView({ block: 'nearest' })
  }, [hover])

  const hoverProps = (kind: HoverTarget['kind'], index: number) => {
    const target: HoverTarget = { routeId: selected.id, kind, index, from: 'table' }
    return {
      onMouseEnter: () => onHover(target),
      onMouseLeave: () => onHover(null),
      onFocus: () => onHover(target),
      onBlur: () => onHover(null),
    }
  }
  const rowClass = (kind: HoverTarget['kind'], index: number, base = '') =>
    [base, isHovered(hover, selected.id, kind, index) ? 'hovered' : ''].filter(Boolean).join(' ') || undefined

  return (
    <section className="results" id="results" aria-label="Route comparison" tabIndex={-1}>
      <div className={`recommendation ${rec.safe_route_exists ? 'safe' : 'unsafe'}`} role="status">
        <p className="eyebrow">{rec.safe_route_exists ? 'Recommended' : 'No safe route'}</p>
        <h2>
          {recommended?.label}
          {recommended?.via ? <span className="muted"> via {recommended.via}</span> : null}
        </h2>
        <p>{rec.reason}</p>
        <WhyWinner routes={plan.routes} winnerId={rec.route_id} decidedBy={rec.decided_by} />
      </div>

      {stale && (
        <p className="stale-note" role="status">
          The trip details have changed since this plan. Press Plan routes to update it.
        </p>
      )}

      <p className="trip-summary muted small">
        {town(trip.origin.label)} → {town(trip.destination.label)} · leaves{' '}
        {formatClock(plan.departure_time, plan.timezone)} · {plan.load_weight_lb.toLocaleString('en-US')} lb ·
        weather every {plan.checkpoint_spacing_mi} mi · rest breaks {plan.rest_breaks ? 'on' : 'off'}. Times
        are in {zoneLabel(plan.timezone)}, local time at the start. <CopyLink />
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
                  <span>{formatDuration(route.duration_s)} driving</span>
                  <span>
                    Arrive {formatClock(route.arrival_time, plan.timezone)}
                    {destZone &&
                      formatClock(route.arrival_time, destZone) !==
                        formatClock(route.arrival_time, plan.timezone) && (
                        <span className="muted">
                          {' '}
                          ({formatClock(route.arrival_time, destZone)} in {town(trip.destination.label)})
                        </span>
                      )}
                  </span>
                </span>
                {stopSummary(route) && <span className="route-stops">Rest stops: {stopSummary(route)}</span>}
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
          {selected.stops.length > 0 && ` and rest stops (${selected.stops.length})`}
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
          <tbody ref={tbody}>
            {tableRows(selected).map((row) =>
              row.kind === 'stop' ? (
                <tr
                  key={`stop-${row.index}`}
                  className={rowClass('stop', row.index, 'stop-row')}
                  {...hoverProps('stop', row.index)}
                >
                  <td>
                    <button type="button" className="link" onClick={() => onFocusStop(selected, row.index)}>
                      {Math.round(row.stop.mile)}
                    </button>
                  </td>
                  <td>
                    {formatClock(row.stop.start, plan.timezone, false)}–
                    {formatClock(row.stop.end, plan.timezone, false)}
                  </td>
                  <td colSpan={2}>
                    <span className="badge stop-badge">{row.stop.kind === 'rest' ? 'Rest' : 'Break'}</span>{' '}
                    <span className="muted small">{stopName(row.stop)}, parked</span>
                  </td>
                </tr>
              ) : (
                <tr
                  key={row.cp.index}
                  className={rowClass('checkpoint', row.cp.index)}
                  {...hoverProps('checkpoint', row.cp.index)}
                >
                  <td>
                    <button
                      type="button"
                      className="link"
                      onClick={() => onFocusCheckpoint(selected, row.cp)}
                    >
                      {Math.round(row.cp.mile)}
                    </button>
                  </td>
                  <td>{formatClock(row.cp.eta, plan.timezone, false)}</td>
                  <td>
                    <LevelBadge level={row.cp.level} />
                    {row.cp.causes.length > 0 && row.cp.level !== 'low' && (
                      <span className="muted small"> {describeCauses(row.cp.causes)}</span>
                    )}
                  </td>
                  <td className="num">
                    {row.cp.conditions
                      ? `${Math.round(row.cp.conditions.wind_mph)} mph · ${row.cp.conditions.rain_in_hr.toFixed(2)} · ${row.cp.conditions.snow_in_hr.toFixed(2)} in/hr`
                      : 'no forecast'}
                  </td>
                </tr>
              ),
            )}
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
