import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { serve } from './fixture'

const media = 'tests/fixtures/media/rolling'
const raw = readFileSync(media + '/tiles.m3u8', 'utf8')
const [header, ...segments] = raw.replace('#EXT-X-ENDLIST', '').split(/(?=#EXTINF:)/)
const list = (first: number) =>
  header!.replace('SEQUENCE:0', 'SEQUENCE:' + first) + segments.slice(first, first + 15).join('')

test('rewind uses retained video beyond a moving playlist and keeps loading new media', async ({ page }) => {
  test.setTimeout(45_000)
  await serve(page, 'dist', false, media)
  await page.addInitScript(() => {
    Reflect.set(window, 'channelPage', true)
    Reflect.set(window, 'liveQualities', true)
  })
  let first = 0
  await page.route('**/fixture/tiles.m3u8', route => route.fulfill({ body: list(first) }))
  const reads = () => page.evaluate(() => Reflect.get(window, 'mediaVisits')
    .filter((visit: { range: string | null }) => visit.range && !visit.range.startsWith('bytes=0-'))
    .map((visit: { pathname: string, range: string }) => visit.pathname + visit.range) as string[])
  await page.goto('/#/live/twitchdev')
  const player = page.getByRole('region', { name: 'Tally player' })
  const video = player.locator('.main-video')
  const position = page.getByLabel('Playback position')
  const chat = await page.getByRole('log').elementHandle()
  const sample = () => video.evaluate((v: HTMLVideoElement) => ({
    time: v.currentTime, ready: v.readyState, paused: v.paused, moving: !v.paused && !v.seeking && v.readyState >= 2,
    frames: v.getVideoPlaybackQuality().totalVideoFrames, end: v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0,
  }))
  const filled = () => expect.poll(async () => (await sample()).end).toBeGreaterThan(first + 14.8)
  const goLive = async () => {
    await player.hover({ position: { x: 15, y: 75 } })
    await player.getByRole('button', { name: 'Go live', exact: true }).click()
    await expect.poll(async () => {
      const state = await sample()
      return state.moving && state.time > first + 10
    }).toBe(true)
  }
  await filled()
  // Keep contiguous media while the server retires the first 64 seconds.
  for (let step = 8; step <= 64; step += 8) {
    first = step
    await filled()
    await goLive()
  }
  await player.getByRole('button', { name: 'Pause', exact: true }).click()
  const live = await sample()
  // The live edge keeps advancing while paused. Read both bounds from the same render.
  const { oldest, edge } = await position.evaluate((input: HTMLInputElement) => ({
    oldest: Number(input.min), edge: Number(input.max),
  }))
  expect(oldest).toBeGreaterThanOrEqual(edge - 60.01)
  expect(live.time - oldest).toBeGreaterThan(50)
  const before = await reads()
  for (let i = 1; i <= 4; i++) {
    await player.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
    await expect.poll(async () => {
      const s = await sample()
      return s.paused && s.ready >= 2 && Math.abs(live.time - 10 * i - s.time) < 0.3
    }).toBe(true)
  }
  expect(await reads()).toEqual(before)
  const held = await sample()
  await player.getByRole('button', { name: 'Play', exact: true }).click()
  first = 72
  await filled()
  await expect.poll(async () => (await sample()).frames).toBeGreaterThan(held.frames + 6)
  const earlier = await sample()
  expect(earlier.moving).toBe(true)
  expect(earlier.time).toBeLessThan(first)
  expect(earlier.time).toBeGreaterThan(held.time)
  // Switching quality must not flush the only copy of the part that has left the playlist.
  await player.hover({ position: { x: 35, y: 78 } })
  await player.getByRole('button', { name: 'Player settings' }).click()
  const quality = player.getByLabel('Quality')
  const next = (await quality.locator('option').first().textContent())?.includes('216p') ? '0' : '1'
  const variant = next === '0' ? '/live/tiles.m3u8' : '/live/second.m3u8'
  const calls = () => page.evaluate(path => Reflect.get(window, 'mediaVisits').filter(
    (request: { pathname: string }) => request.pathname === path,
  ).length, variant)
  const count = await calls()
  await quality.selectOption(next)
  await page.keyboard.press('Escape')
  first = 80
  await expect.poll(calls).toBeGreaterThan(count)
  await filled()
  const continuous = await video.evaluate((v: HTMLVideoElement) => Array.from({ length: v.buffered.length }, (_, i) =>
    [v.buffered.start(i), v.buffered.end(i)]))
  expect(continuous).toHaveLength(1)
  await expect.poll(async () => (await sample()).frames).toBeGreaterThan(earlier.frames + 12)
  expect((await sample()).time).toBeLessThan(64)
  await goLive()
  const requests = await reads()
  expect(requests.filter((range, i) => requests.indexOf(range) !== i)).toEqual([])
  expect(await chat?.evaluate(node => node.isConnected)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
})

test('a hole between two commercials does not keep the player from reading on behind it', async ({ page }) => {
  await serve(page, 'dist', false, media)
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  let first = 0
  // The picture of a commercial can end a few frames before the next one starts.
  const parts = segments.map((segment, i) =>
    i === 21 ? segment.replace('1.000000', '1.150000') : i === 22 ? '#EXT-X-DISCONTINUITY\n' + segment : segment)
  await page.route('**/fixture/tiles.m3u8', route => route.fulfill({
    body: header!.replace('SEQUENCE:0', 'SEQUENCE:' + first) + parts.slice(first, first + 15).join(''),
  }))
  await page.goto('/#/live/twitchdev')
  const video = page.locator('.player .main-video')
  const buffered = () => video.evaluate((v: HTMLVideoElement) => Array.from({ length: v.buffered.length }, (_, i) =>
    [v.buffered.start(i), v.buffered.end(i)] as const))
  await expect.poll(async () => (await buffered()).at(-1)?.[1]).toBeGreaterThan(14.8)
  first = 8
  await expect.poll(async () => (await buffered()).length).toBe(2)
  first = 16
  await expect.poll(async () => (await buffered()).at(-1)?.[1]).toBeGreaterThan(30.8)
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(22)
})

test('a recording with such a hole near its end still ends', async ({ page }) => {
  await serve(page, 'dist', false, media)
  const parts = segments.map((segment, i) =>
    i === 93 ? segment.replace('1.000000', '1.150000') : i === 94 ? '#EXT-X-DISCONTINUITY\n' + segment : segment)
  await page.route('**/fixture/tiles.m3u8', route => route.fulfill({ body: header! + parts.join('') + '#EXT-X-ENDLIST\n' }))
  await page.goto('/#/video/123?t=91s')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.locator('.player .main-video')).toHaveJSProperty('ended', true, { timeout: 12_000 })
})
