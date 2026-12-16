import { EXAMPLES } from '../lib/examples'
import { LEVELS } from '../lib/risk'

interface Props {
  /** Fill the form with an example trip and plan it straight away. */
  onTry: (exampleIndex: number) => void
}

/** The first screen, on the empty map: what the app does and a one-click way to see it. */
export function Welcome({ onTry }: Props) {
  return (
    <section className="welcome" aria-labelledby="welcome-title">
      <h2 id="welcome-title">Pick the safest way through the weather</h2>
      <ol className="welcome-steps">
        <li>
          <strong>Enter the trip:</strong> start, destination, departure and load.
        </li>
        <li>
          <strong>Three truck routes</strong> are checked every 10–50 miles against the forecast for the hour
          the truck gets there, rest breaks included.
        </li>
        <li>
          <strong>The safest one is picked</strong>, with the reason; slide through the next 48 hours of
          weather on the map.
        </li>
      </ol>
      <ul className="welcome-levels" aria-label="Risk levels">
        {LEVELS.slice(0, 5).map((l) => (
          <li key={l.key}>
            <span className="swatch" style={{ background: l.color }} aria-hidden="true" />
            {l.label}
          </li>
        ))}
      </ul>
      <div className="welcome-try">
        <span>Try it now:</span>
        {EXAMPLES.map((ex, i) => (
          <button key={ex.name} type="button" className="button-secondary" onClick={() => onTry(i)}>
            {ex.name}
          </button>
        ))}
      </div>
      <p className="welcome-note">Live forecast from Open-Meteo, leaving at the next whole hour.</p>
    </section>
  )
}
