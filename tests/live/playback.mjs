import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { allowCloudTwitch, allowTwitch, hasTwitchForm } from './sheet.mjs'
import { checkParty } from './party.mjs'

// Only local files are intercepted. Each target gets a fresh profile without any accounts.
const targets = process.argv.slice(2)
const mode = targets[0]?.startsWith('--') ? targets.shift() : '--local'
if (!['--local', '--site', '--fkn'].includes(mode)) throw Error('Choose --local, --site or --fkn')
const liveTarget = path => /^(?:live|room|messages|together|click|history|phone|picture|ambient)\/[a-z0-9_]{1,25}$/.test(path)
const accountFixtures = ['following', 'recheck', 'second-tab', 'chat', 'actions', 'stories', 'creator-clips']
if (!targets.length || targets.some(path => !['sign-in', 'direct', 'cards', ...accountFixtures].includes(path) && !liveTarget(path)
  && !/^recording-card\/[a-z0-9_]{1,25}\/\d{1,24}$/.test(path) && !/^search\/[a-z0-9]{2,40}$/.test(path)
  && !/^(?:clip\/[\w-]+|(?:video|party)\/\d{1,24})$/.test(path))) {
  throw Error('Pass cards, search/zelda, recording-card/channel/123, sign-in, following, recheck, second-tab, chat, actions, stories, creator-clips, direct, click/turtlesandchill, history/channel, phone/channel, picture/channel, ambient/channel, room/channel, messages/channel, together/channel, live/channel, video/123, party/123 or clip/slug')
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
    const live = path.startsWith('live/')
    const address = live ? '/' + path.slice(5) : '/#/' + (path.includes('/') ? path : '')
    if (live && mode === '--local') await page.route(origin + address, r => r.fulfill({ path: resolve('build/index.html') }))
    await page.goto(origin + address, options)
    if (live) await expect(page).toHaveURL(origin + address)
    return page
  }
  // The real shell and its worker load the private build from a browser-only .test origin.
  await files(page, 'https://tally.test', process.env.TALLY_TEST_PACKAGE ?? 'dist')
  await page.goto('https://fkn.app/app/https:tally.test', options)
  const app = page.frameLocator('iframe[src*=".sdbx.app"]').first()
  const prompt = page.getByText(/tally\.test wants to connect to \d+ sites/)
  // Some shell versions start the test tenant immediately, others offer the declared sites first.
  await expect.poll(async () => await prompt.isVisible() || await app.locator('header').isVisible(),
    { timeout: 20_000 }).toBe(true)
  if (await prompt.isVisible()) await page.getByRole('button', { name: 'Allow all', exact: true }).click()
  await expect(app.locator('header.topbar')).toHaveCSS('position', 'sticky', { timeout: 20_000 })
  await expect(app.locator('header.topbar')).toHaveCSS('color', 'rgb(247, 247, 249)')
  if (!path.includes('/')) return app
  const [kind, id] = path.split('/')
  const input = app.getByLabel('Channel or Twitch link')
  await input.fill(kind === 'live' ? '@' + id : kind === 'video' ? 'twitch.tv/videos/' + id : 'clips.twitch.tv/' + id)
  await input.press('Enter')
  return app
}

const extension = process.env.TALLY_TEST_EXTENSION
if (targets.some(target => accountFixtures.includes(target)) && (mode !== '--local' || !extension || targets.length !== 1)) {
  throw Error('Use --local for a single fixture check with TALLY_TEST_EXTENSION')
}
if (extension && targets.some(path => path.startsWith('party/'))) throw Error('The party check uses two independent guest profiles')
const launch = async () => {
  // Size the browser window as well as the viewport. Otherwise clicks at
  // the bottom of a fullscreen tenant can land on the host's iframe element.
  const options = {
    headless: true, args: ['--mute-audio', '--window-size=1440,900'], chromiumSandbox: true, timeout: 12_000,
    executablePath: process.env.CHROMIUM_BIN || undefined,
  }
  if (!extension) return chromium.launch(options)
  if (targets.length !== 1) throw Error('Pass one target at a time when testing the FKN extension')
  // The full Chromium build can load the official unpacked FKN extension in a fresh temporary profile.
  const context = await chromium.launchPersistentContext('', {
    ...options,
    channel: options.executablePath ? undefined : 'chromium',
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [...options.args, '--enable-unsafe-extension-debugging'],
    viewport: { width: 1440, height: 900 },
    hasTouch: targets[0].startsWith('phone/'),
  })
  try {
    const cdp = await context.browser().newBrowserCDPSession()
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: resolve(extension) })
    const isFkn = worker => new URL(worker.url()).hostname === id
    if (!context.serviceWorkers().some(isFkn)) await context.waitForEvent('serviceworker', { predicate: isFkn, timeout: 8000 })
    return context
  } catch (error) {
    await context.close()
    throw error
  }
}

