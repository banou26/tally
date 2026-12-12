import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { chromium, expect } from '@playwright/test'

// Only local files are intercepted. Each target gets a fresh profile without any accounts.
const targets = process.argv.slice(2)
const mode = targets[0]?.startsWith('--') ? targets.shift() : '--local'
if (!['--local', '--site', '--fkn'].includes(mode)) throw Error('Choose --local, --site or --fkn')
if (!targets.length || targets.some(path => !['sign-in', 'direct'].includes(path) && !/^(?:live|clip|video)\/[\w-]+$/.test(path))) {
  throw Error('Pass sign-in, direct or a public target such as live/channel or video/123')
}

const media = process.env.TALLY_TEST_MEDIA
const host = process.env.TALLY_TEST_SITE ?? 'https://tally.fkn.app'
if (!/^https:\/\/(?:tally\.fkn\.app|[a-z0-9-]+\.tally-mvb\.pages\.dev)$/.test(host)) throw Error('Choose a Tally deployment')
if (media && (targets.length !== 1 || targets[0] === 'sign-in')) throw Error('A media check takes one watch target')
if (!media && targets.includes('direct')) throw Error('Set TALLY_TEST_MEDIA for direct playback')

const files = (page, origin, directory) => page.route(origin + '/**', request => {
  const { pathname } = new URL(request.request().url())
  const path = resolve(directory, pathname === '/' ? 'index.html' : '.' + pathname)
  const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
  if (!path.startsWith(resolve(directory) + sep) || !existsSync(path)) return request.fulfill({ status: 404, headers })
  return request.fulfill({ path, headers })
})

const open = async (page, path) => {
  const options = { waitUntil: 'domcontentloaded', timeout: 15_000 }
  if (mode !== '--fkn') {
    if (mode === '--local') await files(page, 'https://localhost', 'build')
    const origin = mode === '--local' ? 'https://localhost' : host
    await page.goto(origin + '/#/' + (path.includes('/') ? path : ''), options)
    return page
  }
  // The real shell and its worker load the private build from a browser-only .test origin.
  await files(page, 'https://tally.test', 'dist')
  await page.goto('https://fkn.app/app/https:tally.test', options)
  await page.getByText(/tally\.test wants to connect to \d+ sites/).waitFor()
  await page.getByRole('button', { name: 'Allow all', exact: true }).click()
  const app = page.frameLocator('iframe[src*=".sdbx.app"]').first()
  await expect(app.locator('header')).toHaveCSS('display', 'grid', { timeout: 20_000 })
  await expect(app.locator('header')).toHaveCSS('color', 'rgb(239, 239, 241)')
  if (!path.includes('/')) return app
  const [kind, id] = path.split('/')
  const input = app.getByLabel('Channel or Twitch link')
  await input.fill(kind === 'live' ? id : kind === 'video' ? 'twitch.tv/videos/' + id : 'clips.twitch.tv/' + id)
  await input.press('Enter')
  return app
}

const extension = process.env.TALLY_TEST_EXTENSION
const launch = async () => {
  const options = { headless: true, args: ['--mute-audio'], chromiumSandbox: true, timeout: 12_000 }
  if (!extension) return chromium.launch(options)
  if (targets.length !== 1) throw Error('Pass one target at a time when testing the FKN extension')
  // The full Chromium build can load the official unpacked FKN extension in a fresh temporary profile.
  const context = await chromium.launchPersistentContext('', {
    ...options,
    ...(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : { channel: 'chromium' }),
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [...options.args, '--enable-unsafe-extension-debugging'],
    viewport: { width: 1440, height: 900 },
  })
  try {
    const cdp = await context.browser().newBrowserCDPSession()
    await cdp.send('Extensions.loadUnpacked', { path: resolve(extension) })
    if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker', { timeout: 8000 })
    return context
  } catch (error) {
    await context.close()
    throw error
  }
}

