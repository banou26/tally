import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/browser',
  workers: 2,
  timeout: 25_000,
  expect: { timeout: 5_000 },
  use: {
    browserName: 'chromium',
    headless: true,
    launchOptions: { args: ['--mute-audio'], chromiumSandbox: true },
    actionTimeout: 5_000,
    navigationTimeout: 10_000,
    baseURL: 'https://tally.test',
  },
})
