import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TripForm } from './TripForm'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }))

describe('TripForm', () => {
  it('explains every missing field instead of submitting', () => {
    const onSubmit = vi.fn()
    render(<TripForm busy={false} serverErrors={{}} onSubmit={onSubmit} />)
    fireEvent.change(screen.getByLabelText('Load weight (lb)'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Plan routes' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Pick a starting place from the list.')).toBeInTheDocument()
    expect(screen.getByText('Pick a destination from the list.')).toBeInTheDocument()
    expect(screen.getByText('Enter the load weight in pounds.')).toBeInTheDocument()
    expect(screen.getByLabelText('Load weight (lb)')).toHaveAttribute('aria-invalid', 'true')
  })

  it('rejects loads out of range and departures beyond the forecast', () => {
    render(<TripForm busy={false} serverErrors={{}} onSubmit={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Load weight (lb)'), { target: { value: '130000' } })
    fireEvent.change(screen.getByLabelText(/Departure/), { target: { value: '2099-01-01T08:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Plan routes' }))
    expect(screen.getByText('Use 0 to 120,000 lb.')).toBeInTheDocument()
    expect(screen.getByText(/within 7 days/)).toBeInTheDocument()
  })

  it('submits an example trip with a UTC departure, the load and the spacing', () => {
    const onSubmit = vi.fn()
    render(<TripForm busy={false} serverErrors={{}} onSubmit={onSubmit} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dallas → Denver' }))
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Check weather every' })).getByLabelText('10 mi'),
    )
    fireEvent.change(screen.getByLabelText('Load weight (lb)'), { target: { value: '41000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Plan routes' }))
    const request = onSubmit.mock.calls[0]![0]
    expect(request.origin.label).toBe('Dallas, Texas')
    expect(request.destination.label).toBe('Denver, Colorado')
    expect(request.load_weight_lb).toBe(41000)
    expect(request.checkpoint_spacing_mi).toBe(10)
    expect(request.departure_time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/)
    expect(new Date(request.departure_time).getTime()).toBeGreaterThan(Date.now())
    expect(request.rest_breaks).toBe(true) // US hours of service on by default
  })

  it('lets the user switch rest breaks off (team drivers)', () => {
    const onSubmit = vi.fn()
    render(<TripForm busy={false} serverErrors={{}} onSubmit={onSubmit} />)
    fireEvent.click(screen.getByRole('button', { name: 'Chicago → Minneapolis' }))
    const toggle = screen.getByRole('checkbox', { name: 'Driver rest breaks' })
    expect(toggle).toBeChecked()
    expect(toggle).toHaveAccessibleDescription(/30 min break after 8 h of driving, 10 h off after 11 h/)
    fireEvent.click(toggle)
    fireEvent.click(screen.getByRole('button', { name: 'Plan routes' }))
    expect(onSubmit.mock.calls[0]![0].rest_breaks).toBe(false)
  })

  it('shows server-side field errors', () => {
    render(
      <TripForm busy={false} serverErrors={{ departure_time: 'Include a time zone.' }} onSubmit={vi.fn()} />,
    )
    expect(screen.getByText('Include a time zone.')).toBeInTheDocument()
  })

  it('disables the button while planning', () => {
    render(<TripForm busy serverErrors={{}} onSubmit={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Planning…' })).toBeDisabled()
  })
})

describe('TripForm time zone', () => {
  it("reads the departure in the origin's local time and says so", () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-16T10:00:00Z'))
    const onSubmit = vi.fn()
    render(<TripForm busy={false} serverErrors={{}} onSubmit={onSubmit} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dallas → Denver' }))
    expect(screen.getByText('Central Time in Dallas')).toBeInTheDocument()
    // The suggested departure is the next whole hour on Dallas clocks (10:00 UTC = 4:00 AM CST).
    expect(screen.getByLabelText(/Departure/)).toHaveValue('2026-12-16T05:00')
    fireEvent.change(screen.getByLabelText(/Departure/), { target: { value: '2026-12-17T08:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Plan routes' }))
    return waitFor(() => {
      const request = onSubmit.mock.calls[0]![0]
      expect(request.departure_time).toBe('2026-12-17T14:00:00.000Z') // 8:00 AM CST
      expect(request.timezone).toBe('America/Chicago')
    })
  })

  it('looks up the zone of a searched place and waits for it before submitting', async () => {
    vi.useFakeTimers()
    let answer: (r: Response) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.includes('/api/geocode')
          ? json({ results: [{ label: 'Phoenix, Arizona', lat: 33.4484, lon: -112.074 }] })
          : new Promise<Response>((r) => (answer = r)),
      ),
    )
    const onSubmit = vi.fn()
    render(<TripForm busy={false} serverErrors={{}} onSubmit={onSubmit} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dallas → Denver' }))
    const from = screen.getByRole('combobox', { name: 'From' })
    fireEvent.focus(from)
    fireEvent.change(from, { target: { value: 'Phoenix' } })
    await act(() => vi.advanceTimersByTimeAsync(350))
    fireEvent.keyDown(from, { key: 'Enter' })
    expect(screen.getByText(/Finding the start's time zone/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Plan routes' }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(onSubmit).not.toHaveBeenCalled() // waiting for the zone
    await act(async () => answer(new Response(JSON.stringify({ timezone: 'America/Phoenix' }))))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      timezone: 'America/Phoenix',
      origin: { label: 'Phoenix, Arizona' },
    })
    expect(screen.getByText('Mountain Standard Time in Phoenix')).toBeInTheDocument() // Arizona: no DST
  })

  it("falls back to the viewer's zone, and says so, when the lookup fails", async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.includes('/api/geocode')
          ? json({ results: [{ label: 'Phoenix, Arizona', lat: 33.4484, lon: -112.074 }] })
          : json({ error: { code: 'upstream_unavailable', message: 'down' } }, 503),
      ),
    )
    render(<TripForm busy={false} serverErrors={{}} onSubmit={vi.fn()} />)
    const from = screen.getByRole('combobox', { name: 'From' })
    fireEvent.focus(from)
    fireEvent.change(from, { target: { value: 'Phoenix' } })
    await act(() => vi.advanceTimersByTimeAsync(350))
    fireEvent.keyDown(from, { key: 'Enter' })
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(
      screen.getByText(/Couldn't find the start's time zone, so yours \(.+\) is used\./),
    ).toBeInTheDocument()
  })

  it('refuses a trip that starts and ends in the same place', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json({ results: [{ label: 'Dallas, Texas', lat: 32.7767, lon: -96.797 }] })),
    )
    const onSubmit = vi.fn()
    render(<TripForm busy={false} serverErrors={{}} onSubmit={onSubmit} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dallas → Denver' }))
    const to = screen.getByRole('combobox', { name: 'To' })
    fireEvent.focus(to)
    fireEvent.change(to, { target: { value: 'Dallas' } })
    await act(() => vi.advanceTimersByTimeAsync(350))
    fireEvent.keyDown(to, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Plan routes' }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(screen.getByText('Choose a destination different from the starting place.')).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })
})

