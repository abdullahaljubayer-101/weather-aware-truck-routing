import { describe, expect, it } from 'vitest'
import { makeRequest } from '../test/plan'
import { decodeTrip, encodeTrip } from './share'

describe('shareable link', () => {
  it('round-trips a trip through the link', () => {
    const trip = makeRequest({ rest_breaks: false, checkpoint_spacing_mi: 50, load_weight_lb: 38500 })
    const link = encodeTrip(trip)
    expect(link).toContain('from=Chicago%2C+Illinois')
    expect(link).toContain('depart=2026-12-16T15%3A00Z')
    expect(decodeTrip(`?${link}`)).toEqual({
      ...trip,
      origin: { ...trip.origin, timezone: 'America/Chicago' },
    })
  })

  it('has nothing to open without a trip in the link', () => {
    expect(decodeTrip('')).toBeNull()
    expect(decodeTrip('?utm_source=mail')).toBeNull()
  })

  it.each([
    ['from_at', '91,0'],
    ['from_at', '41.8'],
    ['to_at', 'north,south'],
    ['depart', 'tomorrow'],
    ['tz', 'Mars/Olympus'],
    ['load', '-5'],
    ['load', '200000'],
    ['load', ''],
    ['every', '30'],
    ['breaks', 'yes'],
    ['from', 'x'.repeat(201)],
  ])('refuses a link with a bad %s (%s)', (key, value) => {
    const params = new URLSearchParams(encodeTrip(makeRequest()))
    params.set(key, value)
    expect(decodeTrip(`?${params}`)).toBeNull()
  })
})
