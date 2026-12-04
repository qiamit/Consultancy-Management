import { defineConfig, devices } from '@playwright/test'

/**
 * Smoke tests for the public screens (home, contact, sign-in) and the sign-in guard, on a phone and a desktop
 * viewport. They run against a production build served by `vite preview`, with placeholder API settings: nothing
 * reaches the live API, so they need no account and touch no data.
 *   npm run test:e2e            (first time: npx playwright install chromium)
 *   npm run test:e2e -- --ui    to watch them
 * CI runs them on every pull request that touches frontend/web (.github/workflows/web-checks.yml).
 */
const PORT = 4173

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'phone', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: `npm run build -- --logLevel error && npm run preview -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/home`,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    env: {
      // Placeholder API: the public pages render without it and the guard sends a signed-out visitor to /auth.
      VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL || 'https://api.example.invalid',
      VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY || 'e2e-placeholder-anon-key',
      VITE_PDF_SERVICE_URL: process.env.VITE_PDF_SERVICE_URL || 'https://pdf.example.invalid/pdf',
    },
  },
})
