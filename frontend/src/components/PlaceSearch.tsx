import { useEffect, useId, useState } from 'react'
import { ApiError, searchPlaces } from '../api/client'
import type { Place } from '../api/types'

const DEBOUNCE_MS = 300
const MIN_CHARS = 3
/** After this long without an answer, say the search is slow (it keeps going). */
export const SLOW_SEARCH_MS = 3000

interface Props {
  label: string
  value: Place | null
  onChange: (place: Place | null) => void
  error?: string
  placeholder?: string
}

/** Accessible combobox (WAI-ARIA 1.2 list autocomplete) backed by /api/geocode. */
export function PlaceSearch({ label, value, onChange, error, placeholder }: Props) {
  const id = useId()
  const listId = `${id}-list`
  const [text, setText] = useState(value?.label ?? '')
  const [syncedValue, setSyncedValue] = useState(value)
  const [found, setFound] = useState<{ query: string; places: Place[]; failed: boolean } | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [slowQuery, setSlowQuery] = useState<string | null>(null)

  // The parent set a place (e.g. an example trip): show its label. Adjusting state during
  // render is React's recommended way to follow a prop.
  if (value !== syncedValue) {
    setSyncedValue(value)
    setText(value?.label ?? '')
  }

  const query = text.trim()
  const searching = query.length >= MIN_CHARS && query !== value?.label
  const current = searching && found?.query === query ? found : null
  const results = current?.places ?? []
  const status = !searching
    ? 'idle'
    : !current
      ? 'loading'
      : current.failed
        ? 'error'
        : results.length
          ? 'idle'
          : 'empty'

  useEffect(() => {
    if (status !== 'loading') return
    const timer = window.setTimeout(() => setSlowQuery(query), SLOW_SEARCH_MS)
    return () => window.clearTimeout(timer)
  }, [status, query])

  useEffect(() => {
    if (!searching) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      searchPlaces(query, controller.signal)
        .then((places) => {
          setFound({ query, places, failed: false })
          setActive(0)
        })
        .catch((e: unknown) => {
          if (controller.signal.aborted) return
          setFound({ query, places: [], failed: !(e instanceof ApiError && e.status === 400) })
        })
    }, DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, searching])

  function choose(place: Place) {
    setSyncedValue(place)
    setText(place.label)
    setOpen(false)
    onChange(place)
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' && results.length) {
      e.preventDefault()
      setOpen(true)
      setActive((i) => (i + 1) % results.length)
    } else if (e.key === 'ArrowUp' && results.length) {
      e.preventDefault()
      setActive((i) => (i <= 0 ? results.length - 1 : i - 1))
    } else if (e.key === 'Enter' && open && active >= 0 && results[active]) {
      e.preventDefault()
      choose(results[active])
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  const tooShort = query.length > 0 && query.length < MIN_CHARS && query !== value?.label
  const showList = open && results.length > 0
  const hint = !open
    ? null
    : tooShort
      ? `Type at least ${MIN_CHARS} letters.`
      : status === 'loading' && results.length === 0
        ? slowQuery === query
          ? 'Still searching… the place search is slow right now.'
          : 'Searching…'
        : status === 'empty'
          ? `No US place matches “${query}”. Check the spelling, or try a nearby city.`
          : status === 'error'
            ? 'Place search is not answering right now. Try again in a minute.'
            : null
  const errorId = `${id}-error`
  const hintId = `${id}-hint`

  return (
    <div className="field place-search">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={listId}
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={[hint ? hintId : '', error ? errorId : ''].filter(Boolean).join(' ') || undefined}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setOpen(true)
          if (value) {
            setSyncedValue(null)
            onChange(null)
          }
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {showList && (
        <ul id={listId} role="listbox" className="place-list" aria-label={`${label} suggestions`}>
          {results.map((place, i) => (
            <li
              key={`${place.lat},${place.lon}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : undefined}
              // mousedown, not click: it fires before the input's blur closes the list
              onMouseDown={(e) => {
                e.preventDefault()
                choose(place)
              }}
              onMouseEnter={() => setActive(i)}
            >
              {place.label}
            </li>
          ))}
        </ul>
      )}
      <p id={hintId} className="place-status" role="status">
        {hint}
      </p>
      {error && (
        <p id={errorId} className="field-error">
          {error}
        </p>
      )}
    </div>
  )
}
