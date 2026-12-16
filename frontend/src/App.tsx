import { useEffect, useState } from 'react'
import { getHealth } from './api/client'

type Status = { kind: 'loading' } | { kind: 'ok'; version: string } | { kind: 'error'; message: string }

export default function App() {
  const [status, setStatus] = useState<Status>({ kind: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    getHealth(controller.signal)
      .then((health) => setStatus({ kind: 'ok', version: health.version }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setStatus({ kind: 'error', message: error instanceof Error ? error.message : 'Unknown error' })
      })
    return () => controller.abort()
  }, [])

  return (
    <main className="app">
      <h1>Weather-Aware Truck Routing</h1>
      <p role="status">
        {status.kind === 'loading' && 'Checking the API…'}
        {status.kind === 'ok' && `API is up (v${status.version}).`}
        {status.kind === 'error' && `API is not reachable: ${status.message}`}
      </p>
    </main>
  )
}
