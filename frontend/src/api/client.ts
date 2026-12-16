import type { Place, PlanRequest, PlanResponse } from './types'

/** Base URL of the Django API. Empty when the API is on the same address (Vite proxy, Vercel). */
export const API_BASE_URL: string = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '')

export interface ApiErrorBody {
  error: { code: string; message: string; fields?: Record<string, string[]> }
}

/** An error returned by the API, or a network failure (status 0). */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly fields: Record<string, string[]>

  constructor(status: number, code: string, message: string, fields: Record<string, string[]> = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.fields = fields
  }
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    'error' in value &&
    typeof (value as ApiErrorBody).error?.message === 'string'
  )
}

/** Fetch JSON from the API and turn every failure into an ApiError. */
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    throw new ApiError(0, 'network_error', 'Could not reach the server. Check your connection and try again.')
  }

  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    if (isApiErrorBody(body)) {
      throw new ApiError(response.status, body.error.code, body.error.message, body.error.fields ?? {})
    }
    throw new ApiError(response.status, 'http_error', `The server answered with HTTP ${response.status}.`)
  }
  return body as T
}

export interface HealthResponse {
  status: 'ok'
  version: string
}

export function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return apiFetch<HealthResponse>('/api/health', { signal })
}

export async function searchPlaces(query: string, signal?: AbortSignal): Promise<Place[]> {
  const body = await apiFetch<{ results: Place[] }>(`/api/geocode?q=${encodeURIComponent(query)}`, { signal })
  return body.results
}

export async function getTimezone(lat: number, lon: number, signal?: AbortSignal): Promise<string> {
  const body = await apiFetch<{ timezone: string }>(`/api/timezone?lat=${lat}&lon=${lon}`, { signal })
  return body.timezone
}

export function planTrip(request: PlanRequest, signal?: AbortSignal): Promise<PlanResponse> {
  return apiFetch<PlanResponse>('/api/plan', { method: 'POST', body: JSON.stringify(request), signal })
}