// Stop at Twitch's own form. Never enter account information, log a URL or approve a sign-in.
const checkLogin = async (page, app) => {
  const start = app.getByRole('button', { name: 'Sign in', exact: true })
  await start.click()
  if (extension) await allowTwitch(page)
  else await allowCloudTwitch(page)
  await expect.poll(() => hasTwitchForm(page), { timeout: 30_000 }).toBe(true)
  await app.getByRole('button', { name: 'Close sign-in', exact: true }).click()
  await expect(start).toBeVisible()
  await expect(app.getByTitle('Twitch sign-in', { exact: true })).toHaveCount(0)
  await expect(app.getByRole('alert')).toHaveCount(0)
  console.log('Opened Twitch and cancelled sign-in')
}

// Inspect the decoded video instead of inferring success from a button or slider.
const checkRewind = async (app, measure) => {
  const surface = app.getByRole('region', { name: 'Tally player' })
  // The start of a rolling window can move well past zero. Only attempt a five-second jump with room to spare.
  const timeline = surface.getByLabel('Playback position')
  await expect(timeline).toBeEnabled({ timeout: 8000 })
  const origin = () => timeline.evaluate(input => Number(input.min), undefined, { timeout: 2000 })
  const first = await origin()
  if ((await measure()).seconds - first < 8) {
    console.log('Playback verified. Rewind check skipped for a short live window.')
    return
  }
  // The player hides its controls while the pointer is still, including during startup.
  await surface.hover({ position: { x: 20, y: 80 } })
  await expect(surface.getByRole('button', { name: 'Rewind up to 10 seconds' })).toBeEnabled()
  const before = await measure()
  await app.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
  // A seek before the rolling buffer opens the recording with a clock that
  // starts at the beginning of the broadcast. Returning creates a new live clock.
  const recording = app.locator('.player[data-current-recording]')
  await expect.poll(async () => {
    const sample = await measure()
    if (sample.paused || !sample.frames) return false
    if (await recording.count()) return Math.abs(sample.seconds - (before.seconds - first - 10)) < 5
    return sample.seconds < before.seconds - 5
  }, { timeout: 16_000 }).toBe(true)
  const switched = !!await recording.count()
  const earlier = await measure()
  await expect.poll(async () => (await measure()).frames, { timeout: 6000 }).toBeGreaterThan(earlier.frames + 12)
  await surface.hover({ position: { x: 40, y: 100 } })
  await app.getByRole('button', { name: 'Go live', exact: true }).click()
  const liveTime = async () => (await measure()).seconds - (switched ? await origin() : 0)
  if (switched) {
    await expect(recording).toHaveCount(0)
    await expect(surface.getByRole('button', { name: 'Live', exact: true })).toBeAttached({ timeout: 16_000 })
  }
  await expect.poll(liveTime, { timeout: 8000 }).toBeGreaterThan(earlier.seconds + 5)
  const back = await measure()
  await expect.poll(async () => (await measure()).frames, { timeout: 6000 }).toBeGreaterThan(back.frames + 12)
  console.log('Playback seconds before rewind, after rewind and back near live',
    switched ? before.seconds - first : before.seconds, earlier.seconds, await liveTime())
}

