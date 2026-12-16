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
    <>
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
      <PlanSkeleton />
    </>
  )
}

/** Grey shapes where the recommendation and the three route cards will appear. */
function PlanSkeleton() {
  return (
    <div className="skeleton" aria-hidden="true" data-testid="plan-skeleton">
      <div className="sk-block sk-rec">
        <span className="sk-line w30" />
        <span className="sk-line w60 tall" />
        <span className="sk-line w90" />
      </div>
      {[0, 1, 2].map((i) => (
        <div key={i} className="sk-block">
          <span className="sk-line w50" />
          <span className="sk-line w80" />
          <span className="sk-line w100 bar" />
        </div>
      ))}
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
