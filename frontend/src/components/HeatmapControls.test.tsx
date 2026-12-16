import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makePlan } from '../test/plan'
import { HeatmapControls } from './HeatmapControls'

const heatmap = {
  ...makePlan().heatmap,
  points: [[-97, 33]] as [number, number][],
  levels: [Array(49).fill(0)],
}

function Harness({ onHour = () => {} }: { onHour?: (h: number) => void }) {
  const [hour, setHour] = useState(0)
  const [visible, setVisible] = useState(true)
  return (
    <HeatmapControls
      heatmap={heatmap}
      hour={hour}
      onHour={(h) => {
        setHour(h)
        onHour(h)
      }}
      visible={visible}
      onVisible={setVisible}
      truckNote="Route A: truck at mile 12 of 20 mi."
      zone="America/Chicago"
    />
  )
}

afterEach(() => vi.useRealTimers())

describe('HeatmapControls', () => {
  it('offers 49 hourly steps and announces the time for each', () => {
    render(<Harness />)
    const slider = screen.getByRole('slider', { name: 'Forecast hour after departure' })
    expect(slider).toHaveAttribute('min', '0')
    expect(slider).toHaveAttribute('max', '48')
    fireEvent.change(slider, { target: { value: '30' } })
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('(+30 h)'))
    expect(screen.getByText(/\(\+30 h\)/)).toBeInTheDocument()
  })

  it('plays through the hours and wraps from 48 to 0', () => {
    vi.useFakeTimers()
    const onHour = vi.fn()
    render(<Harness onHour={onHour} />)
    fireEvent.click(screen.getByRole('button', { name: 'Play forecast animation' }))
    act(() => vi.advanceTimersByTime(600 * 3))
    expect(onHour.mock.calls.map((c) => c[0])).toEqual([1, 2, 3])
    fireEvent.click(screen.getByRole('button', { name: 'Pause forecast animation' }))
    act(() => vi.advanceTimersByTime(600 * 3))
    expect(onHour).toHaveBeenCalledTimes(3)

    fireEvent.change(screen.getByRole('slider'), { target: { value: '48' } })
    fireEvent.click(screen.getByRole('button', { name: 'Play forecast animation' }))
    act(() => vi.advanceTimersByTime(600))
    expect(onHour).toHaveBeenLastCalledWith(0)
  })

  it('has a legend with every level and a show/hide switch', () => {
    render(<Harness />)
    const legend = screen.getByRole('list', { name: 'Risk legend' })
    expect(legend).toHaveTextContent('LowModerateHighSevereNo TravelUnknown')
    const toggle = screen.getByRole('checkbox', { name: 'Weather risk' })
    fireEvent.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(screen.getByText('Route A: truck at mile 12 of 20 mi.')).toBeInTheDocument()
  })
})
