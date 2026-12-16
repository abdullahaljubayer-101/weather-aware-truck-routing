import { useState } from 'react'
import type { Place, PlanRequest } from '../api/types'
import { fromLocalInputValue, nextWholeHour, timeZoneName, toLocalInputValue } from '../lib/format'
import { EXAMPLES } from '../lib/examples'
import { PlaceSearch } from './PlaceSearch'

const SPACINGS = [10, 25, 50] as const
type Spacing = (typeof SPACINGS)[number]
const MAX_LOAD_LB = 120_000
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

export type FieldErrors = Partial<
  Record<'origin' | 'destination' | 'departure_time' | 'load_weight_lb' | 'checkpoint_spacing_mi', string>
>

interface Props {
  busy: boolean
  serverErrors: FieldErrors
  onSubmit: (request: PlanRequest) => void
}

export function TripForm({ busy, serverErrors, onSubmit }: Props) {
  const [origin, setOrigin] = useState<Place | null>(null)
  const [destination, setDestination] = useState<Place | null>(null)
  const [departure, setDeparture] = useState(() => toLocalInputValue(nextWholeHour()))
  const [load, setLoad] = useState('45000')
  const [spacing, setSpacing] = useState<Spacing>(25)
  const [errors, setErrors] = useState<FieldErrors>({})

  // Bounds for the picker, fixed when the form mounts (the server re-checks against its own clock).
  const [[minDeparture, maxDeparture]] = useState(() => {
    const now = Date.now()
    return [toLocalInputValue(new Date(now - HOUR_MS)), toLocalInputValue(new Date(now + 7 * DAY_MS))]
  })

  function validate(): { request?: PlanRequest; errors: FieldErrors } {
    const found: FieldErrors = {}
    if (!origin) found.origin = 'Pick a starting place from the list.'
    if (!destination) found.destination = 'Pick a destination from the list.'
    const when = fromLocalInputValue(departure)
    if (!when) found.departure_time = 'Enter a departure date and time.'
    else if (when.getTime() < Date.now() - HOUR_MS)
      found.departure_time = 'Departure can be at most 1 hour ago.'
    else if (when.getTime() > Date.now() + 7 * DAY_MS)
      found.departure_time = 'Departure must be within 7 days (forecast range).'
    const loadLb = Number(load)
    if (load.trim() === '' || !Number.isFinite(loadLb))
      found.load_weight_lb = 'Enter the load weight in pounds.'
    else if (loadLb < 0 || loadLb > MAX_LOAD_LB)
      found.load_weight_lb = `Use 0 to ${MAX_LOAD_LB.toLocaleString('en-US')} lb.`
    if (Object.keys(found).length || !origin || !destination || !when) return { errors: found }
    return {
      errors: found,
      request: {
        origin,
        destination,
        departure_time: when.toISOString(),
        load_weight_lb: loadLb,
        checkpoint_spacing_mi: spacing,
      },
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const { request, errors: found } = validate()
    setErrors(found)
    if (request) onSubmit(request)
  }

  const err = (k: keyof FieldErrors) => errors[k] ?? serverErrors[k]

  return (
    <form className="trip-form" onSubmit={submit} noValidate aria-label="Trip details">
      <div className="examples">
        <span>Try:</span>
        {EXAMPLES.map((ex) => (
          <button
            key={ex.name}
            type="button"
            className="chip"
            onClick={() => {
              setOrigin(ex.origin)
              setDestination(ex.destination)
              setErrors({})
            }}
          >
            {ex.name}
          </button>
        ))}
      </div>
      <PlaceSearch
        label="From"
        placeholder="City or address"
        value={origin}
        onChange={setOrigin}
        error={err('origin')}
      />
      <PlaceSearch
        label="To"
        placeholder="City or address"
        value={destination}
        onChange={setDestination}
        error={err('destination')}
      />
      <div className="field">
        <label htmlFor="departure">
          Departure <span className="muted">({timeZoneName()})</span>
        </label>
        <input
          id="departure"
          type="datetime-local"
          value={departure}
          min={minDeparture}
          max={maxDeparture}
          step={900}
          aria-invalid={err('departure_time') ? true : undefined}
          aria-describedby={err('departure_time') ? 'departure-error' : undefined}
          onChange={(e) => setDeparture(e.target.value)}
        />
        {err('departure_time') && (
          <p id="departure-error" className="field-error">
            {err('departure_time')}
          </p>
        )}
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor="load">Load weight (lb)</label>
          <input
            id="load"
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_LOAD_LB}
            step={500}
            value={load}
            aria-invalid={err('load_weight_lb') ? true : undefined}
            aria-describedby={err('load_weight_lb') ? 'load-error' : undefined}
            onChange={(e) => setLoad(e.target.value)}
          />
          {err('load_weight_lb') && (
            <p id="load-error" className="field-error">
              {err('load_weight_lb')}
            </p>
          )}
        </div>
        <fieldset className="field spacing">
          <legend>Check weather every</legend>
          <div className="segmented">
            {SPACINGS.map((s) => (
              <label key={s} className={s === spacing ? 'on' : undefined}>
                <input
                  type="radio"
                  name="spacing"
                  value={s}
                  checked={s === spacing}
                  onChange={() => setSpacing(s)}
                />
                {s} mi
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <button type="submit" className="primary" disabled={busy}>
        {busy ? 'Planning…' : 'Plan routes'}
      </button>
    </form>
  )
}
