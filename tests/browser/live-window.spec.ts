import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { serve } from './fixture'

const media = readFileSync('tests/fixtures/media/tiles.m3u8', 'utf8')
const [header, ...segments] = media.replace('#EXT-X-ENDLIST', '').split(/(?=#EXTINF:)/)

// Keep the original MP4 timestamps and byte ranges while the server retires two-second segments.
const playlist = (first: number, ended = false) =>
  header!.replace('SEQUENCE:0', 'SEQUENCE:' + first) + segments.slice(first, first + 6).join('') + (ended ? '#EXT-X-ENDLIST\n' : '')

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
  await page.getByRole('button', { name: 'Play', exact: true }).click()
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
  await page.getByRole('button', { name: 'Play', exact: true }).click()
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
  await play.click()
  await expect.poll(async () => (await sample()).frames).toBeGreaterThan(4)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  const held = await sample()
  const min = async () => Number(await page.getByLabel('Playback position').getAttribute('min'))
  list = playlist(5)
  await expect.poll(min).toBeGreaterThanOrEqual(10)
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
