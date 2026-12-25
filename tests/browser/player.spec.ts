import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serve } from './fixture'

const sample = (page: Page) => page.locator('.main-video').evaluate((video: HTMLVideoElement) => ({
  seconds: video.currentTime, frames: video.getVideoPlaybackQuality().totalVideoFrames,
  width: video.videoWidth, paused: video.paused, local: video.currentSrc.startsWith('blob:'),
}))

const requests = (page: Page) => page.evaluate(() =>
  (Reflect.get(window, 'mediaVisits') ?? []) as { hostname: string, pathname: string, range: string | null }[])

const start = async (page: Page) => {
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(async () => (await sample(page)).frames).toBeGreaterThan(4)
  const video = await sample(page)
  expect(video.width).toBeGreaterThan(0)
  expect(video.local).toBe(true)
  expect(video.paused).toBe(false)
  await expect(page.locator('iframe')).toHaveCount(0)
}

test('decodes HLS through FKN, including playlists, initialization and byte-range segments', async ({ page }) => {
  await serve(page, 'dist')
  const direct: string[] = []
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.name))
  // The public catalog and chat answer the browser itself. Pages and video only ever go through FKN.
  page.on('request', req => {
    const { hostname } = new URL(req.url())
    if (hostname.endsWith('twitch.tv') && hostname !== 'gql.twitch.tv' && req.resourceType() !== 'websocket') direct.push(req.url())
  })
  await page.goto('/#/video/123?t=6s')
  await start(page)
  await expect.poll(async () => (await sample(page)).seconds).toBeGreaterThanOrEqual(6)
  const log = await requests(page)
  expect(log.slice(0, 2).map(row => row.pathname)).toEqual(['/gql', '/videos/123'])
  expect(log.some(row => row.pathname.endsWith('/master.m3u8'))).toBe(true)
  expect(log.some(row => row.pathname.endsWith('/tiles.mp4') && row.range === 'bytes=0-820')).toBe(true)
  expect(log.filter(row => row.pathname.endsWith('/tiles.mp4') && row.range)).toHaveLength(
    log.filter(row => row.pathname.endsWith('/tiles.mp4')).length)
  expect(direct).toEqual([])
  await page.getByRole('button', { name: 'Pause' }).click()
  await expect.poll(async () => (await sample(page)).paused).toBe(true)
  await page.getByLabel('Playback position').fill('14')
  await expect.poll(async () => (await sample(page)).seconds).toBeCloseTo(14, 0)
  await page.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
  await expect.poll(async () => (await sample(page)).seconds).toBeCloseTo(4, 0)
  await page.getByRole('button', { name: 'Player settings' }).click()
  await page.getByLabel('Quality').selectOption('1')
  await expect(page.getByLabel('Quality')).toHaveValue('1')
  await page.getByRole('button', { name: 'Theater mode' }).click()
  await expect(page.getByRole('main')).toHaveClass(/theater/)
  await page.getByRole('button', { name: 'Mute', exact: true }).click()
  await expect(page.locator('.main-video')).toHaveJSProperty('muted', true)
  await page.getByLabel('Volume', { exact: true }).fill('0.4')
  await expect(page.locator('.main-video')).toHaveJSProperty('volume', 0.4)
  await page.getByLabel('Volume', { exact: true }).fill('0')
  await page.getByRole('region', { name: 'Tally player' }).press('m')
  await expect(page.locator('.main-video')).toHaveJSProperty('muted', false)
  await expect(page.locator('.main-video')).toHaveJSProperty('volume', 0.4)
  await page.getByRole('region', { name: 'Tally player' }).press('k')
  await expect.poll(async () => (await sample(page)).paused).toBe(false)
  expect(errors).toEqual([])
})

test('decodes a short MP4 in the native video and releases its URL when leaving', async ({ page }) => {
  await serve(page, 'dist')
  await page.goto('/#/clip/Example')
  await start(page)
  const video = await page.locator('.main-video').elementHandle()
  const hls = await page.evaluate(() => performance.getEntriesByType('resource').some(r => /assets\/hls[.-]/.test(r.name)))
  expect(hls).toBe(false)
  const log = await requests(page)
  expect(log.at(-1)?.pathname).toBe('/demo/tiles.mp4')
  await page.getByRole('link', { name: 'Tally home' }).click()
  await expect(page.locator('.main-video')).toHaveCount(0)
  await expect.poll(() => video?.evaluate(v => (v as HTMLVideoElement).paused && !v.getAttribute('src'))).toBe(true)
})

test('a large MP4 starts on partial data and supports forward and backward seeks', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'largeFile', true))
  await page.goto('/#/video/123')
  await start(page)
  // Only an iPhone has to give up playing on a television for this.
  await expect(page.locator('.main-video')).toHaveJSProperty('disableRemotePlayback', false)
  const reads = (await requests(page)).filter(item => item.pathname.endsWith('seek.mp4'))
  expect(reads.length).toBeGreaterThan(1)
  expect(reads.length).toBeLessThan(7)
  for (const read of reads) {
    const range = /^bytes=(\d+)-(\d+)$/.exec(read.range ?? '')
    expect(range).not.toBeNull()
    expect(Number(range![2]) - Number(range![1]) + 1).toBeLessThanOrEqual(512 * 1024)
  }
  for (const seconds of [59, 3, 48, 12]) {
    const before = await sample(page)
    await page.getByLabel('Playback position').fill(String(seconds))
    await expect.poll(async () => {
      const after = await sample(page)
      return after.frames > before.frames + 2 && after.seconds > seconds && after.seconds < seconds + 4
    }).toBe(true)
  }
})

