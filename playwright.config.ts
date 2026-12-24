import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/browser',
  fullyParallel: true,
  workers: 2,
  timeout: 25_000,
  expect: { timeout: 5_000 },
  use: {
    browserName: 'chromium',
    headless: true,
    launchOptions: { args: ['--mute-audio'], chromiumSandbox: true, firefoxUserPrefs: { 'media.volume_scale': '0.0' } },
    actionTimeout: 5_000,
    navigationTimeout: 10_000,
    baseURL: 'https://tally.test',
  },
})