// Let a real stream advance beyond its first playlist, then watch well behind it before returning live.
const checkHistory = async (app, measure) => {
  const player = app.getByRole('region', { name: 'Tally player' })
  const video = player.locator('video[aria-label="Video"]')
  const chat = await app.getByRole('log').elementHandle()
  const hover = () => player.hover({ position: { x: 18, y: 72 } })
  const liveWindow = () => player.getByLabel('Playback position').evaluate(input => ({
    start: Number(input.min), end: Number(input.max),
  }))
  const buffered = () => video.evaluate(v => v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0)
  // Use a small rendition for the longer test when one is offered.
  await hover()
  const gear = player.getByRole('button', { name: 'Player settings' })
  await gear.click()
  const quality = player.getByLabel('Quality')
  if (await quality.count()) {
    const low = await quality.evaluate(select => Array.from(select.options).find(o => o.textContent.startsWith('160p'))?.value)
    if (low) await quality.selectOption(low)
  }
  await gear.click()
  const first = await measure()
  await expect.poll(async () => {
    const now = await measure()
    return now.seconds > first.seconds + 55 && now.seconds - (await liveWindow()).start >= 48
  }, { timeout: 86_000, intervals: [3000, 5000] }).toBe(true)
  await hover()
  await player.getByRole('button', { name: 'Pause', exact: true }).click()
  const held = await measure()
  console.log('Available playback window', await liveWindow(), 'paused at', held.seconds)
  for (let i = 1; i <= 4; i++) {
    await player.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
    await expect.poll(async () => video.evaluate((v, point) =>
      !v.seeking && v.paused && v.readyState >= 2 && Math.abs(v.currentTime - point) < 0.6, held.seconds - i * 10)).toBe(true)
  }
  const back = await measure()
  const edge = await liveWindow()
  const fetched = await buffered()
  console.log('Rewound to', back.seconds, 'buffer ends at', fetched)
  await player.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(async () => {
    const s = await measure()
    const span = await liveWindow()
    return s.frames > back.frames + 120 && s.seconds > back.seconds + 22 && span.end - s.seconds > 30 &&
      span.end > edge.end + 15 && await buffered() > fetched + 10
  }, { timeout: 39_000, intervals: [2500, 4000] }).toBe(true)
  const later = await measure()
  const near = await liveWindow()
  console.log('Playing behind at', later.seconds, 'live at', near.end, 'buffer ends at', await buffered())
  await hover()
  await player.getByRole('button', { name: 'Go live', exact: true }).click()
  await expect.poll(async () => {
    const s = await measure()
    return !s.paused && s.seconds > near.end - 1 && s.frames > later.frames + 25
  }, { timeout: 11_000 }).toBe(true)
  expect(await chat.evaluate(node => node.isConnected)).toBe(true)
  console.log('Live, rewound, still behind and live again in seconds', held.seconds, back.seconds, later.seconds, (await measure()).seconds)
}

// Measure only the signal level, in memory. The system output stays muted and no recording is made.
const soundLevel = element => element.evaluate(async video => {
  const capture = video.captureStream()
  const ctx = new AudioContext()
  try {
    const meter = ctx.createAnalyser()
    ctx.createMediaStreamSource(capture).connect(meter)
    const row = new Float32Array(1024)
    let peak = 0
    for (let i = 0; i < 20; i++) {
      await new Promise(resolve => setTimeout(resolve, 60))
      if (video.paused || video.muted || !video.isConnected) break
      meter.getFloatTimeDomainData(row)
      peak = Math.max(peak, Math.sqrt(row.reduce((sum, value) => sum + value * value, 0) / row.length))
    }
    return Number(peak.toFixed(5))
  } finally {
    capture.getTracks().forEach(track => track.stop())
    await ctx.close()
  }
}, undefined, { timeout: 4000 })

