import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { checkParty } from './party.mjs'

// Only local files are intercepted. Each target gets a fresh profile without any accounts.
const targets = process.argv.slice(2)
const mode = targets[0]?.startsWith('--') ? targets.shift() : '--local'
if (!['--local', '--site', '--fkn'].includes(mode)) throw Error('Choose --local, --site or --fkn')
const liveTarget = path => /^(?:live|click)\/[a-z0-9_]{1,25}$/.test(path)
if (!targets.length || targets.some(path => !['sign-in', 'direct'].includes(path) && !liveTarget(path)
  && !/^(?:clip\/[\w-]+|(?:video|party)\/\d{1,24})$/.test(path))) {
  throw Error('Pass sign-in, direct, click/turtlesandchill, live/channel, video/123, party/123 or clip/slug')
}

const media = process.env.TALLY_TEST_MEDIA
const host = process.env.TALLY_TEST_SITE ?? 'https://tally.fkn.app'
if (!/^https:\/\/(?:tally\.fkn\.app|[a-z0-9-]+\.tally-mvb\.pages\.dev)$/.test(host)) throw Error('Choose a Tally deployment')
if (media && (targets.length !== 1 || targets[0] !== 'direct')) throw Error('Only direct playback accepts TALLY_TEST_MEDIA')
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
  await files(page, 'https://tally.test', process.env.TALLY_TEST_PACKAGE ?? 'dist')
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
if (extension && targets.some(path => path.startsWith('party/'))) throw Error('The party check uses two independent guest profiles')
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
  // The start of a rolling window can move well past zero. Only attempt a five-second jump with room to spare.
  const timeline = surface.getByLabel('Playback position')
  await expect(timeline).toBeEnabled({ timeout: 8000 })
  const available = await timeline.evaluate(input => input.valueAsNumber - Number(input.min), undefined, { timeout: 2000 })
  if (available < 8) {
    console.log('Playback verified. Rewind check skipped for a short live window.')
    return
  }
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
  await expect.poll(async () => (await measure()).seconds, { timeout: 6500 }).toBeGreaterThan(earlier.seconds + 5)
  const back = await measure()
  await expect.poll(async () => (await measure()).frames, { timeout: 6000 }).toBeGreaterThan(back.frames + 12)
  console.log('Playback seconds before rewind, after rewind and back near live', before.seconds, earlier.seconds, back.seconds)
}

const check = async (page, path) => {
  const [kind, id] = path.split('/')
  if (kind === 'party') {
    const guest = await page.context().browser().newPage({ viewport: { width: 1440, height: 900 } })
    guest.setDefaultTimeout(8000)
    try {
      const [leaderApp, guestApp] = await Promise.all([open(page, 'video/' + id), open(guest, '')])
      await checkParty(leaderApp, guestApp)
    } finally {
      await guest.close()
    }
    return
  }
  const live = liveTarget(path)
  let embedRequests = 0
  if (live) page.on('request', request => {
    const { hostname, pathname } = new URL(request.url())
    if (hostname === 'player.twitch.tv' || (hostname === 'clips.twitch.tv' && pathname === '/embed') ||
      (request.resourceType() === 'document' && /(^|\.)twitch\.tv$/.test(hostname))) embedRequests++
  })
  const app = await open(page, kind === 'click' ? '' : path)
  if (kind === 'sign-in') return checkLogin(app, page)
  if (kind === 'click') {
    const link = app.getByRole('navigation', { name: 'Channels' }).locator('a[href="#/live/' + id + '"]')
    await expect(link).toBeVisible()
    await link.click()
    await expect(link).toHaveAttribute('aria-current', 'page')
  } else if (kind === 'direct') {
    const field = app.getByLabel('Channel or Twitch link')
    await field.fill(media)
    await field.press('Enter')
    await expect(field).toHaveValue('')
  }
  const player = app.getByRole('region', { name: 'Tally player' })
  const video = player.locator('video')
  await expect(video).toBeVisible()
  if (live) {
    await expect(app.getByRole('heading', { name: id, exact: true })).toBeVisible()
    await expect(app.getByText('Sign in to chat', { exact: true })).toBeVisible({ timeout: 14_000 })
  }
  const measure = () => video.evaluate(element => {
    const quality = element.getVideoPlaybackQuality()
    return {
      local: element.currentSrc.startsWith('blob:'),
      seconds: element.currentTime,
      width: element.videoWidth,
      frames: quality.totalVideoFrames - quality.droppedVideoFrames,
      paused: element.paused,
      muted: element.muted,
    }
  }, undefined, { timeout: 2000 })
  // A live timeline can start far from zero. Measure progress after the first rendered frame.
  await expect.poll(async () => (await measure()).frames, { timeout: 25_000 }).toBeGreaterThan(0)
  const start = await measure()
  await expect.poll(async () => {
    const sample = await measure()
    return sample.local && !sample.paused && sample.width > 0 && sample.seconds > start.seconds + 1 && sample.frames > start.frames + 12
  }, { timeout: 12_000 }).toBe(true)
  await expect(player.locator('iframe, .player-message')).toHaveCount(0)
  const edge = player.locator('button.edge')
  if (live) {
    await expect(edge).toHaveCount(1)
    expect(embedRequests).toBe(0)
  }
  console.log(kind, media ? 'explicit media' : 'resolved source', await measure())
  if (kind === 'click') {
    // A frozen playlist still plays until its first buffer runs out.
    const timeline = player.getByLabel('Playback position')
    const windowEnd = () => timeline.evaluate(input => Number(input.max), undefined, { timeout: 2000 })
    const initial = await windowEnd()
    await expect.poll(async () => {
      const now = await measure()
      return now.local && !now.paused && now.seconds > start.seconds + 32 &&
        now.frames > start.frames + 100 && await windowEnd() > initial + 15
    }, { timeout: 48_000, intervals: [1000, 3000, 4000] }).toBe(true)
    expect(embedRequests).toBe(0)
    console.log('Continuing live playback after one click', await measure())
  } else if (await edge.count()) await checkRewind(app, measure)
}

let browser
try {
  browser = await launch()
  for (const path of targets) {
    const page = extension ? browser.pages()[0] : await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(8_000)
    let timer
    try {
      await Promise.race([check(page, path), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Check timed out')), 120_000)
      })])
    } catch (error) {
      console.error(path.split('/')[0], error.name, path === 'sign-in' ? 'Sign-in check failed' : 'Playback check failed')
      process.exitCode = 1
    } finally {
      clearTimeout(timer)
      await page.close()
    }
  }
} catch {
  console.error('Browser setup or cleanup failed')
  process.exitCode = 1
} finally {
  await browser?.close()
}
