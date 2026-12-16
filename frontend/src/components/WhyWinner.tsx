import type { DecidedBy, PlannedRoute } from '../api/types'

/** The ranking steps in the order the backend applies them (DECISIONS.md 6.1). */
const STEPS: { key: DecidedBy; label: string; value: (r: PlannedRoute) => string }[] = [
  { key: 'no_travel', label: 'No Travel miles', value: (r) => miles(r.summary.miles_by_level.no_travel) },
  { key: 'severe', label: 'Severe miles', value: (r) => miles(r.summary.miles_by_level.severe) },
  { key: 'high', label: 'High miles', value: (r) => miles(r.summary.miles_by_level.high) },
  {
    key: 'avg_risk',
    label: 'Avg risk (0–4)',
    value: (r) => (r.summary.avg_risk === null ? '–' : r.summary.avg_risk.toFixed(2)),
  },
  { key: 'time', label: 'Travel time', value: (r) => hoursMinutes(r.travel_time_s) },
]

/** "23h 46m": compact, so three routes fit side by side in the panel. */
function hoursMinutes(seconds: number): string {
  const total = Math.round(seconds / 60)
  const h = Math.floor(total / 60)
  const m = total % 60
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${String(m).padStart(2, '0')}m`
}

function miles(mi: number): string {
  return mi >= 10 || mi === 0 ? `${Math.round(mi)}` : mi.toFixed(1)
}

interface Props {
  routes: PlannedRoute[]
  winnerId: string
  decidedBy: DecidedBy
}

/**
 * How the ranking reached its pick: each row is one rule, applied top to bottom; the first
 * row where the routes differ decides. Rows above it are ties, rows below were not needed.
 */
export function WhyWinner({ routes, winnerId, decidedBy }: Props) {
  if (routes.length < 2) return null
  const byRank = [...routes].sort((a, b) => a.rank - b.rank)
  const short = (r: PlannedRoute) => r.label.replace('Route ', '')
  const [first, second] = [short(byRank[0]!), short(byRank[1]!)]
  const decider = STEPS.findIndex((s) => s.key === decidedBy)
  const state = (i: number) =>
    decider === -1 ? 'tied' : i < decider ? 'tied' : i === decider ? 'decider' : 'unused'

  return (
    <table className="why">
      <caption>
        How the pick was made: rules are checked top to bottom, and the first one where the routes differ
        decides.
      </caption>
      <thead>
        <tr>
          <th scope="col">Rule</th>
          {byRank.map((r) => (
            <th scope="col" key={r.id} className={r.id === winnerId ? 'winner' : undefined}>
              {short(r)}
              {r.id === winnerId && <span className="sr-only"> (recommended)</span>}
            </th>
          ))}
          <th scope="col">
            <span className="sr-only">Result</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {STEPS.map((step, i) => (
          <tr key={step.key} className={state(i)}>
            <th scope="row">{step.label}</th>
            {byRank.map((r) => (
              <td key={r.id} className={r.id === winnerId ? 'winner' : undefined}>
                {step.value(r)}
              </td>
            ))}
            <td className="why-note">
              {state(i) === 'tied' ? `${first} = ${second}` : state(i) === 'decider' ? `${first} wins` : ''}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