// Observe an ordinary broadcast. Require moving, audible live video followed by the same working main player.
const checkPicture = async (player, video, measure) => {
  const original = await video.elementHandle()
  const inset = player.getByRole('button', { name: 'Swap pictures', exact: true })
  const preview = player.locator('.break-preview:not([hidden])')
  const audio = () => video.evaluate(v => [v.muted, v.volume])
  await player.hover({ position: { x: 12, y: 72 } })
  await player.getByRole('button', { name: 'Picture in picture', exact: true }).click()
  const floating = locator => locator.evaluate(v => document.pictureInPictureElement === v)
  if (!await inset.isVisible()) console.log('Waiting up to 90 seconds for the live picture of a break')
  await expect(inset).toBeVisible({ timeout: 90_000 })
  await expect(video).toHaveAttribute('data-break-state', 'alternate_playing')
  await expect.poll(() => floating(preview)).toBe(true)
  await player.hover({ position: { x: 30, y: 74 } })
  await player.getByLabel('Volume', { exact: true }).fill('0.32')
  await expect(preview).toHaveJSProperty('muted', false)
  await expect(video).toHaveJSProperty('muted', true)
  const both = () => player.evaluate(surface => Array.from(surface.querySelectorAll('video:not([hidden])'), v => ({
    width: v.videoWidth, height: v.videoHeight, full: v.clientWidth === surface.clientWidth,
    frames: v.getVideoPlaybackQuality().totalVideoFrames, playing: !v.paused, muted: v.muted,
    local: v.currentSrc.startsWith('blob:'),
  })))
  const initial = await both()
  expect(initial).toHaveLength(2)
  expect(initial[0].full).toBe(false)
  expect(initial[1]).toMatchObject({ full: true, muted: false, local: true, playing: true })
  expect(initial[1].height).toBeGreaterThan(0)
  await expect.poll(async () => {
    const items = await both()
    return items.length === 2 && items.every((item, i) => item.playing && item.local && item.frames > initial[i].frames + 12)
  }).toBe(true)
  console.log('Both pictures', await both())
  const peak = await soundLevel(preview)
  console.log('Live picture audio RMS peak', peak)
  expect(peak).toBeGreaterThan(0.0001)
  await player.hover({ position: { x: 12, y: 72 } })
  await player.getByRole('button', { name: 'Player settings', exact: true }).click()
  await player.getByRole('button', { name: 'Advanced', exact: true }).click()
  await player.getByRole('checkbox', { name: 'Video Stats', exact: true }).click()
  const stats = player.getByRole('region', { name: 'Video Stats' })
  await expect(stats).toBeVisible()
  const readings = () => stats.locator('dl>div').evaluateAll(rows => rows.filter(row =>
    ['Break playback', 'Fallback reason', 'Switch time', 'Clock difference', 'Buffer size'].includes(row.querySelector('dt')?.innerText))
    .map(row => [row.querySelector('dt').innerText, row.querySelector('dd').innerText]))
  console.log('Handoff', await readings())
  await expect(stats).toContainText('Live video and audio')
  await expect(preview).toHaveCount(0, { timeout: 210_000 })
  await expect(inset).toHaveCount(0)
  const last = await measure()
  await expect.poll(async () => (await measure()).frames, { timeout: 12_000 }).toBeGreaterThan(last.frames + 24)
  expect(await both()).toMatchObject([{ full: true, playing: true, local: true }])
  expect(await original.evaluate(v => v.isConnected)).toBe(true)
  console.log('Return', await readings(), await measure())
  await stats.getByRole('button', { name: 'Close video stats' }).click()
  await expect(video).toHaveAttribute('data-break-state', 'original_restored')
  await expect.poll(() => floating(video)).toBe(true)
  await video.evaluate(() => document.exitPictureInPicture())
  expect(await audio()).toEqual([false, 0.32])
  const restored = await soundLevel(video)
  console.log('Restored audio RMS peak', restored)
  expect(restored).toBeGreaterThan(0.0001)
  console.log('Original video restored', await measure())
}

