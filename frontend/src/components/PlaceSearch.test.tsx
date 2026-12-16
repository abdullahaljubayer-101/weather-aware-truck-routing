import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Place } from '../api/types'
import { PlaceSearch } from './PlaceSearch'

const PLACES: Place[] = [
  { label: 'Springfield, Illinois', lat: 39.8, lon: -89.65 },
  { label: 'Springfield, Missouri', lat: 37.2, lon: -93.29 },
]

function respond(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }))
}

/** A controlled parent, like the trip form: it stores whatever the search reports. */
function Harness({
  initial = null,
  onChange,
}: {
  initial?: Place | null
  onChange: (p: Place | null) => void
}) {
  const [value, setValue] = useState<Place | null>(initial)
  return (
    <PlaceSearch
      label="From"
      value={value}
      onChange={(p) => {
        setValue(p)
        onChange(p)
      }}
    />
  )
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function typeAndWait(input: HTMLElement, text: string) {
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: text } })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(350)
  })
}

describe('PlaceSearch', () => {
  it('debounces, lists results and picks one with the keyboard', async () => {
    const fetchMock = vi.fn((_url: string) => respond({ results: PLACES }))
    vi.stubGlobal('fetch', fetchMock)
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    const input = screen.getByRole('combobox', { name: 'From' })

    fireEvent.change(input, { target: { value: 'Sp' } })
    fireEvent.change(input, { target: { value: 'Spri' } })
    await typeAndWait(input, 'Springfield')
    expect(fetchMock).toHaveBeenCalledTimes(1) // short and intermediate inputs were not sent
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/api/geocode?q=Springfield')

    expect(screen.getAllByRole('option')).toHaveLength(2)
    expect(input).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith(PLACES[1])
    expect(input).toHaveValue('Springfield, Missouri')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('says when nothing is found and when search fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => respond({ results: [] })),
    )
    const { unmount } = render(<PlaceSearch label="To" value={null} onChange={() => {}} />)
    await typeAndWait(screen.getByRole('combobox'), 'Nowhereville')
    expect(screen.getByText('No US place found.')).toBeInTheDocument()
    unmount()

    vi.stubGlobal(
      'fetch',
      vi.fn(() => respond({ error: { code: 'upstream_unavailable', message: 'down' } }, 503)),
    )
    render(<PlaceSearch label="To" value={null} onChange={() => {}} />)
    await typeAndWait(screen.getByRole('combobox'), 'Denver')
    expect(screen.getByText(/Place search is unavailable/)).toBeInTheDocument()
  })

  it('clears the chosen place when the user edits the text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => respond({ results: [] })),
    )
    const onChange = vi.fn()
    render(<Harness initial={PLACES[0]!} onChange={onChange} />)
    const input = screen.getByRole('combobox')
    expect(input).toHaveValue('Springfield, Illinois')
    fireEvent.change(input, { target: { value: 'Springfield, Ill' } })
    expect(onChange).toHaveBeenCalledWith(null)
    expect(input).toHaveValue('Springfield, Ill')
  })
})

it('follows a place set by the parent (example trips)', () => {
  const { rerender } = render(<PlaceSearch label="From" value={null} onChange={() => {}} />)
  rerender(<PlaceSearch label="From" value={PLACES[1]!} onChange={() => {}} />)
  expect(screen.getByRole('combobox')).toHaveValue('Springfield, Missouri')
  expect(screen.queryByRole('listbox')).toBeNull()
})
