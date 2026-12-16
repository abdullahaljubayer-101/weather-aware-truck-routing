import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { makeRoute } from '../test/plan'
import { WhyWinner } from './WhyWinner'

const ZERO = { low: 0, moderate: 0, high: 0, severe: 0, no_travel: 0, unknown: 0 }

// Route A arrives first but carries slightly more weather risk, so B wins on average risk.
const routes = [
  makeRoute('r1', 'Route A', {
    rank: 2,
    travel_time_s: 13 * 3600,
    summary: {
      miles_by_level: { ...ZERO, low: 700, moderate: 100 },
      avg_risk: 0.19,
      worst_level: 'moderate',
    },
  }),
  makeRoute('r2', 'Route B', {
    rank: 1,
    travel_time_s: 14 * 3600,
    summary: { miles_by_level: { ...ZERO, low: 760, moderate: 90 }, avg_risk: 0.18, worst_level: 'moderate' },
  }),
  makeRoute('r3', 'Route C', {
    rank: 3,
    travel_time_s: 15 * 3600,
    summary: { miles_by_level: { ...ZERO, low: 600, high: 30 }, avg_risk: 0.4, worst_level: 'high' },
  }),
]

function rowFor(name: string) {
  return screen.getByRole('rowheader', { name }).closest('tr')!
}

describe('WhyWinner', () => {
  it('lists routes best first and marks the deciding rule', () => {
    render(<WhyWinner routes={routes} winnerId="r2" decidedBy="avg_risk" />)
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent)
    expect(headers).toEqual(['Rule', 'B (recommended)', 'A', 'C', 'Result'])
    expect(rowFor('Avg risk (0–4)')).toHaveClass('decider')
    expect(within(rowFor('Avg risk (0–4)')).getByText('B wins')).toBeInTheDocument()
    // Ties above the deciding rule, rules below were not needed.
    expect(rowFor('Severe miles')).toHaveClass('tied')
    expect(within(rowFor('High miles')).getByText('B = A')).toBeInTheDocument()
    expect(rowFor('Travel time')).toHaveClass('unused')
    expect(
      within(rowFor('Travel time'))
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['14h', '13h', '15h', ''])
  })

  it('shows a full tie as ties on every rule', () => {
    render(<WhyWinner routes={routes} winnerId="r2" decidedBy="tie" />)
    expect(rowFor('Travel time')).toHaveClass('tied')
    expect(document.querySelectorAll('tr.decider')).toHaveLength(0)
  })

  it('shows nothing for a single route', () => {
    const { container } = render(
      <WhyWinner routes={routes.slice(0, 1)} winnerId="r1" decidedBy="only_route" />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})