// Check the decoded picture rather than counting an inserted video or a loading icon.
const checkCards = async page => {
  const app = await open(page, '')
  const directory = app.locator('main a[href="#/directory/all"]').first()
  await expect(directory).toBeVisible({ timeout: 20_000 })
  await directory.click()
  await expect(app.getByRole('heading', { name: 'Live channels', exact: true })).toBeVisible({ timeout: 20_000 })
  const tiles = app.locator('.stream-card .tile:has(.live-badges)')
  await expect(tiles.nth(1)).toBeVisible({ timeout: 20_000 })
  const before = page.url()
  for (const index of [0, 1]) {
    const tile = tiles.nth(index)
    const start = Date.now()
    await tile.hover()
    const video = tile.locator('.live-preview video')
    await expect(video).toHaveAttribute('data-playing', 'true', { timeout: 20_000 })
    const firstFrame = Date.now() - start
    const read = () => video.evaluate(v => {
      const stats = v.getVideoPlaybackQuality()
      return { frames: stats.totalVideoFrames - stats.droppedVideoFrames, width: v.videoWidth, height: v.videoHeight, seconds: v.currentTime }
    })
    const first = await read()
    // Keep one card open through two normal six-second playlist refreshes.
    if (!index) await expect.poll(async () => (await read()).seconds - first.seconds, { timeout: 24_000 }).toBeGreaterThan(12)
    await expect.poll(async () => (await read()).frames).toBeGreaterThan(first.frames + 12)
    const moving = await read()
    expect(moving.width).toBeGreaterThan(0)
    expect(moving.width).toBeLessThanOrEqual(640)
    expect(moving.height).toBeGreaterThan(0)
    expect(moving.height).toBeLessThanOrEqual(360)
    await expect(video).toHaveJSProperty('muted', true)
    await expect(app.locator('video')).toHaveCount(1)
    await expect(tile.locator('.card-play')).toBeHidden()
    expect(page.url()).toBe(before)
    const old = await video.elementHandle()
    console.log('Moving muted card', index + 1, { firstFrame, ...moving })
    const artwork = tile.locator('..')
    await artwork.getByRole('button', { name: 'Unmute card previews' }).click()
    await expect(video).toHaveJSProperty('muted', false)
    await expect(video).toHaveJSProperty('paused', false)
    console.log('Card audio RMS peak', await soundLevel(video))
    await artwork.getByRole('button', { name: 'Mute card previews', exact: true }).click()
    await expect(video).toHaveJSProperty('muted', true)
    expect(await old.evaluate(v => v.isConnected && !v.paused)).toBe(true)
    expect(page.url()).toBe(before)
    // Land inside the tenant. A synthetic jump straight to the host's bar
    // can skip the entire pointerleave sequence in an embedded document.
    await app.locator('header.topbar').hover({ position: { x: 10, y: 25 } })
    await expect(app.locator('video')).toHaveCount(0)
    expect(await old.evaluate(v => !v.isConnected && v.paused && !v.getAttribute('src'))).toBe(true)
  }
}

