import { useEffect, useState } from 'react'

/** "Planning…" with a running clock and a way out, since a cold plan can take 10–30 s. */
export function PlanLoading({ startedAt, onCancel }: { startedAt: number; onCancel: () => void }) {
  const [now, setNow] = useState(startedAt)
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      <p>
        Finding routes and checking the forecast at each checkpoint…
        {seconds >= 5 && (
          <span className="muted small">
            {' '}
            {seconds} s. The free routing and weather services can take up to half a minute.
          </span>
        )}
      </p>
      <button type="button" className="link-button" onClick={onCancel}>
        Cancel
      </button>
    </div>
  )
}

export function PlanError({ message, onRetry }: { message: string; onRetry: (() => void) | null }) {
  return (
    <div className="alert" role="alert">
      <p>{message}</p>
      {onRetry && (
        <button type="button" className="link-button" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  )
}
