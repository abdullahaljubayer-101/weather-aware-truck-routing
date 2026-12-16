import { useEffect, useRef, useState } from 'react'
import { getTimezone } from '../api/client'
import type { Place, PlanRequest } from '../api/types'
import {
  browserZone,
  formatClock,
  fromZonedInputValue,
  nextWholeHour,
  toZonedInputValue,
  zoneLabel,
} from '../lib/format'
import { EXAMPLES } from '../lib/examples'
import { haversineMi } from '../lib/geometry'
import { PlaceSearch } from './PlaceSearch'

const SPACINGS = [10, 25, 50] as const
type Spacing = (typeof SPACINGS)[number]
const MAX_LOAD_LB = 120_000
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const MIN_TRIP_MI = 0.5

export type FieldErrors = Partial<
  Record<'origin' | 'destination' | 'departure_time' | 'load_weight_lb' | 'checkpoint_spacing_mi', string>
>

/** The zone the departure is entered in: the origin's once known, the viewer's until then. */
interface TripZone {
  name: string
  source: 'viewer' | 'origin' | 'looking-up' | 'fallback'
}

interface Props {
  busy: boolean
  serverErrors: FieldErrors
  /** `key` identifies the form's contents, so the app can tell when results no longer match it. */
  onSubmit: (request: PlanRequest, key: string) => void
  onDraftChange?: (key: string) => void
  /** A trip from a shared link: fills the form and, if its departure is still ahead, plans it. */
  initial?: PlanRequest | null
}

/** A departure the API accepts: at most 1 hour ago, at most 7 days ahead. */
function departureInRange(iso: string, now = Date.now()): boolean {
  const t = Date.parse(iso)
  return t >= now - HOUR_MS && t <= now + 7 * DAY_MS
}

