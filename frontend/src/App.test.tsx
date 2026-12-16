import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './App'

afterEach(() => vi.unstubAllGlobals())

describe('App', () => {
  it('shows the API version when the health check succeeds', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ status: 'ok', version: '0.1.0' }), { status: 200 })),
    )
    render(<App />)
    expect(await screen.findByText('API is up (v0.1.0).')).toBeInTheDocument()
  })

  it('shows a readable message when the API cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    render(<App />)
    expect(await screen.findByText(/Could not reach the server/)).toBeInTheDocument()
  })
})