describe('departure label', () => {
  it('always means local time at the start, and asks for a start before naming a zone', () => {
    render(<TripForm busy={false} serverErrors={{}} onSubmit={vi.fn()} />)
    const input = screen.getByLabelText(/Departure/)
    expect(screen.getByText('(local time at the start)')).toBeInTheDocument()
    expect(input).toHaveAccessibleDescription('Choose a starting place to set the time zone.')
    fireEvent.click(screen.getByRole('button', { name: 'Chicago → Minneapolis' }))
    expect(screen.getByText('(local time at the start)')).toBeInTheDocument()
    expect(input).toHaveAccessibleDescription('Central Time in Chicago')
    expect(screen.queryByText(/your time/)).not.toBeInTheDocument()
  })

  it('keeps the typed clock time and reads it in the start zone chosen afterwards', () => {
    const onSubmit = vi.fn()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-16T10:00:00Z'))
    render(<TripForm busy={false} serverErrors={{}} onSubmit={onSubmit} />)
    fireEvent.change(screen.getByLabelText(/Departure/), { target: { value: '2026-12-17T08:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Dallas → Denver' }))
    expect(screen.getByLabelText(/Departure/)).toHaveValue('2026-12-17T08:00')
    fireEvent.click(screen.getByRole('button', { name: 'Plan routes' }))
    return waitFor(() => expect(onSubmit.mock.calls[0]![0].departure_time).toBe('2026-12-17T14:00:00.000Z'))
  })

  it('offers only the two everyday example trips', () => {
    render(<TripForm busy={false} serverErrors={{}} onSubmit={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /Albany/ })).not.toBeInTheDocument()
  })
})
