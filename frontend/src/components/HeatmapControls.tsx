import { useEffect, useRef, useState } from 'react'
import type { Heatmap } from '../api/types'
import { levelCounts } from '../lib/heatmap'
import { LEVELS } from '../lib/risk'

const clock = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})
const PLAY_STEP_MS = 600

interface Props {
  heatmap: Heatmap
  hour: number
  onHour: (hour: number) => void
  visible: boolean
  onVisible: (visible: boolean) => void
  truckNote: string | null
}

export function HeatmapControls({ heatmap, hour, onHour, visible, onVisible, truckNote }: Props) {
  const [playing, setPlaying] = useState(false)
  const last = heatmap.hours - 1
  const at = new Date(Date.parse(heatmap.start_time) + hour * 3_600_000)
  const label = `${clock.format(at)} (+${hour} h)`
  const counts = levelCounts(heatmap, hour)

  // One steady timer per play session; it reads the latest hour and callback through a ref.
  const latest = useRef({ hour, onHour })
  useEffect(() => {
    latest.current = { hour, onHour }
  })
  useEffect(() => {
    if (!playing) return
    let h = latest.current.hour
    const timer = window.setInterval(() => {
      h = h >= last ? 0 : h + 1
      latest.current.onHour(h)
    }, PLAY_STEP_MS)
    return () => window.clearInterval(timer)
  }, [playing, last])

  return (
    <section className="heat-controls" aria-label="Weather forecast over time">
      <div className="heat-top">
        <label className="heat-toggle">
          <input type="checkbox" checked={visible} onChange={(e) => onVisible(e.target.checked)} /> Weather
          risk
        </label>
        <output className="heat-time" htmlFor="forecast-hour" aria-live="off">
          {label}
        </output>
      </div>
      <div className="heat-slider">
        <button
          type="button"
          className="play"
          aria-label={playing ? 'Pause forecast animation' : 'Play forecast animation'}
          aria-pressed={playing}
          onClick={() => setPlaying((p) => !p)}
        >
          {playing ? '❚❚' : '▶'}
        </button>
        <input
          id="forecast-hour"
          type="range"
          min={0}
          max={last}
          step={1}
          value={hour}
          aria-label="Forecast hour after departure"
          aria-valuetext={label}
          onChange={(e) => {
            setPlaying(false)
            onHour(Number(e.target.value))
          }}
        />
      </div>
      <div className="heat-scale" aria-hidden="true">
        <span>Departure</span>
        <span>+24 h</span>
        <span>+48 h</span>
      </div>
      {truckNote && <p className="heat-truck">{truckNote}</p>}
      <ul className="legend" aria-label="Risk legend">
        {LEVELS.map((l, i) => (
          <li key={l.key} title={`${counts[i]} grid cells at this hour`}>
            <span className="swatch" style={{ background: l.color }} />
            {l.label}
          </li>
        ))}
      </ul>
    </section>
  )
}
