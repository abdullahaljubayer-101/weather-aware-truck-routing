import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, getHealth, getTimezone, planTrip } from './api/client'
import type { PlanRequest, PlanResponse } from './api/types'
import { HeatmapControls } from './components/HeatmapControls'
import { MapErrorBoundary } from './components/MapErrorBoundary'
import type { CheckpointFocus } from './components/MapView'
import { PlanError, PlanLoading } from './components/PlanStatus'
import { RoutePanel } from './components/RoutePanel'
import { TripForm, type FieldErrors } from './components/TripForm'
import { formatClock, formatMiles, nextWholeHour } from './lib/format'
import type { HoverTarget } from './lib/hover'
import { decodeTrip, encodeTrip } from './lib/share'
import { EXAMPLES } from './lib/examples'
import { Welcome } from './components/Welcome'
import { pointAtMile, truckMileAt } from './lib/geometry'
import { describeFailure } from './lib/errors'
import { prefersReducedMotion } from './lib/motion'
import { stopName } from './lib/stops'

const CONTACT_EMAIL = __CONTACT_EMAIL__

// MapLibre is the largest dependency; load it after the form is on screen.
const MapView = lazy(() => import('./components/MapView'))

type PlanState =
  | { kind: 'idle' }
  | { kind: 'loading'; startedAt: number; key: string }
  | { kind: 'done'; plan: PlanResponse; request: PlanRequest; key: string }
  | { kind: 'error'; message: string; retryable: boolean; request: PlanRequest; key: string }

function fieldErrorsFrom(error: ApiError): FieldErrors {
  const out: FieldErrors = {}
  for (const [key, messages] of Object.entries(error.fields)) {
    const top = key.split('.')[0] as keyof FieldErrors
    const message = messages[0]
    if (message && !out[top]) out[top] = message
  }
  return out
}

