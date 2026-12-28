import { defineConfig, devices } from '@playwright/test'

const { defaultBrowserType: _, ...phone } = devices['Pixel 7']

export default defineConfig({
  testDir: 'tests',
  outputDir: 'test-results/tests', // the logs of the servers are next to it
  globalSetup: './harness/global-setup.ts',
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  // A test that passes only sometimes has to be repaired, not repeated.
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  // For busy machines, not a limit for the app. Longer than that of `expect`, so that a failure names
  // what was missing.
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    browserName: 'chromium',
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
    // Also stops the toasts and sheets from moving under the pointer.
    contextOptions: { reducedMotion: 'reduce' },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    {
      name: 'mobile',
      // Independent of the layout: once is enough.
      testIgnore: ['contract.spec.ts', 'security.spec.ts', 'guard.spec.ts', 'harness.spec.ts'],
      use: { ...phone, viewport: { width: 360, height: 740 } },
    },
  ],
})
