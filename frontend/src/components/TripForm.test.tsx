import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TripForm } from './TripForm'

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
