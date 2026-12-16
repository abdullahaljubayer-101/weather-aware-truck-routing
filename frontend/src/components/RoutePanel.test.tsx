import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Stop } from '../api/types'
import { makeCheckpoint, makePlan, makeRoute } from '../test/plan'
import { RoutePanel } from './RoutePanel'

const at = (h: number) => new Date(Date.UTC(2026, 11, 16, 15) + h * 3_600_000).toISOString()
const BREAK: Stop = {
  kind: 'break',
  mile: 480,
  lat: 41,
  lon: -89,
  start: at(8),
  end: at(8.5),
  duration_s: 1800,
}
const REST: Stop = {
  kind: 'rest',
  mile: 660,
  lat: 41,
  lon: -90,
  start: at(11.5),
  end: at(21.5),
  duration_s: 36_000,
}

function longPlan() {
  const route = makeRoute('r1', 'Route A', {
    distance_mi: 900,
    duration_s: 15 * 3600,
    travel_time_s: 25.5 * 3600,
    checkpoints: [
      makeCheckpoint(0, 0, 'low', { eta: at(0) }),
      makeCheckpoint(1, 450, 'low', { eta: at(7.5) }),
      makeCheckpoint(2, 500, 'high', { eta: at(8.83) }),
      makeCheckpoint(3, 900, 'low', { eta: at(25.5) }),
    ],
    stops: [BREAK, REST],
  })
  return makePlan({
    routes: [route],
    recommendation: { route_id: 'r1', ranking: ['r1'], reason: 'Only route.', safe_route_exists: true },
  })
}

describe('RoutePanel rest stops', () => {
  it('sums the stops on the route card and keeps drive time apart', () => {
    render(
      <RoutePanel
        plan={longPlan()}
        selectedId="r1"
        onSelect={vi.fn()}
        onFocusCheckpoint={vi.fn()}
        onFocusStop={vi.fn()}
      />,
    )
    const card = screen.getByRole('button', { name: /Route A/ })
    expect(within(card).getByText('15 h driving')).toBeInTheDocument()
    expect(within(card).getByText('Rest stops: 1 break, 1 rest · +10 h 30 min')).toBeInTheDocument()
  })

  it('lists stops between the checkpoints in driving order and focuses them on the map', () => {
    const onFocusStop = vi.fn()
    render(
      <RoutePanel
        plan={longPlan()}
        selectedId="r1"
        onSelect={vi.fn()}
        onFocusCheckpoint={vi.fn()}
        onFocusStop={onFocusStop}
      />,
    )
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1)
    const firstCells = rows.map((r) => within(r).getAllByRole('cell')[0]!.textContent)
    expect(firstCells).toEqual(['0', '450', '480', '500', '660', '900'])
    expect(rows[2]).toHaveTextContent('Break')
    expect(rows[2]).toHaveTextContent('30 min break, parked')
    expect(rows[4]).toHaveTextContent('10 h rest, parked')
    fireEvent.click(within(rows[4]!).getByRole('button', { name: '660' }))
    expect(onFocusStop).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), 1)
    expect(screen.getByText(/checkpoints \(4\)\s*and rest stops \(2\)/)).toBeInTheDocument()
  })

  it('shows no stop line when the trip needs none', () => {
    render(
      <RoutePanel
        plan={makePlan()}
        selectedId="r2"
        onSelect={vi.fn()}
        onFocusCheckpoint={vi.fn()}
        onFocusStop={vi.fn()}
      />,
    )
    expect(screen.queryByText(/Rest stops:/)).not.toBeInTheDocument()
    expect(screen.queryByText('Break')).not.toBeInTheDocument()
  })
})