// Stop at Twitch's own form. Never enter account information, log a URL or approve a sign-in.
const checkLogin = async (app, page) => {
  const start = app.getByRole('button', { name: 'Sign in', exact: true })
  await start.click()
  if (extension) {
    const form = app.frameLocator('iframe[title="Twitch sign-in"]')
    await expect(form.locator('[data-a-target="passport-login-button"]').first()).toBeVisible({ timeout: 15_000 })
    await app.getByRole('button', { name: 'Close sign-in', exact: true }).click()
  } else {
    let prompt
    await expect.poll(async () => {
      for (const frame of page.frames()) {
        if (await frame.getByText('Get the extension', { exact: true }).isVisible().catch(() => false)) {
          prompt = frame
          return true
        }
      }
      return false
    }, { timeout: 12_000 }).toBe(true)
    await prompt.getByRole('button', { name: 'Not now', exact: true }).click()
  }
  await expect(start).toBeVisible()
  await expect(app.getByTitle('Twitch sign-in', { exact: true })).toHaveCount(0)
  await expect(app.getByRole('alert')).toHaveCount(0)
  console.log(extension ? 'Opened Twitch and cancelled sign-in' : 'Dismissed FKN setup and returned to guest mode')
}

// Inspect the decoded video instead of inferring success from a button or slider.
const checkRewind = async (app, measure) => {
  const surface = app.getByRole('region', { name: 'Tally player' })
  await expect.poll(async () => (await measure()).seconds, { timeout: 22_000 }).toBeGreaterThan(12)
  // The player hides its controls while the pointer is still, including during startup.
  await surface.hover({ position: { x: 20, y: 20 } })
  await expect(surface.getByRole('button', { name: 'Rewind up to 10 seconds' })).toBeEnabled()
  const before = await measure()
  await app.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
  await expect.poll(async () => (await measure()).seconds, { timeout: 6500 }).toBeLessThan(before.seconds - 5)
  const earlier = await measure()
  await expect.poll(async () => (await measure()).frames, { timeout: 6000 }).toBeGreaterThan(earlier.frames + 12)
  await surface.hover({ position: { x: 40, y: 40 } })
  await app.getByRole('button', { name: 'Go live', exact: true }).click()
  await expect.poll(async () => (await measure()).seconds, { timeout: 4500 }).toBeGreaterThan(earlier.seconds + 6)
  const back = await measure()
  await expect.poll(async () => (await measure()).frames, { timeout: 6000 }).toBeGreaterThan(back.frames + 12)
  console.log('Playback seconds before rewind, after rewind and back near live', before.seconds, earlier.seconds, back.seconds)
}

const browser = await launch()
try {
  for (const path of targets) {
    const page = extension ? browser.pages()[0] : await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const kind = path.split('/')[0]
    try {
      page.setDefaultTimeout(8_000)
      const app = await open(page, path)
      if (kind === 'sign-in') {
        await checkLogin(app, page)
        continue
      }
      if (kind === 'direct') {
        const field = app.getByLabel('Channel or Twitch link')
        await field.fill(media)
        await field.press('Enter')
        await expect(field).toHaveValue('')
      }
      const player = app.getByRole('region', { name: 'Tally player' })
      const video = player.locator('video')
      await expect(video).toBeVisible()
      await expect(player.locator('iframe')).toHaveCount(0)
      if (kind === 'live') await expect(app.getByText('Sign in to chat', { exact: true })).toBeVisible({ timeout: 14_000 })
      if (media && kind !== 'direct') {
        await player.getByRole('button', { name: 'Open video link' }).click({ timeout: 17_000 })
        await player.getByLabel('Direct video URL').fill(media)
      }
      if (kind !== 'direct') await player.getByRole('button', { name: 'Play', exact: true }).click({ timeout: 17_000 })
      const measure = () => video.evaluate(element => ({
        local: element.currentSrc.startsWith('blob:'),
        seconds: element.currentTime,
        width: element.videoWidth,
        frames: element.getVideoPlaybackQuality().totalVideoFrames,
      }), undefined, { timeout: 2_000 })
      const start = await measure()
      await expect.poll(async () => {
        const sample = await measure()
        return sample.local && sample.width > 0 && sample.seconds > start.seconds + 1 && sample.frames > start.frames + 12
      }, { timeout: 20_000 }).toBe(true)
      console.log(kind, media ? 'explicit media' : 'resolved source', await measure())
      if (await player.locator('button.edge').count()) await checkRewind(app, measure)
    } catch (error) {
      console.error(kind, error.name, kind === 'sign-in' ? 'Sign-in check failed' : 'Playback did not advance')
      process.exitCode = 1
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
