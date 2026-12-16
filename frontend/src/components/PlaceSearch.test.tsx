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
    expect(screen.getByRole('status')).toHaveTextContent(
      'No US place matches “Nowhereville”. Check the spelling, or try a nearby city.',
    )
    unmount()

    vi.stubGlobal(
      'fetch',
      vi.fn(() => respond({ error: { code: 'upstream_unavailable', message: 'down' } }, 503)),
    )
    render(<PlaceSearch label="To" value={null} onChange={() => {}} />)
    await typeAndWait(screen.getByRole('combobox'), 'Denver')
    expect(screen.getByRole('status')).toHaveTextContent(
      'Place search is not answering right now. Try again in a minute.',
    )
  })

  it('asks for 3 letters before searching', async () => {
    const fetchMock = vi.fn(() => respond({ results: PLACES }))
    vi.stubGlobal('fetch', fetchMock)
    render(<PlaceSearch label="To" value={null} onChange={() => {}} />)
    await typeAndWait(screen.getByRole('combobox'), 'Sp')
    expect(screen.getByRole('status')).toHaveTextContent('Type at least 3 letters.')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('says so when the place search is slow, and still shows the answer when it comes', async () => {
    let answer: (r: Response) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((r) => (answer = r))),
    )
    render(<PlaceSearch label="To" value={null} onChange={() => {}} />)
    const input = screen.getByRole('combobox')
    await typeAndWait(input, 'Springfield')
    expect(screen.getByRole('status')).toHaveTextContent('Searching…')
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(screen.getByRole('status')).toHaveTextContent(
      'Still searching… the place search is slow right now.',
    )
    await act(async () => answer(new Response(JSON.stringify({ results: PLACES }))))
    expect(screen.getAllByRole('option')).toHaveLength(2)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('links the hint to the input for screen readers, and lists only real options', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => respond({ results: [] })),
    )
    render(<PlaceSearch label="To" value={null} onChange={() => {}} />)
    const input = screen.getByRole('combobox')
    await typeAndWait(input, 'Nowhereville')
    expect(input).toHaveAccessibleDescription(/No US place matches/)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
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
