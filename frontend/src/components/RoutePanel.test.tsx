import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Stop } from '../api/types'
import { makeCheckpoint, makePlan, makeRequest, makeRoute } from '../test/plan'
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
    recommendation: {
      route_id: 'r1',
      ranking: ['r1'],
      reason: 'Only route.',
      safe_route_exists: true,
      decided_by: 'only_route',
    },
  })
}

describe('RoutePanel rest stops', () => {
  it('sums the stops on the route card and keeps drive time apart', () => {
    render(
      <RoutePanel
        trip={makeRequest()}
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
        trip={makeRequest()}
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
        trip={makeRequest()}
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

describe('RoutePanel trip context', () => {
  const props = { selectedId: 'r2', onSelect: vi.fn(), onFocusCheckpoint: vi.fn(), onFocusStop: vi.fn() }

  it('says which trip the results are for', () => {
    render(<RoutePanel {...props} plan={makePlan()} trip={makeRequest()} />)
    expect(screen.getByText(/Chicago → Minneapolis · leaves Wed, 9:00 AM CST · 45,000 lb/)).toHaveTextContent(
      'weather every 10 mi · rest breaks on. Times are in Central Time, local time at the start.',
    )
  })

  it('flags results that no longer match the form', () => {
    render(<RoutePanel {...props} plan={makePlan()} trip={makeRequest()} stale />)
    expect(
      screen.getByText('The trip details have changed since this plan. Press Plan routes to update it.'),
    ).toHaveAttribute('role', 'status')
  })

  it('adds the arrival in local time at a destination in another zone', () => {
    const trip = makeRequest({ destination: { label: 'Denver, Colorado', lat: 39.74, lon: -104.99 } })
    render(<RoutePanel {...props} plan={makePlan()} trip={trip} destZone="America/Denver" />)
    // Arrival 16:00Z: 10:00 AM in Chicago, 9:00 AM in Denver.
    expect(screen.getAllByText('(Wed, 9:00 AM MST in Denver)')).toHaveLength(2)
  })

  it('adds nothing when the destination keeps the same clock', () => {
    render(<RoutePanel {...props} plan={makePlan()} trip={makeRequest()} destZone="America/Chicago" />)
    expect(screen.queryByText(/ in Minneapolis\)/)).not.toBeInTheDocument()
  })
})

describe('RoutePanel hover', () => {
  const base = { selectedId: 'r1', onSelect: vi.fn(), onFocusCheckpoint: vi.fn(), onFocusStop: vi.fn() }

  it('reports the row under the pointer or keyboard focus, so the map can ring its dot', () => {
    const onHover = vi.fn()
    render(<RoutePanel {...base} plan={longPlan()} trip={makeRequest()} onHover={onHover} />)
    const mile0 = screen.getByRole('button', { name: '0' })
    fireEvent.mouseEnter(mile0.closest('tr')!)
    expect(onHover).toHaveBeenLastCalledWith({ routeId: 'r1', kind: 'checkpoint', index: 0, from: 'table' })
    fireEvent.mouseLeave(mile0.closest('tr')!)
    expect(onHover).toHaveBeenLastCalledWith(null)
    fireEvent.focus(screen.getByRole('button', { name: '480' }))
    expect(onHover).toHaveBeenLastCalledWith({ routeId: 'r1', kind: 'stop', index: 0, from: 'table' })
  })

  it('highlights the row of a dot hovered on the map and scrolls it into view', () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    render(
      <RoutePanel
        {...base}
        plan={longPlan()}
        trip={makeRequest()}
        hover={{ routeId: 'r1', kind: 'checkpoint', index: 0, from: 'map' }}
      />,
    )
    const row = screen.getByRole('button', { name: '0' }).closest('tr')!
    expect(row).toHaveClass('hovered')
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('ignores a hover on another route', () => {
    render(
      <RoutePanel
        {...base}
        plan={longPlan()}
        trip={makeRequest()}
        hover={{ routeId: 'r9', kind: 'checkpoint', index: 0, from: 'map' }}
      />,
    )
    expect(document.querySelector('tr.hovered')).toBeNull()
  })
})
