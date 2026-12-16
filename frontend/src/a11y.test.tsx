import { fireEvent, render, screen, within } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { makePlan } from './test/plan'

vi.mock('./components/MapView', () => ({ default: () => <div data-testid="map" /> }))

afterEach(() => vi.unstubAllGlobals())

const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)))

// jsdom cannot compute colours, so contrast is checked in a real browser (see docs/DECISIONS.md 12.4);
// this catches structural problems: names, labels, roles, ARIA use, duplicate ids.
async function violations() {
  const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
}

describe('accessibility', () => {
  it('has no axe violations on the empty form or with a full plan', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.endsWith('/api/health') ? json({ status: 'ok', version: '0.1.0' }) : json(makePlan()),
      ),
    )
    render(<App />)
    expect(await violations()).toEqual([])
    fireEvent.click(
      within(screen.getByRole('form', { name: 'Trip details' })).getByRole('button', {
        name: 'Chicago → Minneapolis',
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Plan routes' }))
    await screen.findByText(/Planned in/)
    expect(await violations()).toEqual([])
  })
})