export function TripForm({ busy, serverErrors, onSubmit, onDraftChange, initial = null }: Props) {
  const [shared] = useState(() =>
    initial ? { trip: initial, current: departureInRange(initial.departure_time) } : null,
  )
  const [origin, setOrigin] = useState<Place | null>(initial?.origin ?? null)
  const [destination, setDestination] = useState<Place | null>(initial?.destination ?? null)
  const [zone, setZone] = useState<TripZone>(() =>
    initial ? { name: initial.timezone, source: 'origin' } : { name: browserZone(), source: 'viewer' },
  )
  const [departure, setDeparture] = useState(() =>
    shared?.current
      ? toZonedInputValue(new Date(shared.trip.departure_time), shared.trip.timezone)
      : toZonedInputValue(nextWholeHour(), initial?.timezone ?? browserZone()),
  )
  const [departureEdited, setDepartureEdited] = useState(Boolean(shared?.current))
  const [load, setLoad] = useState(initial ? String(initial.load_weight_lb) : '45000')
  const [spacing, setSpacing] = useState<Spacing>(initial?.checkpoint_spacing_mi ?? 25)
  const [restBreaks, setRestBreaks] = useState(initial?.rest_breaks ?? true)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [mountedAt] = useState(() => Date.now())
  const lookup = useRef<{ controller: AbortController; done: Promise<string> } | null>(null)

  const draftKey = JSON.stringify([
    origin && [origin.lat, origin.lon],
    destination && [destination.lat, destination.lon],
    departure,
    zone.name,
    load.trim(),
    spacing,
    restBreaks,
  ])
  useEffect(() => onDraftChange?.(draftKey), [draftKey, onDraftChange])

  // Bounds for the picker in the trip zone (the server re-checks against its own clock).
  const minDeparture = toZonedInputValue(new Date(mountedAt - HOUR_MS), zone.name)
  const maxDeparture = toZonedInputValue(new Date(mountedAt + 7 * DAY_MS), zone.name)

  function applyZone(name: string, source: TripZone['source']) {
    setZone({ name, source })
    // Until the user sets a time, suggest the next whole hour in the trip's own clock.
    if (!departureEdited) setDeparture(toZonedInputValue(nextWholeHour(), name))
  }

  function changeOrigin(place: Place | null) {
    setOrigin(place)
    lookup.current?.controller.abort()
    lookup.current = null
    if (!place) return applyZone(browserZone(), 'viewer')
    if (place.timezone) return applyZone(place.timezone, 'origin')
    const controller = new AbortController()
    setZone((z) => ({ ...z, source: 'looking-up' }))
    const done = getTimezone(place.lat, place.lon, controller.signal).then(
      (name) => {
        applyZone(name, 'origin')
        return name
      },
      () => {
        if (controller.signal.aborted) return browserZone()
        applyZone(browserZone(), 'fallback')
        return browserZone()
      },
    )
    lookup.current = { controller, done }
  }

  function validate(zoneName: string): { request?: PlanRequest; errors: FieldErrors } {
    const found: FieldErrors = {}
    if (!origin) found.origin = 'Pick a starting place from the list.'
    if (!destination) found.destination = 'Pick a destination from the list.'
    else if (
      origin &&
      haversineMi([origin.lon, origin.lat], [destination.lon, destination.lat]) < MIN_TRIP_MI
    )
      found.destination = 'Choose a destination different from the starting place.'
    const when = fromZonedInputValue(departure, zoneName)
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
        rest_breaks: restBreaks,
        timezone: zoneName,
      },
    }
  }

  // A shared link with a departure still ahead plans straight away, as if Plan routes was pressed.
  const autoPlanned = useRef(false)
  useEffect(() => {
    if (!shared?.current || autoPlanned.current) return
    autoPlanned.current = true
    const { request } = validate(zone.name)
    if (request) onSubmit(request, draftKey)
  })

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    // If the origin's zone is still being looked up, wait for it: the departure is read in it.
    const zoneName = lookup.current ? await lookup.current.done : zone.name
    const { request, errors: found } = validate(zoneName)
    setErrors(found)
    if (request) onSubmit(request, draftKey)
  }

  // The departure is always read as local time at the start. Until a start is chosen there is no zone to name.
  const zoneHint = !origin
    ? 'Choose a starting place to set the time zone.'
    : zone.source === 'looking-up'
      ? "Finding the start's time zone…"
      : zone.source === 'fallback'
        ? `Couldn't find the start's time zone, so yours (${zoneLabel(zone.name)}) is used.`
        : `${zoneLabel(zone.name)} in ${origin.label.split(',')[0]}`

  const err = (k: keyof FieldErrors) => errors[k] ?? serverErrors[k]

  return (
    <form className="trip-form" onSubmit={submit} noValidate aria-label="Trip details">
      {shared && !shared.current && (
        <p className="stale-note" role="status">
          This shared trip left {formatClock(shared.trip.departure_time, shared.trip.timezone)}, which has
          passed, so the next hour is filled in. Press Plan routes for the current forecast.
        </p>
      )}
      <div className="examples">
        <span>Try:</span>
        {EXAMPLES.map((ex) => (
          <button
            key={ex.name}
            type="button"
            className="chip"
            onClick={() => {
              changeOrigin(ex.origin)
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
        onChange={changeOrigin}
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
          Departure <span className="muted">(local time at the start)</span>
        </label>
        <input
          id="departure"
          type="datetime-local"
          value={departure}
          min={minDeparture}
          max={maxDeparture}
          step={900}
          aria-invalid={err('departure_time') ? true : undefined}
          aria-describedby={err('departure_time') ? 'departure-zone departure-error' : 'departure-zone'}
          onChange={(e) => {
            setDeparture(e.target.value)
            setDepartureEdited(true)
          }}
        />
        <p id="departure-zone" className={zone.source === 'fallback' ? 'field-hint warn' : 'field-hint'}>
          {zoneHint}
        </p>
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
      <div className="field toggle-field">
        <label className="toggle">
          <input
            type="checkbox"
            checked={restBreaks}
            aria-describedby="rest-hint"
            onChange={(e) => setRestBreaks(e.target.checked)}
          />
          <span>Driver rest breaks</span>
        </label>
        <p id="rest-hint" className="field-hint">
          US hours of service: 30 min break after 8 h of driving, 10 h off after 11 h. Turn off for team
          drivers.
        </p>
      </div>
      <button type="submit" className="primary" disabled={busy}>
        {busy ? 'Planning…' : 'Plan routes'}
      </button>
    </form>
  )
}
