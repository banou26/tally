import { chromium, firefox, expect } from '@playwright/test'
import { resolve, sep } from 'node:path'
import { existsSync } from 'node:fs'

// Run only in a fresh, capped browser. Stop before sign-in or excessive nested frame creation.
const engine = process.argv[2]
const desktop = process.argv.includes('--desktop-bridge')
if (engine !== 'firefox' && engine !== 'chromium') throw Error('Choose firefox or chromium')
const directory = resolve(process.env.TALLY_CLOUD_BUILD ?? 'build')
const browser = await (engine === 'firefox'
  ? firefox.launch({ headless: true, firefoxUserPrefs: { 'media.volume_scale': '0.0' }, timeout: 20_000 })
  : chromium.launch({ headless: true, chromiumSandbox: true, args: ['--mute-audio'], timeout: 20_000 }))
let peak = 0
let stopped = false
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  // Advertise the frames of an FKN Desktop before 0.1.0-alpha.3 to the real SDK. Never use a signed-in profile.
  if (desktop) await page.addInitScript(() => {
    if (location.origin !== 'https://localhost' || window !== top) return
    const mark = () => Object.assign(document.documentElement.dataset, {
      fknExtension: 'true', fknExtensionAbi: '7',
      fknExtensionOps: 'exists,count,isVisible,videoElement,addStyleTag,evaluate,currentUrl,waitForUrl,signedOutFrames',
    })
    if (document.documentElement) mark()
    else {
      const observer = new MutationObserver(() => {
        if (document.documentElement) { observer.disconnect(); mark() }
      })
      observer.observe(document, { childList: true })
    }
  })
  page.on('frameattached', () => {
    peak = Math.max(peak, page.frames().length)
    if (peak < 24 || stopped) return
    stopped = true
    void browser.close().catch(() => {})
  })
  await page.route('https://localhost/**', route => {
    const path = resolve(directory, new URL(route.request().url()).pathname.slice(1) || 'index.html')
    return path.startsWith(directory + sep) && existsSync(path) ? route.fulfill({ path }) : route.abort()
  })
  await page.goto('https://localhost/#/privacy', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (desktop) await expect(page.locator('.auth-mode')).toHaveText('Using FKN cloud.')
  const form = async () => {
    for (const frame of page.frames()) {
      if (await frame.locator('[data-a-target="passport-login-button"]').first().isVisible().catch(() => false)) return true
    }
    return false
  }
  await expect.poll(form, { timeout: 30_000 }).toBe(true)
  console.log('Twitch form appeared', { engine, peak })
  await page.waitForTimeout(26_000)
  expect(await form()).toBe(true)
  await page.getByRole('button', { name: 'Close sign-in', exact: true }).click()
  await expect(page.locator('iframe[title="Twitch sign-in"], iframe[title="Check Twitch session"]')).toHaveCount(0)
  console.log('Form remained usable through the observation and closed', { engine, peak })
} catch {
  console.error(stopped ? 'Stopped at the frame limit' : 'Login check did not complete', { engine, peak })
  process.exitCode = 1
} finally {
  await browser.close()
}
