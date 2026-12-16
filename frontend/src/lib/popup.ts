import type { Checkpoint, PlannedRoute, RiskKey } from '../api/types'
import { formatClock } from './format'
import { describeCauses, levelStyle } from './risk'

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function factorRow(name: string, value: string, level: RiskKey | null): HTMLElement {
  const row = el('div', 'popup-row')
  row.append(el('span', 'popup-name', name), el('span', 'popup-value', value))
  const badge = el('span', 'badge small', level ? levelStyle(level).label : '–')
  if (level) {
    badge.style.background = levelStyle(level).color
    badge.style.color = levelStyle(level).ink
  }
  row.append(badge)
  return row
}

/** Popup body for one checkpoint, built with textContent only (no HTML injection). */
export function checkpointPopup(
  route: PlannedRoute,
  cp: Checkpoint,
  loadLb: number,
  zone: string,
): HTMLElement {
  const root = el('div', 'popup')
  const style = levelStyle(cp.level)
  const title = el('div', 'popup-title')
  title.append(el('strong', undefined, `${route.label} · mile ${Math.round(cp.mile)}`))
  const badge = el('span', 'badge', style.label)
  badge.style.background = style.color
  badge.style.color = style.ink
  title.append(badge)
  root.append(title)
  root.append(el('div', 'popup-eta', `ETA ${formatClock(cp.eta, zone)}`))

  const w = cp.conditions
  if (!w) {
    root.append(el('p', 'popup-note', 'No forecast for this place and time.'))
    return root
  }
  const gust = w.gust_mph === null ? '' : ` (gusts ${Math.round(w.gust_mph)})`
  root.append(
    factorRow('Wind', `${Math.round(w.wind_mph)} mph${gust}`, cp.factor_levels.wind),
    factorRow('Rain', `${w.rain_in_hr.toFixed(2)} in/hr`, cp.factor_levels.rain),
    factorRow('Snow', `${w.snow_in_hr.toFixed(2)} in/hr`, cp.factor_levels.snow),
  )
  if (cp.factor_levels.load_rule) {
    root.append(
      factorRow(
        'Load',
        `${Math.round(loadLb).toLocaleString('en-US')} lb in this wind`,
        cp.factor_levels.load_rule,
      ),
    )
  }
  if (cp.level !== 'low' && cp.causes.length) {
    root.append(el('p', 'popup-note', `Set by ${describeCauses(cp.causes)}.`))
  }
  root.append(
    el(
      'p',
      'popup-note muted',
      `Covers miles ${Math.round(cp.covers_mi[0])}–${Math.round(cp.covers_mi[1])}.`,
    ),
  )
  return root
}