export default function App() {
  const [state, setState] = useState<PlanState>({ kind: 'idle' })
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [focus, setFocus] = useState<CheckpointFocus | null>(null)
  const [serverErrors, setServerErrors] = useState<FieldErrors>({})
  const [apiDown, setApiDown] = useState(false)
  const [hour, setHour] = useState(0)
  const [heatVisible, setHeatVisible] = useState(true)
  const inFlight = useRef<{ controller: AbortController; key: string } | null>(null)
  const [draftKey, setDraftKey] = useState('')
  const onDraftChange = useCallback((key: string) => setDraftKey(key), [])
  const [hover, setHover] = useState<HoverTarget | null>(null)
  // What the form starts from: a trip from a shared link (read once; the address is updated after
  // each plan), or an example picked on the welcome card. A new seed remounts the form, which
  // fills itself and plans when the departure is still ahead.
  const [seed, setSeed] = useState(() => ({ trip: decodeTrip(window.location.search), n: 0 }))
  function tryExample(i: number) {
    const ex = EXAMPLES[i]!
    const zone = ex.origin.timezone ?? 'UTC'
    setSeed((s) => ({
      n: s.n + 1,
      trip: {
        origin: ex.origin,
        destination: ex.destination,
        departure_time: nextWholeHour().toISOString(),
        load_weight_lb: 45000,
        checkpoint_spacing_mi: 25,
        rest_breaks: true,
        timezone: zone,
      },
    }))
  }
  const [destZone, setDestZone] = useState<{ plan: PlanResponse; zone: string } | null>(null)

  // Wakes the API (serverless cold start) while the user fills the form.
  useEffect(() => {
    const controller = new AbortController()
    getHealth(controller.signal)
      .then(() => setApiDown(false))
      .catch(() => {
        if (!controller.signal.aborted) setApiDown(true)
      })
    return () => controller.abort()
  }, [])

  // New results: move keyboard and screen-reader focus to them (the form stays above).
  const planForFocus = state.kind === 'done' ? state.plan : null
  useEffect(() => {
    if (!planForFocus) return
    const results = document.getElementById('results')
    results?.focus({ preventScroll: true })
    const behavior = prefersReducedMotion() ? 'auto' : 'smooth'
    if (window.matchMedia?.('(min-width: 861px)').matches)
      results?.scrollIntoView?.({ behavior, block: 'start' })
    // Phones: the map with the routes is now at the top of the page, so go there.
    else window.scrollTo?.({ top: 0, behavior })
  }, [planForFocus])

  // After a plan, find the destination's own zone so the arrival can be shown in local time there too.
  const donePlan = state.kind === 'done' ? state : null
  useEffect(() => {
    if (!donePlan) return
    const { plan, request } = donePlan
    const dest = request.destination
    if (dest.timezone) return // known already (example trips)
    const controller = new AbortController()
    getTimezone(dest.lat, dest.lon, controller.signal)
      .then((zone) => setDestZone({ plan, zone }))
      .catch(() => {}) // optional extra: the origin-zone arrival is already shown
    return () => controller.abort()
  }, [donePlan])

  function cancel() {
    inFlight.current?.controller.abort()
    inFlight.current = null
    setState({ kind: 'idle' })
  }

  async function submit(request: PlanRequest, key: string) {
    // A second press (double-click) for the same trip while it is loading changes nothing.
    if (inFlight.current?.key === key) return
    inFlight.current?.controller.abort()
    const controller = new AbortController()
    inFlight.current = { controller, key }
    setServerErrors({})
    setState({ kind: 'loading', startedAt: Date.now(), key })
    try {
      const plan = await planTrip(request, controller.signal)
      setApiDown(false)
      setSelectedId(plan.recommendation.route_id)
      setFocus(null)
      setHour(0)
      setState({ kind: 'done', plan, request, key })
      // The address now reopens this trip: copy it to share the plan.
      window.history.replaceState(null, '', `${window.location.pathname}?${encodeTrip(request)}`)
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof ApiError && e.code === 'validation_error') setServerErrors(fieldErrorsFrom(e))
      setState({ kind: 'error', ...describeFailure(e), request, key })
    } finally {
      if (inFlight.current?.controller === controller) inFlight.current = null
    }
  }

  const plan = state.kind === 'done' ? state.plan : null
  const selectedRoute = plan?.routes.find((r) => r.id === selectedId) ?? null

  // Where the selected route's truck is at the slider's hour (from the checkpoint ETAs).
  const truck = useMemo(() => {
    if (!plan || !selectedRoute) return null
    const at = Date.parse(plan.heatmap.start_time) + hour * 3_600_000
    const { mile, state, stop } = truckMileAt(selectedRoute.checkpoints, at, selectedRoute.stops)
    const point = pointAtMile(selectedRoute.geometry.coordinates, selectedRoute.distance_mi, mile)
    const where = `mile ${formatMiles(mile).replace(' mi', '')} of ${formatMiles(selectedRoute.distance_mi)}`
    const note =
      state === 'waiting'
        ? `${selectedRoute.label}: not departed yet.`
        : state === 'arrived'
          ? `${selectedRoute.label}: arrived.`
          : state === 'stopped' && stop
            ? `${selectedRoute.label}: parked at ${where} (${stopName(stop)}), back on the road ${formatClock(stop.end, plan.timezone)}.`
            : `${selectedRoute.label}: truck at ${where}.`
    return { point, note }
  }, [plan, selectedRoute, hour])

  return (
    <div className={`layout${plan ? ' has-plan' : ''}`}>
      <aside className="panel">
        <header className="brand">
          <h1>Weather-Aware Truck Routing</h1>
          <p className="muted">
            Three routes, forecast weather at each checkpoint's arrival time, and the safest pick.
          </p>
        </header>
        {apiDown && (
          <p className="alert" role="alert">
            The routing server is not reachable right now. You can still fill in the trip and try again.
          </p>
        )}
        <TripForm
          key={seed.n}
          busy={state.kind === 'loading'}
          serverErrors={serverErrors}
          onSubmit={submit}
          onDraftChange={onDraftChange}
          initial={seed.trip}
        />
        {state.kind === 'error' && (
          <PlanError
            message={state.message}
            onRetry={state.retryable ? () => void submit(state.request, state.key) : null}
          />
        )}
        {state.kind === 'loading' && <PlanLoading startedAt={state.startedAt} onCancel={cancel} />}
        {state.kind === 'loading' && draftKey !== state.key && (
          <p className="stale-note" role="status">
            You changed the trip while it was being planned. These results will be for the details you sent;
            press Plan routes again for the new ones.
          </p>
        )}
        {state.kind === 'done' && selectedId && (
          <RoutePanel
            plan={state.plan}
            trip={state.request}
            stale={draftKey !== state.key}
            destZone={
              state.request.destination.timezone ?? (destZone?.plan === state.plan ? destZone.zone : null)
            }
            selectedId={selectedId}
            onSelect={setSelectedId}
            onFocusCheckpoint={(route, cp) => {
              setSelectedId(route.id)
              setFocus({ routeId: route.id, index: cp.index, kind: 'checkpoint', nonce: Date.now() })
            }}
            onFocusStop={(route, index) => {
              setSelectedId(route.id)
              setFocus({ routeId: route.id, index, kind: 'stop', nonce: Date.now() })
            }}
            hover={hover}
            onHover={setHover}
          />
        )}
        <footer className="footer muted small">
          <p>
            Map © OpenStreetMap contributors · Tiles: OpenFreeMap · Routing: Valhalla (FOSSGIS), OSRM ·
            Weather: Open-Meteo.com · Places: Photon
          </p>
          {CONTACT_EMAIL && (
            <p>
              Contact: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
            </p>
          )}
        </footer>
      </aside>
      <main className="map-area">
        <div className="map-box">
          <MapErrorBoundary>
            <Suspense fallback={<div className="map-placeholder">Loading map…</div>}>
              <MapView
                plan={plan}
                selectedId={selectedId}
                onSelectRoute={setSelectedId}
                focus={focus}
                hour={hour}
                heatVisible={heatVisible}
                truck={truck?.point ?? null}
                hover={hover}
                onHover={setHover}
              />
            </Suspense>
          </MapErrorBoundary>
          {state.kind === 'loading' && <div className="map-busy" aria-hidden="true" />}
        </div>
        {state.kind === 'idle' && !seed.trip && <Welcome onTry={tryExample} />}
        {plan && (
          <HeatmapControls
            heatmap={plan.heatmap}
            hour={hour}
            onHour={setHour}
            visible={heatVisible}
            onVisible={setHeatVisible}
            truckNote={truck?.note ?? null}
            zone={plan.timezone}
          />
        )}
      </main>
    </div>
  )
}