const check = async (page, path) => {
  const [kind, id, recording] = path.split('/')
  if (kind === 'cards') return checkCards(page)
  if (kind === 'search') {
    // Twitch has closed a public search before without a word. A guest has to find all three kinds of result.
    const app = await open(page, '')
    await app.getByLabel('Channel or Twitch link').fill(id)
    await app.getByRole('option', { name: 'Search for “' + id + '”' }).click()
    const lists = { channels: '.channel-match', streams: '.streams .tile', categories: '.category' }
    for (const list of Object.values(lists)) await expect(app.locator('main ' + list).first()).toBeVisible({ timeout: 20_000 })
    await expect(app.getByText('Limited results')).toHaveCount(0)
    console.log('Guest search for', id, 'first categories', await app.locator('main .category strong').allTextContents().then(names => names.slice(0, 4)))
    return
  }
  if (kind === 'recording-card') {
    const app = await open(page, '')
    await app.locator('.topbar').evaluate((node, login) => {
      node.ownerDocument.defaultView.location.hash = '#/channel/' + login + '/videos'
    }, id)
    const tile = app.locator('.creator-shelf .tile[href="#/video/' + recording + '"]')
    await expect(tile).toBeVisible({ timeout: 20_000 })
    await tile.hover()
    const video = tile.locator('video')
    await expect(video).toHaveAttribute('data-playing', 'true', { timeout: 20_000 })
    const read = () => video.evaluate(v => ({
      card: [v.clientWidth, v.clientHeight], density: v.ownerDocument.defaultView.devicePixelRatio,
      width: v.videoWidth, height: v.videoHeight, frames: v.getVideoPlaybackQuality().totalVideoFrames,
      seconds: v.currentTime, muted: v.muted, local: v.currentSrc.startsWith('blob:'),
    }))
    const first = await read()
    await expect.poll(async () => (await read()).frames, { timeout: 10_000 }).toBeGreaterThan(first.frames + 30)
    const next = await read()
    expect(next.seconds).toBeGreaterThan(first.seconds)
    expect(next.muted && next.local).toBe(true)
    expect(Math.max(next.width, next.height)).toBeLessThanOrEqual(854)
    expect(Math.min(next.width, next.height)).toBeLessThanOrEqual(480)
    await tile.locator('..').getByRole('button', { name: 'Unmute card previews' }).click()
    await expect(video).toHaveJSProperty('muted', false)
    console.log('Recording audio RMS peak', await soundLevel(video))
    await expect(app.locator('.main-video')).toHaveCount(0)
    await app.locator('.topbar').hover({ position: { x: 10, y: 25 } })
    await expect(video).toHaveCount(0)
    console.log('Moving muted recording card', next)
    return
  }
  if (kind === 'chat') return (await import('./chat.mjs')).checkChat(page)
  if (kind === 'creator-clips') return (await import('./creator-clips.mjs')).checkCreatorClips(page)
  if (kind === 'actions' || kind === 'stories') return (await import('./actions.mjs')).checkActions(page, kind === 'stories')
  if (['following', 'recheck', 'second-tab'].includes(kind)) return (await import('./following.mjs')).checkFollowing(page, open, kind)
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
  const fromSidebar = kind === 'click' || kind === 'history'
  const app = await open(page, fromSidebar || kind === 'phone' ? '' : ['picture', 'ambient', 'room', 'messages', 'together'].includes(kind) ? 'live/' + id : path)
  if (kind === 'sign-in') return checkLogin(page, app)
  if (fromSidebar) {
    const href = mode === '--fkn' ? '#/live/' + id : '/' + id
    const link = app.getByRole('navigation', { name: 'Channels' }).locator('a[href="' + href + '"]')
    await expect(link).toBeVisible()
    await link.click()
    await expect(link).toHaveAttribute('aria-current', 'page')
  } else if (kind === 'phone') {
    const phone = { width: 390, height: 844 }
    await page.setViewportSize(phone)
    if (mode === '--fkn') {
      // Headless Chrome can count its toolbar in the window height after a resize.
      // A tap on Browse then reaches the parent frame instead of Tally.
      const session = await page.context().newCDPSession(page)
      try {
        const { windowId } = await session.send('Browser.getWindowForTarget')
        await session.send('Browser.setContentsSize', { windowId, ...phone })
      } finally {
        await session.detach()
      }
    }
    // Let the real broker connect before tapping. Its folded handle can cover the search target.
    await expect(app.locator('.streams .tile').first()).toBeVisible({ timeout: 20_000 })
    const search = app.getByRole('search')
    await search.getByRole('button', { name: 'Search', exact: true }).tap()
    const field = search.getByRole('combobox')
    await expect(field).toBeFocused()
    await field.fill('@' + id)
    await field.press('Enter')
  } else if (kind === 'direct') {
    const field = app.getByLabel('Channel or Twitch link')
    await field.fill(media)
    await field.press('Enter')
    await expect(field).toHaveValue('')
  }
  const player = app.getByRole('region', { name: 'Tally player' })
  const video = player.locator('video[aria-label="Video"]')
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
  if (kind === 'together') {
    const partner = app.locator('.toolbar .stream-partners a').first()
    await expect(partner).toBeVisible({ timeout: 15_000 })
    const href = await partner.getAttribute('href')
    expect(href).toMatch(/^(?:#\/live)?\/[a-z0-9_]+$/)
    await expect(app.locator('.rail-row[aria-current] .avatar')).toHaveCount(2)
    const shared = app.getByRole('button', { name: 'Shared Chat', exact: true })
    await shared.click()
    const list = app.getByRole('group', { name: 'Shared Chat channels' })
    await expect(list.locator('a[href="' + href + '"]')).toBeInViewport()
    await page.keyboard.press('Escape')
    await player.hover()
    await player.getByRole('button', { name: 'Switch channels', exact: true }).click()
    const choices = app.getByRole('dialog', { name: 'Switch channels' }).getByRole('button', { name: /^Switch to / })
    await expect(choices.first()).toBeVisible()
    console.log('Shared room, paired avatar and live viewpoints', await choices.count())
    await page.keyboard.press('Escape')
    await expect(app.locator('video.main-video')).toHaveCount(1)
    expect(embedRequests).toBe(0)
    return
  }
  if (kind === 'messages') {
    // Exercise one public room without posting or logging any message content.
    const chat = app.getByRole('complementary', { name: 'Stream chat' })
    const local = chat.getByLabel('Chat draft')
    const button = name => app.getByRole('button', { name, exact: true })
    if (mode === '--fkn') await expect(page.locator('[data-fkn-automatic-permission]')).toBeHidden({ timeout: 15_000 })
    const original = await video.elementHandle()
    const log = await chat.getByRole('log').elementHandle()
    await local.fill('Keep this draft local')
    await button('Over-screen chat messages').click()
    await expect(player.locator('.over-screen')).toHaveAttribute('aria-hidden', 'true')
    await expect.poll(() => player.locator('.screen-message').count(), { timeout: 30_000 }).toBeGreaterThan(0)
    await app.getByRole('link', { name: 'Browse', exact: true }).click()
    const dock = app.getByRole('complementary', { name: 'Mini player' })
    await expect(dock.locator('.over-screen')).toBeVisible()
    await expect(dock.locator('aside.chat')).toBeHidden()
    const docked = await measure()
    const initial = await dock.locator('.screen-message').elementHandles()
    await expect.poll(async () => {
      const count = await dock.locator('.screen-message:visible').count()
      return count > 0 && !(await Promise.all(initial.map(line => line.evaluate(el => el.isConnected)))).some(Boolean)
    }, { timeout: 25_000 }).toBe(true)
    await expect.poll(async () => (await measure()).seconds).toBeGreaterThan(docked.seconds)
    await button('Return to channel').click()
    expect(await log.evaluate(node => node.isConnected)).toBe(true)
    await expect(local).toHaveValue('Keep this draft local')
    console.log('New messages in the mini player, same room on return')
    if (mode !== '--fkn' && await page.evaluate(() => !!window.documentPictureInPicture)) {
      await player.hover()
      const [pip] = await Promise.all([
        page.context().waitForEvent('page', { timeout: 6000 }),
        button('Picture in picture').click(),
      ])
      try {
        const picture = pip.locator('.main-video')
        await expect(picture).toHaveJSProperty('paused', false)
        await expect(pip.locator('.over-screen')).toHaveCSS('position', 'absolute')
        const frames = () => picture.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames)
        const first = await frames()
        await expect.poll(() => pip.locator('.screen-message:visible').count(), { timeout: 25_000 }).toBeGreaterThan(0)
        await expect.poll(frames, { timeout: 8000 }).toBeGreaterThan(first + 24)
        await expect(pip.locator('.chat, [contenteditable=true], textarea')).toHaveCount(0)
        console.log('Live PiP with chat, additional frames', await frames() - first)
        await picture.hover()
        await pip.getByRole('button', { name: 'Return video to tab' }).click()
      } finally { if (!pip.isClosed()) await pip.close() }
      await expect(video).toHaveJSProperty('paused', false)
      expect(await original.evaluate(v => v.isConnected && v.ownerDocument === document)).toBe(true)
      await expect(local).toHaveValue('Keep this draft local')
    }
    const fullscreen = await player.evaluate(el => el.ownerDocument.fullscreenEnabled)
    if (fullscreen) {
      await player.hover()
      await button('Fullscreen').click()
      await button('Show fullscreen chat').click()
      await expect(player.locator('aside.chat')).toBeVisible()
      await expect(local).toHaveValue('Keep this draft local')
      await expect(player.locator('.over-screen')).toHaveCSS('pointer-events', 'none')
      await button('Exit fullscreen').click()
    }
    await expect(app.locator('.watch > aside.chat')).toBeVisible()
    await button('Over-screen chat messages').click()
    await expect(player.locator('.over-screen')).toHaveCount(0)
    await expect(local).toHaveValue('Keep this draft local')
    expect(await log.evaluate(node => node.isConnected)).toBe(true)
    expect(await original.evaluate(v => v.isConnected && !v.paused)).toBe(true)
    await expect.poll(async () => (await measure()).frames, { timeout: 10_000 }).toBeGreaterThan(start.frames + 40)
    await expect(player.locator('.idle-progress')).toBeVisible()
    expect(embedRequests).toBe(0)
    console.log('Guest chat over video, same draft and playback', { fullscreen, ...await measure() })
  } else if (kind === 'room') {
    const chat = app.getByRole('complementary', { name: 'Stream chat' })
    const feed = chat.getByRole('log', { name: 'Messages' })
    const rows = feed.locator('.chat-text')
    await expect.poll(() => rows.count(), { timeout: 30_000 }).toBeGreaterThan(1)
    const playing = await video.elementHandle()
    const before = await measure()
    const field = chat.getByLabel('Chat draft')
    // FKN's temporary permission notice covers the bottom corner of a newly opened app.
    if (mode === '--fkn') await expect(page.locator('[data-fkn-automatic-permission]')).toBeHidden({ timeout: 15_000 })
    await field.fill('/mo')
    await expect(chat.getByRole('option', { name: /\/mods/ })).toBeVisible()
    await field.press('Tab')
    await expect(field).toHaveValue('/mods ')
    await field.press('Enter')
    const mods = chat.getByRole('dialog', { name: 'Moderators' })
    await expect(mods.getByText('Recent moderators')).toBeVisible()
    await mods.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(field).toBeFocused()
    await field.fill('Keep this local draft')
    await chat.getByRole('button', { name: 'Chat settings' }).click()
    await chat.getByRole('button', { name: 'Chat rules', exact: true }).click()
    const dialog = chat.getByRole('dialog', { name: 'Chat rules' })
    await expect(dialog.locator('li, p:not([role=status])').first()).toBeVisible({ timeout: 15_000 })
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(field).toHaveValue('Keep this local draft')
    await expect(feed).toBeVisible()
    await expect(chat.locator('iframe')).toHaveCount(0)
    await expect.poll(async () => (await measure()).frames, { timeout: 12_000 }).toBeGreaterThan(before.frames + 15)
    expect(await playing.evaluate(v => v.isConnected && !v.paused)).toBe(true)
    expect(embedRequests).toBe(0)
    console.log('Native chat remained visible through /mods and rules, with', await rows.count(), 'rows and no Twitch embed')
  } else if (kind === 'ambient') {
    await (await import('./ambient.mjs')).checkAmbient(app, player, video, measure)
    expect(embedRequests).toBe(0)
  } else if (kind === 'picture') {
    await checkPicture(player, video, measure)
    expect(embedRequests).toBe(0)
  } else if (kind === 'phone') {
    const playing = await video.elementHandle()
    const bar = player.locator('.controls')
    await expect(bar).toHaveAttribute('data-quiet', 'true', { timeout: 6500 })
    await player.tap()
    await expect(bar).not.toHaveAttribute('data-quiet', 'true')
    await expect(video).toHaveJSProperty('paused', false)
    await app.getByRole('button', { name: 'Hide chat', exact: true }).tap()
    await app.getByRole('button', { name: 'Show chat', exact: true }).tap()
    await app.getByRole('link', { name: 'Browse', exact: true }).tap()
    await app.getByRole('button', { name: 'Return to channel' }).tap()
    await expect(app.getByRole('log')).toBeVisible()
    expect(await playing.evaluate(v => v.isConnected && !v.paused)).toBe(true)
    expect(await app.locator('#app').evaluate(el => el.ownerDocument.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(embedRequests).toBe(0)
    console.log('Phone search, chat, Browse and return kept one player', await measure())
  } else if (kind === 'history') {
    await checkHistory(app, measure)
    expect(embedRequests).toBe(0)
  } else if (kind === 'click') {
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
    const page = extension ? browser.pages()[0] : await browser.newPage({
      viewport: { width: 1440, height: 900 }, hasTouch: path.startsWith('phone/'),
    })
    page.setDefaultTimeout(8_000)
    let timer
    try {
      await Promise.race([check(page, path), new Promise((_, reject) => {
        const limit = path.startsWith('picture/') ? 350_000 : path.startsWith('history/') ? 180_000 : 120_000
        timer = setTimeout(() => reject(Error('Check timed out')), limit)
      })])
    } catch (error) {
      const account = path === 'sign-in' || accountFixtures.includes(path)
      // Keep the check location for a failed assertion, never a URL or response payload.
      const line = /playback\.mjs:(\d+):\d+/.exec(error.stack ?? '')?.[1]
      console.error(path.split('/')[0], error.name, account ? 'Account check failed' : 'Playback check failed', line ?? '')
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
