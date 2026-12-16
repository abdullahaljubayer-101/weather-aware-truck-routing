import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, getHealth, planTrip } from './api/client'
import type { PlanRequest, PlanResponse } from './api/types'
import { HeatmapControls } from './components/HeatmapControls'
import { MapErrorBoundary } from './components/MapErrorBoundary'
import type { CheckpointFocus } from './components/MapView'
import { PlanError, PlanLoading } from './components/PlanStatus'
import { RoutePanel } from './components/RoutePanel'
import { TripForm, type FieldErrors } from './components/TripForm'
import { formatClock, formatMiles } from './lib/format'
import { pointAtMile, truckMileAt } from './lib/geometry'
import { describeFailure } from './lib/errors'
import { prefersReducedMotion } from './lib/motion'
import { stopName } from './lib/stops'

const CONTACT_EMAIL = __CONTACT_EMAIL__

// MapLibre is the largest dependency; load it after the form is on screen.
const MapView = lazy(() => import('./components/MapView'))

type PlanState =
  | { kind: 'idle' }
  | { kind: 'loading'; startedAt: number }
  | { kind: 'done'; plan: PlanResponse }
  | { kind: 'error'; message: string; retryable: boolean; request: PlanRequest }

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
  const inFlight = useRef<AbortController | null>(null)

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
    if (window.matchMedia?.('(min-width: 861px)').matches)
      results?.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' })
  }, [planForFocus])

  function cancel() {
    inFlight.current?.abort()
    inFlight.current = null
    setState({ kind: 'idle' })
  }

  async function submit(request: PlanRequest) {
    inFlight.current?.abort()
    const controller = new AbortController()
    inFlight.current = controller
    setServerErrors({})
    setState({ kind: 'loading', startedAt: Date.now() })
    try {
      const plan = await planTrip(request, controller.signal)
      setApiDown(false)
      setSelectedId(plan.recommendation.route_id)
      setFocus(null)
      setHour(0)
      setState({ kind: 'done', plan })
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof ApiError && e.code === 'validation_error') setServerErrors(fieldErrorsFrom(e))
      setState({ kind: 'error', ...describeFailure(e), request })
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
    <div className="layout">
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
        <TripForm busy={state.kind === 'loading'} serverErrors={serverErrors} onSubmit={submit} />
        {state.kind === 'error' && (
          <PlanError
            message={state.message}
            onRetry={state.retryable ? () => void submit(state.request) : null}
          />
        )}
        {state.kind === 'loading' && <PlanLoading startedAt={state.startedAt} onCancel={cancel} />}
        {plan && selectedId && (
          <RoutePanel
            plan={plan}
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
              />
            </Suspense>
          </MapErrorBoundary>
          {state.kind === 'loading' && <div className="map-busy" aria-hidden="true" />}
        </div>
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
