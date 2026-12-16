import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { encodeTrip } from './lib/share'
import { makePlan, makeRequest } from './test/plan'

// MapLibre needs WebGL, which jsdom lacks; the map is checked in a real browser instead.
vi.mock('./components/MapView', () => ({ default: () => <div data-testid="map" /> }))

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/') // a plan writes the trip into the address
})

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }))

function stubApi(plan: (init?: RequestInit) => Promise<Response>) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) =>
    url.endsWith('/api/health') ? json({ status: 'ok', version: '0.1.0' }) : plan(init),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function planExample() {
  fireEvent.click(
    within(screen.getByRole('form', { name: 'Trip details' })).getByRole('button', {
      name: 'Chicago → Minneapolis',
    }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Plan routes' }))
}

describe('App', () => {
  it('plans a trip and shows the recommendation, ranked routes and checkpoints', async () => {
    const fetchMock = stubApi(() => json(makePlan()))
    render(<App />)
    expect(screen.getByRole('link', { name: 'ops@example.com' })).toHaveAttribute(
      'href',
      'mailto:ops@example.com',
    )
    await planExample()

    const rec = await screen.findByText('Fewest Severe miles: 0 mi vs 8 mi on Route A.')
    expect(rec.closest('.recommendation')).toHaveTextContent('Recommended')
    expect(rec.closest('.recommendation')).toHaveTextContent('Route B via US 20')

    const cards = screen
      .getAllByRole('button', { pressed: undefined })
      .filter((b) => b.classList.contains('route-card'))
    expect(cards.map((c) => c.querySelector('.route-name')?.textContent)).toEqual([
      '#1 Route B via US 20',
      '#2 Route A via I 90 West',
    ])
    expect(cards[0]).toHaveAttribute('aria-pressed', 'true')
    expect(within(cards[1]!).getByRole('img', { name: /Severe 8 mi/ })).toBeInTheDocument()

    fireEvent.click(cards[1]!)
    expect(cards[1]).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Route A checkpoints (3)')).toBeInTheDocument()
    expect(screen.getByText(/Planned in 2.1 s \(routing 1.2 s, weather 0.8 s\)/)).toBeInTheDocument()

    // The forecast slider moves the selected route's truck along its checkpoint ETAs.
    const slider = screen.getByRole('slider', { name: 'Forecast hour after departure' })
    expect(screen.getByText('Route A: truck at mile 0 of 20 mi.')).toBeInTheDocument()
    fireEvent.change(slider, { target: { value: '1' } })
    expect(screen.getByText('Route A: truck at mile 10 of 20 mi.')).toBeInTheDocument()
    fireEvent.change(slider, { target: { value: '5' } })
    expect(screen.getByText('Route A: arrived.')).toBeInTheDocument()

    const body = JSON.parse(String(fetchMock.mock.calls.find((c) => c[0].endsWith('/api/plan'))![1]!.body))
    expect(body).toMatchObject({
      origin: { label: 'Chicago, Illinois' },
      checkpoint_spacing_mi: 25,
      load_weight_lb: 45000,
    })
  })

  it('makes it obvious when no route is safe', async () => {
    stubApi(() =>
      json(
        makePlan({
          recommendation: {
            route_id: 'r1',
            ranking: ['r1', 'r2'],
            reason: 'No route is safe at this departure time: every route crosses No Travel conditions.',
            safe_route_exists: false,
            decided_by: 'no_travel',
          },
          warnings: [
            'The router returned 2 distinct route(s); 1 more was generated through a nearby via point.',
          ],
        }),
      ),
    )
    render(<App />)
    await planExample()
    const box = (await screen.findByText(/No route is safe/)).closest('.recommendation')
    expect(box).toHaveClass('unsafe')
    expect(box).toHaveTextContent('No safe route')
    expect(screen.getByRole('list', { name: 'Warnings' })).toHaveTextContent(
      'generated through a nearby via point',
    )
  })

  it('shows server validation errors next to the field', async () => {
    stubApi(() =>
      json(
        {
          error: {
            code: 'validation_error',
            message: 'Check the highlighted fields.',
            fields: { 'origin.non_field_errors': ['Only places in the United States are supported.'] },
          },
        },
        400,
      ),
    )
    render(<App />)
    await planExample()
    expect(await screen.findByText('Only places in the United States are supported.')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Check the highlighted fields.')
  })

  it('explains upstream failures and network loss in plain words', async () => {
    stubApi(() =>
      json({ error: { code: 'upstream_timeout', message: 'The weather service took too long.' } }, 504),
    )
    render(<App />)
    await planExample()
    expect(await screen.findByRole('alert')).toHaveTextContent('The weather service took too long.')
  })

  it('turns a gateway timeout into plain words and retries the same trip', async () => {
    let calls = 0
    const fetchMock = stubApi(() => {
      calls += 1
      return calls === 1
        ? Promise.resolve(new Response('<html>timeout</html>', { status: 504 }))
        : json(makePlan())
    })
    render(<App />)
    await planExample()
    expect(await screen.findByRole('alert')).toHaveTextContent('The server took too long to answer.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Fewest Severe miles: 0 mi vs 8 mi on Route A.')).toBeInTheDocument()
    const plans = fetchMock.mock.calls.filter(([url]) => url.endsWith('/api/plan'))
    expect(plans).toHaveLength(2)
    expect(plans[1]![1]?.body).toBe(plans[0]![1]?.body) // the same trip was sent again
    expect(document.activeElement).toBe(document.getElementById('results'))
  })

  it('does not offer a retry when the trip itself has no route', async () => {
    stubApi(() =>
      json({ error: { code: 'no_route', message: 'No truck route connects these places.' } }, 422),
    )
    render(<App />)
    await planExample()
    expect(await screen.findByRole('alert')).toHaveTextContent('No truck route connects these places.')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('lets the user cancel a slow plan', async () => {
    let signal: AbortSignal | undefined
    stubApi((init) => {
      signal = init?.signal ?? undefined
      return new Promise<Response>(() => {})
    })
    render(<App />)
    await planExample()
    expect(screen.getByText(/Finding routes/)).toBeInTheDocument()
    expect(screen.getByTestId('plan-skeleton')).toHaveAttribute('aria-hidden', 'true') // shapes, not content
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('plan-skeleton')).toBeNull()
    expect(signal?.aborted).toBe(true)
    expect(screen.queryByText(/Finding routes/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Plan routes' })).toBeEnabled()
  })

  it('sends one plan request for a double-click', async () => {
    const fetchMock = stubApi(() => new Promise<Response>(() => {}))
    render(<App />)
    fireEvent.click(
      within(screen.getByRole('form', { name: 'Trip details' })).getByRole('button', {
        name: 'Chicago → Minneapolis',
      }),
    )
    const plan = screen.getByRole('button', { name: 'Plan routes' })
    fireEvent.click(plan)
    fireEvent.click(plan)
    await screen.findByText(/Finding routes/)
    expect(fetchMock.mock.calls.filter((c) => c[0].endsWith('/api/plan'))).toHaveLength(1)
  })

  it('says when the form changes while a plan loads and after it arrives', async () => {
    let finish: (r: Response) => void = () => {}
    stubApi(() => new Promise<Response>((r) => (finish = r)))
    render(<App />)
    await planExample()
    await screen.findByText(/Finding routes/)
    fireEvent.change(screen.getByLabelText('Load weight (lb)'), { target: { value: '30000' } })
    expect(screen.getByText(/You changed the trip while it was being planned/)).toBeInTheDocument()
    await act(async () => finish(new Response(JSON.stringify(makePlan()))))
    expect(await screen.findByText(/The trip details have changed since this plan/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Load weight (lb)'), { target: { value: '45000' } })
    expect(screen.queryByText(/The trip details have changed/)).toBeNull() // back to what was planned
  })

  it('puts the planned trip in the address, and a link with a trip plans it on open', async () => {
    const fetchMock = stubApi(() => json(makePlan()))
    const { unmount } = render(<App />)
    await planExample()
    await screen.findByText('Fewest Severe miles: 0 mi vs 8 mi on Route A.')
    const link = window.location.search
    expect(link).toContain('from=Chicago%2C+Illinois')
    unmount()

    fetchMock.mockClear()
    render(<App />) // as if the link was opened in a new tab
    expect(await screen.findByText('Fewest Severe miles: 0 mi vs 8 mi on Route A.')).toBeInTheDocument()
    const plans = fetchMock.mock.calls.filter((c) => c[0].endsWith('/api/plan'))
    expect(plans).toHaveLength(1)
    expect(JSON.parse(String(plans[0]![1]!.body))).toMatchObject({
      origin: { label: 'Chicago, Illinois' },
      destination: { label: 'Minneapolis, Minnesota' },
    })
    expect(screen.getByLabelText('From')).toHaveValue('Chicago, Illinois')
  })

  it('fills the form but asks for a new time when a shared trip has already left', () => {
    const fetchMock = stubApi(() => json(makePlan()))
    const old = makeRequest({ departure_time: new Date(Date.now() - 3 * 3_600_000).toISOString() })
    window.history.replaceState(null, '', `/?${encodeTrip(old)}`)
    render(<App />)
    expect(screen.getByText(/This shared trip left .*, which has passed/)).toBeInTheDocument()
    expect(screen.getByLabelText('To')).toHaveValue('Minneapolis, Minnesota')
    expect(fetchMock.mock.calls.filter((c) => c[0].endsWith('/api/plan'))).toHaveLength(0)
  })

  it('copies the link to the trip', async () => {
    stubApi(() => json(makePlan()))
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    render(<App />)
    await planExample()
    fireEvent.click(await screen.findByRole('button', { name: 'Copy link to this trip' }))
    expect(await screen.findByText('Link copied.')).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('?from=Chicago'))
  })

  it('opens on a welcome card whose examples plan in one click', async () => {
    const fetchMock = stubApi(() => json(makePlan()))
    render(<App />)
    const welcome = screen.getByRole('region', { name: 'Pick the safest way through the weather' })
    expect(document.querySelector('.layout')).not.toHaveClass('has-plan') // phones: form first
    fireEvent.click(within(welcome).getByRole('button', { name: 'Dallas → Denver' }))
    await screen.findByText('Fewest Severe miles: 0 mi vs 8 mi on Route A.')
    const plans = fetchMock.mock.calls.filter((c) => c[0].endsWith('/api/plan'))
    expect(plans).toHaveLength(1)
    const body = JSON.parse(String(plans[0]![1]!.body))
    expect(body).toMatchObject({ origin: { label: 'Dallas, Texas' }, timezone: 'America/Chicago' })
    expect(Date.parse(body.departure_time) % 3_600_000).toBe(0) // the next whole hour
    expect(screen.queryByRole('region', { name: 'Pick the safest way through the weather' })).toBeNull()
    expect(screen.getByLabelText('From')).toHaveValue('Dallas, Texas')
    expect(document.querySelector('.layout')).toHaveClass('has-plan') // phones: map first
  })

  it('warns when the API cannot be reached on load', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    render(<App />)
    expect(await screen.findByRole('alert')).toHaveTextContent('not reachable')
  })
})
