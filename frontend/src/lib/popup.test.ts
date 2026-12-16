import { describe, expect, it } from 'vitest'
import { makeCheckpoint, makeRoute } from '../test/plan'
import { checkpointPopup } from './popup'

describe('checkpoint popup', () => {
  it('shows ETA, each factor with its level, and the load rule when it applies', () => {
    const cp = makeCheckpoint(3, 49.6, 'severe', {
      conditions: { wind_mph: 38.2, gust_mph: 51, rain_in_hr: 0.04, snow_in_hr: 0 },
      factor_levels: { wind: 'high', rain: 'low', snow: 'low', load_rule: 'severe' },
      causes: ['load'],
    })
    const node = checkpointPopup(makeRoute('r1', 'Route A'), cp, 45000, 'America/Chicago')
    const text = node.textContent ?? ''
    expect(text).toContain('Route A · mile 50')
    expect(text).toMatch(/ETA \w{3}, \d+:\d{2} [AP]M CST/)
    expect(text).toContain('38 mph (gusts 51)')
    expect(text).toContain('High')
    expect(text).toContain('45,000 lb in this wind')
    expect(text).toContain('Set by load weight.')
  })

  it('says when there is no forecast', () => {
    const cp = makeCheckpoint(0, 0, 'unknown', { conditions: null, causes: [] })
    expect(checkpointPopup(makeRoute('r1', 'Route A'), cp, 0, 'America/Chicago').textContent).toContain(
      'No forecast',
    )
  })

  it('never interprets text as HTML', () => {
    const node = checkpointPopup(
      makeRoute('r1', '<img src=x onerror=alert(1)>'),
      makeCheckpoint(0, 0, 'low'),
      0,
      'UTC',
    )
    expect(node.querySelector('img')).toBeNull()
  })
})
