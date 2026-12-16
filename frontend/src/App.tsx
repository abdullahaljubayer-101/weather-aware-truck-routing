import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { ApiError, getHealth, planTrip } from './api/client'
import type { PlanRequest, PlanResponse } from './api/types'
import type { CheckpointFocus } from './components/MapView'
import { RoutePanel } from './components/RoutePanel'
import { TripForm, type FieldErrors } from './components/TripForm'

// MapLibre is the largest dependency; load it after the form is on screen.
const MapView = lazy(() => import('./components/MapView'))

type PlanState =
  | { kind: 'idle' }
  | { kind: 'loading'; startedAt: number }
  | { kind: 'done'; plan: PlanResponse }
  | { kind: 'error'; message: string }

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
  const [contact, setContact] = useState<string | null>(null)
  const [apiDown, setApiDown] = useState(false)
  const inFlight = useRef<AbortController | null>(null)

  // Wakes the API (serverless cold start) while the user fills the form.
  useEffect(() => {
    const controller = new AbortController()
    getHealth(controller.signal)
      .then((h) => setContact(h.contact_email))
      .catch(() => {
        if (!controller.signal.aborted) setApiDown(true)
      })
    return () => controller.abort()
  }, [])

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
      setState({ kind: 'done', plan })
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof ApiError && e.code === 'validation_error') setServerErrors(fieldErrorsFrom(e))
      setState({ kind: 'error', message: e instanceof Error ? e.message : 'Something went wrong.' })
    }
  }

  const plan = state.kind === 'done' ? state.plan : null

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
          <p className="alert" role="alert">
            {state.message}
          </p>
        )}
        {state.kind === 'loading' && (
          <p className="loading" role="status">
            <span className="spinner" aria-hidden="true" /> Finding routes and checking the forecast at each
            checkpoint…
          </p>
        )}
        {plan && selectedId && (
          <RoutePanel
            plan={plan}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onFocusCheckpoint={(route, cp) => {
              setSelectedId(route.id)
              setFocus({ routeId: route.id, index: cp.index, nonce: Date.now() })
            }}
          />
        )}
        <footer className="footer muted small">
          <p>
            Map © OpenStreetMap contributors · Tiles: OpenFreeMap · Routing: Valhalla (FOSSGIS), OSRM ·
            Weather: Open-Meteo.com · Places: Photon
          </p>
          {contact && (
            <p>
              Contact: <a href={`mailto:${contact}`}>{contact}</a>
            </p>
          )}
        </footer>
      </aside>
      <main className="map-area">
        <Suspense fallback={<div className="map-placeholder">Loading map…</div>}>
          <MapView plan={plan} selectedId={selectedId} onSelectRoute={setSelectedId} focus={focus} />
        </Suspense>
        {state.kind === 'loading' && <div className="map-busy" aria-hidden="true" />}
      </main>
    </div>
  )
}
