/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  // One setting for the whole app: CONTACT_EMAIL. The API reads it at runtime (User-Agent);
  // the footer gets it at build time, from the build environment (Vercel) or backend/.env locally.
  const backendEnv = loadEnv(mode, fileURLToPath(new URL('../backend', import.meta.url)), 'CONTACT_EMAIL')
  // Tests get a fixed placeholder so the real address never appears in test output.
  const contactEmail =
    mode === 'test' ? 'ops@example.com' : (process.env.CONTACT_EMAIL ?? backendEnv.CONTACT_EMAIL ?? '')
  return {
    plugins: [react()],
    define: { __CONTACT_EMAIL__: JSON.stringify(contactEmail) },
    server: {
      port: 5173,
      // In development the Django API runs on :8000; proxying keeps the browser same-origin.
      proxy: { '/api': 'http://127.0.0.1:8000' },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
    },
  }
})
