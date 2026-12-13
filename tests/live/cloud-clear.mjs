import { chromium, firefox } from '@playwright/test'
import { resolve, sep } from 'node:path'
import { existsSync, readdirSync } from 'node:fs'

// Log Out on the cloud path: attach FKN's persistent jar for Twitch without loading Twitch, then clear it.
// A fresh browser holds no Twitch cookies, so this proves the deployed platform accepts the call, not a removal.
const engine = process.argv[2]
if (engine !== 'firefox' && engine !== 'chromium') throw Error('Choose firefox or chromium')
const directory = resolve(process.env.TALLY_CLOUD_BUILD ?? 'build')
const chunk = readdirSync(resolve(directory, 'assets')).find(name => /^platform-.*\.js$/.test(name))
const browser = await (engine === 'firefox'
  ? firefox.launch({ headless: true, firefoxUserPrefs: { 'media.volume_scale': '0.0' }, timeout: 20_000 })
  : chromium.launch({ headless: true, chromiumSandbox: true, args: ['--mute-audio'], timeout: 20_000 }))
let peak = 0
try {
  const page = await browser.newPage()
  page.on('frameattached', () => { peak = Math.max(peak, page.frames().length) })
  await page.route('https://localhost/**', route => {
    const path = resolve(directory, new URL(route.request().url()).pathname.slice(1) || 'index.html')
    return path.startsWith(directory + sep) && existsSync(path) ? route.fulfill({ path }) : route.abort()
  })
  await page.goto('https://localhost/#/privacy', { waitUntil: 'domcontentloaded' })
  const failure = await page.evaluate(async path => {
    const client = (await import(path)).default
    if (!client.cloudLogin) return 'This build has no cloud sign-in'
    const iframe = document.createElement('iframe')
    iframe.style.cssText = 'position:fixed;width:1280px;height:900px;opacity:0;pointer-events:none'
    document.body.append(iframe)
    try {
      const frame = await client.cloudLogin({ iframe, domains: ['www.twitch.tv'], cookies: 'persistent' })
      await frame.clearCookies()
    } catch (error) {
      return error?.name ?? 'Error'
    } finally {
      iframe.remove()
    }
  }, '/assets/' + chunk)
  if (failure) throw Error(failure)
  await page.waitForTimeout(1500)
  // FKN keeps one frame of its own for the page.
  if (page.frames().length > 2) throw Error('Frames remained')
  console.log('FKN accepted the cookie removal and released its frames', { engine, peak })
} catch (error) {
  console.error('Cloud log out check failed', { engine, peak, reason: error.message })
  process.exitCode = 1
} finally {
  await browser.close()
}
