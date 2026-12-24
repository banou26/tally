import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { serve, serveChannels } from './fixture'

const media = readFileSync('tests/fixtures/media/tiles.m3u8', 'utf8')
const [header, ...segments] = media.replace('#EXT-X-ENDLIST', '').split(/(?=#EXTINF:)/)

// Keep the original MP4 timestamps and byte ranges while the server retires two-second segments.
const playlist = (first: number, ended = false) =>
  header!.replace('SEQUENCE:0', 'SEQUENCE:' + first) + segments.slice(first, first + 6).join('') + (ended ? '#EXT-X-ENDLIST\n' : '')

for (const moving of [true, false]) {
  test('an exhausted live playlist refreshes once and ' + (moving ? 'resumes on new media' : 'offers Retry without looping old video'), async ({ page }) => {
    await page.clock.install()
    await serve(page, 'dist')
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.name))
    await page.addInitScript(() => {
      Reflect.set(window, 'channelPage', true)
      Reflect.set(window, 'starts', 0)
      document.addEventListener('play', event => {
        if (event.target instanceof HTMLVideoElement) Reflect.set(window, 'starts', Reflect.get(window, 'starts') + 1)
      }, true)
    })
    let fresh = false
    const lookups = () => page.evaluate(() => Reflect.get(window, 'playbackLookups') as string[])
    await page.route('**/fixture/tiles.m3u8', async route => {
      if (moving && (await lookups()).length > 1) fresh = true
      await route.fulfill({ body: playlist(fresh ? 6 : 0) })
    })
    await page.goto('/#/live/twitchdev')
    const video = page.locator('.player video')
    const chat = await page.getByRole('log').elementHandle()
    const loaded = () => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.paused && v.currentTime > 0)
    await expect.poll(loaded).toBe(true)
    // The list ends at 12 seconds. It is read once a second, and has to stand still for a while.
    await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 11.6 })
    await expect.poll(async () => {
      await page.clock.runFor(1000)
      return lookups()
    }, { timeout: 13_000, intervals: [50] }).toEqual(['twitchdev', 'twitchdev'])
    if (!moving) {
      const retry = page.getByRole('button', { name: 'Retry', exact: true })
      await expect(retry).toBeVisible()
      await expect(page.locator('.player-message')).toContainText('Stream stopped updating')
      await expect(page.getByRole('button', { name: 'Open video link' })).toHaveCount(0)
      expect(await page.evaluate(() => Reflect.get(window, 'starts'))).toBe(1)
      fresh = true
      await retry.click()
    }
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'starts'))).toBe(2)
    await expect.poll(loaded).toBe(true)
    await expect(page.locator('.edge')).toBeVisible()
    await expect(page.locator('.player-message, .buffering, iframe')).toHaveCount(0)
    expect((await lookups()).length).toBe(moving ? 2 : 3)
    expect(await chat?.evaluate(node => node.isConnected)).toBe(true)
    expect(errors).toEqual([])
  })
}

test('switching away from a frozen channel cancels its pending automatic recovery', async ({ page }) => {
  await page.clock.install()
  await serveChannels(page)
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/twitchdev')
  await expect(page.locator('.edge')).toBeVisible()
  await page.evaluate(() => Reflect.set(window, 'waitingChannel', 'twitchdev'))
  const lookups = () => page.evaluate(() => Reflect.get(window, 'playbackLookups'))
  const video = page.locator('.player video')
  // hls.js picks its own place once the first data is in.
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.paused && v.currentTime > 0)).toBe(true)
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 23.6 })
  await expect.poll(async () => {
    await page.clock.runFor(1000)
    return lookups()
  }, { timeout: 13_000, intervals: [50] }).toEqual(['twitchdev', 'twitchdev'])
  await page.locator('.rail-row[href="/bobross"]').click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'lookupCancelled'))).toBe(true)
  await expect(page.locator('.edge')).toBeVisible()
  await expect(video).toHaveJSProperty('paused', false)
  expect(await lookups()).toEqual(['twitchdev', 'twitchdev', 'bobross'])
})