test('a live playlist supports rewind and return without interrupting video or chat', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'livePlaylist', true))
  await page.goto('/#/live/twitchdev')
  await expect.poll(async () => (await sample(page)).frames).toBeGreaterThan(4)
  const before = await sample(page)
  expect(before.seconds).toBeGreaterThan(12)
  const feed = await page.getByRole('log').elementHandle()
  await page.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
  await expect.poll(async () => (await sample(page)).seconds).toBeLessThan(before.seconds - 6)
  const earlier = await sample(page)
  await page.getByRole('button', { name: 'Go live', exact: true }).click()
  await expect.poll(async () => (await sample(page)).seconds).toBeGreaterThan(earlier.seconds + 5)
  await expect.poll(async () => (await sample(page)).frames).toBeGreaterThan(earlier.frames + 3)
  expect(await feed?.evaluate(node => node.isConnected)).toBe(true)
})

test('leaving a slow watch page aborts its pending read', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'slowSource', true))
  await page.goto('/#/live/twitchdev')
  await expect.poll(async () => (await requests(page)).map(row => row.pathname)).toEqual(['/gql', '/twitchdev'])
  await page.getByRole('link', { name: 'Tally home' }).click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'readCancelled'))).toBe(true)
})

test('an unavailable VOD never embeds its HTML and accepts an explicit media link in memory', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'noSource', true))
  await page.setViewportSize({ width: 365, height: 812 })
  await page.goto('/#/video/123')
  await expect(page.getByText('No direct video available')).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  await expect(page.locator('.player-message a')).toHaveCount(0)
  await page.getByText('Open video link').click()
  const field = page.getByLabel('Direct video URL')
  await field.fill('https://video.test/player.html')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('HTTPS')
  await field.fill('https://media.test/tiles.mp4')
  await start(page)
  // When it breaks off, the same link goes on. The recording itself still has no video.
  await page.locator('.main-video').evaluate(video => { video.dispatchEvent(new Event('error')) })
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible()
  await expect.poll(async () => (await sample(page)).width).toBeGreaterThan(0)
  await expect(page.locator('.player-message')).toHaveCount(0)
  expect(page.url()).toBe('https://tally.test/#/video/123')
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(365)
})

test('Retry refreshes an expired published address and uses the new media without another click', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'refuseVideo', true))
  await page.goto('/#/video/123?t=6s')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.getByText('Couldn’t load video')).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  const failed = await requests(page)
  expect(failed.filter(entry => entry.pathname === '/videos/123')).toHaveLength(1)
  await page.evaluate(() => {
    Reflect.set(window, 'refuseVideo', false)
    Reflect.set(window, 'published', { markup: '<video src="https://vod-secure.twitch.tv/replacement/tiles.mp4"></video>' })
  })
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect.poll(async () => (await sample(page)).frames).toBeGreaterThan(4)
  expect((await sample(page)).seconds).toBeGreaterThanOrEqual(6)
  expect((await requests(page)).slice(failed.length).map(row => row.pathname)).toEqual(['/gql', '/videos/123', '/replacement/tiles.mp4'])
  await expect(page.locator('.main-video')).toHaveCount(1)
})

test('Retry for a supplied video uses that link alone and never calls a public watch page', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'refuseVideo', true))
  await page.goto('/')
  const input = page.getByLabel('Channel or Twitch link')
  await input.fill('https://media.test/tiles.mp4')
  await input.press('Enter')
  await expect(page.getByText('Couldn’t load video')).toBeVisible()
  await page.evaluate(() => Reflect.set(window, 'refuseVideo', false))
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect.poll(async () => (await sample(page)).frames).toBeGreaterThan(4)
  expect((await requests(page)).map(row => row.pathname)).toEqual(['/tiles.mp4', '/tiles.mp4'])
})

test('leaving an HLS stream cancels an unfinished segment, without interrupting the next target', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'slowPart', true))
  await page.goto('/#/video/123')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(async () => (await requests(page)).some(row => row.range)).toBe(true)
  await page.evaluate(() => Reflect.set(window, 'slowPart', false))
  await page.getByLabel('Channel or Twitch link').fill('clips.twitch.tv/Example')
  await page.getByLabel('Channel or Twitch link').press('Enter')
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'partCancelled'))).toBe(true)
  await start(page)
})

test('structured video data is inert, poster requests precede playback, and auxiliary links are ignored', async ({ page }) => {
  await serve(page)
  const extra: string[] = []
  page.on('request', req => {
    if (new URL(req.url()).hostname === 'unrelated.test') extra.push(req.resourceType())
  })
  await page.addInitScript(() => Reflect.set(window, 'structured', true))
  await page.goto('/#/video/123')
  await expect(page.locator('.main-video')).toHaveAttribute('poster', /^blob:/)
  expect((await requests(page)).map(row => row.pathname)).toEqual(['/gql', '/videos/123', '/cover.png'])
  expect(extra).toEqual([])
  await start(page)
  await expect(page.locator('.main-video')).not.toHaveAttribute('poster', /^blob:/)
  expect(extra).toEqual([])
})

test('the picture that waits for Play does not stay on the next page', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'structured', true))
  await page.goto('/#/video/123')
  await expect(page.locator('.main-video')).toHaveAttribute('poster', /^blob:/)
  await page.evaluate(() => { location.hash = '#/live/studio' })
  await expect(page.locator('.main-video')).not.toHaveAttribute('poster')
})

test('the last picture of a channel does not wait on the next one', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await page.goto('/#/live/lake')
  await expect.poll(() => page.locator('.main-video').evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(4)
  await page.route('**/fixture/tiles.m3u8', () => {})
  await page.evaluate(() => { location.hash = '#/live/studio' })
  await expect(page.locator('.player').getByText('Loading video')).toBeAttached()
  await expect(page.locator('.handoff-frame')).toBeHidden()
})
