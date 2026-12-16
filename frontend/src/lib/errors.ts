import { ApiError } from '../api/client'

const RETRYABLE = new Set([
  'network_error',
  'upstream_error',
  'upstream_unavailable',
  'upstream_timeout',
  'http_error',
])

/** A message a dispatcher can act on, and whether trying the same trip again may help. */
export function describeFailure(e: unknown): { message: string; retryable: boolean } {
  if (!(e instanceof ApiError)) return { message: 'Something went wrong. Please try again.', retryable: true }
  if (e.code === 'http_error' && (e.status === 502 || e.status === 503 || e.status === 504))
    return {
      message:
        'The server took too long to answer. The free routing and weather services may be busy; trying again usually works.',
      retryable: true,
    }
  return { message: e.message, retryable: RETRYABLE.has(e.code) || e.status >= 500 }
}