test('a paused live stream can hold its frame through many identical playlist refreshes', async ({ page }) => {
  await page.clock.install()
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  let reads = 0
  await page.route('**/fixture/tiles.m3u8', route => {
    reads++
    return route.fulfill({ body: playlist(0) })
  })
  await page.goto('/#/live/twitchdev')
  const player = page.locator('.player video')
  await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  const before = await player.evaluate((v: HTMLVideoElement) => v.currentTime)
  await expect.poll(async () => {
    await page.clock.runFor(1000)
    return reads
  }, { timeout: 14_000, intervals: [50] }).toBeGreaterThan(8)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
  await expect(player).toHaveJSProperty('paused', true)
  expect(await player.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(before, 1)
})

test('a pause across playlist updates allows going live, then the final window becomes a recording', async ({ page }) => {
  await serve(page)
  let list = playlist(0)
  await page.route('**/fixture/tiles.m3u8', route => route.fulfill({ body: list }))
  await page.goto('/#/live/twitchdev', { waitUntil: 'domcontentloaded' })
  const video = page.locator('.player video')
  const sample = () => video.evaluate((v: HTMLVideoElement) => ({
    time: v.currentTime, paused: v.paused, frames: v.getVideoPlaybackQuality().totalVideoFrames,
  }))
  const position = page.getByLabel('Playback position')
  await expect.poll(async () => (await sample()).frames).toBeGreaterThan(4)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  // Put the playhead on a segment that the next playlist will retire.
  await page.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 2 && v.currentTime < 8)).toBe(true)
  const paused = await sample()
  expect(paused.paused).toBe(true)
  await video.evaluate(v => {
    Reflect.set(window, 'movedWhilePaused', false)
    v.addEventListener('seeking', () => Reflect.set(window, 'movedWhilePaused', true), { once: true })
  })

  list = playlist(4)
  await expect.poll(async () => Number(await position.getAttribute('min'))).toBeGreaterThanOrEqual(8)
  await expect(page.getByRole('button', { name: 'Rewind up to 10 seconds' })).toBeDisabled()
  expect(await sample()).toMatchObject({ paused: true, time: expect.closeTo(paused.time, 1) })
  expect(await page.evaluate(() => Reflect.get(window, 'movedWhilePaused'))).toBe(false)
  await page.getByRole('button', { name: 'Go live', exact: true }).click()
  await expect.poll(async () => {
    const current = await sample()
    return !current.paused && current.time > 13 && current.frames > paused.frames + 5
  }).toBe(true)

  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  list = playlist(6, true)
  await expect(page.locator('.playtime')).toContainText('/ 0:12')
  await expect(page.locator('.edge')).toHaveCount(0)
  expect((await sample()).paused).toBe(true)
  await page.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
  await expect.poll(async () => (await sample()).time).toBeCloseTo(12, 0)
})

test('rewind stops after an HLS gap even when the browser advertises a continuous timeline', async ({ page }) => {
  await serve(page)
  const parts = [...segments]
  parts[4] = '#EXT-X-GAP\n' + parts[4]
  await page.route('**/fixture/tiles.m3u8', route => route.fulfill({ body: header + parts.join('') }))
  await page.goto('/#/live/twitchdev', { waitUntil: 'domcontentloaded' })
  const video = page.locator('.player video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(4)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.currentTime > 10 && v.currentTime < 11)).toBe(true)
})

test('Play after a long pause rejoins the earliest continuous part instead of stalling in a gap', async ({ page }) => {
  await serve(page)
  let list = playlist(0)
  await page.route('**/fixture/tiles.m3u8', route => route.fulfill({ body: list }))
  await page.goto('/#/live/twitchdev')
  const video = page.locator('.player video')
  const sample = () => video.evaluate((v: HTMLVideoElement) => ({
    time: v.currentTime, frames: v.getVideoPlaybackQuality().totalVideoFrames, ready: v.readyState,
    end: v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0,
  }))
  const play = page.getByRole('button', { name: 'Play', exact: true })
  await expect.poll(async () => (await sample()).frames).toBeGreaterThan(4)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  const held = await sample()
  const min = async () => Number(await page.getByLabel('Playback position').getAttribute('min'))
  list = playlist(5)
  // The first update can still overlap the held buffer. The live point moves even when the minimum stays put.
  await expect.poll(async () => Number(await page.getByLabel('Playback position').getAttribute('max'))).toBeGreaterThan(15)
  list = playlist(8)
  await expect.poll(min).toBeGreaterThanOrEqual(16)
  expect((await sample()).end).toBeLessThan(await min())
  expect((await sample()).time).toBeCloseTo(held.time, 1)
  await play.click()
  await expect.poll(async () => {
    const current = await sample()
    return current.ready >= 2 && current.time > 16 && current.time < 18 && current.frames > held.frames + 3
  }, { timeout: 1900 }).toBe(true)
})
