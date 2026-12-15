import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { serve } from './fixture'

const directory = 'tests/fixtures/media/rolling'
const [header, ...parts] = readFileSync(directory + '/tiles.m3u8', 'utf8').replace('#EXT-X-ENDLIST', '').split(/(?=#EXTINF:)/)
const stream = async (page: Page, slow = false) => {
  await serve(page, 'dist', false, directory)
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  let start = 0
  let end = false
  await page.route('**/fixture/tiles.m3u8', route => {
    start ||= Date.now()
    const first = Math.round((Date.now() - start) / 1000)
    return route.fulfill({ body: header!.replace('SEQUENCE:0', 'SEQUENCE:' + first) +
      parts.slice(first, first + 15).join('') + (end ? '#EXT-X-ENDLIST\n' : '') })
  })
  const release = Promise.withResolvers<void>()
  if (slow) {
    page.once('close', () => release.resolve())
    const offset = parts[15]!.match(/BYTERANGE:\d+@(\d+)/)![1]
    await page.route('**/fixture/tiles.mp4', async route => {
      if (route.request().headers().range?.startsWith('bytes=' + offset + '-')) {
        await release.promise
      }
      return route.fallback()
    })
  }
  await page.goto('/#/live/twitchdev')
  const video = page.locator('.main-video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(11)
  const finish = async () => {
    await page.evaluate(() => Reflect.set(window, 'broadcastEnded', true))
    end = true
  }
  return { video, finish, release: release.resolve }
}

test('a short buffer underrun recovers near live without skipping or changing the saved playback speed', async ({ page }) => {
  test.setTimeout(55_000)
  const { video, release } = await stream(page, true)
  try {
    // WebKit can hold the last decoded frame without dispatching waiting.
    const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
    await expect.poll(time, { intervals: [80], timeout: 6500 }).toBeGreaterThan(14.8)
    await page.waitForTimeout(450)
    const stopped = await time()
    await page.waitForTimeout(900)
    expect(await time()).toBeCloseTo(stopped, 2)
    await expect(video).toHaveJSProperty('paused', false)
    await expect(video).toHaveJSProperty('playbackRate', 1)
  } finally { release() }
  const rate = () => video.evaluate((v: HTMLVideoElement) => v.playbackRate)
  await expect.poll(rate, { timeout: 5000 }).toBeCloseTo(1.05, 4)
  const initial = await video.evaluate((v: HTMLVideoElement) => {
    v.addEventListener('seeking', () => Reflect.set(window, 'jumped', true))
    return v.currentTime
  })
  await expect.poll(rate, { timeout: 40_000 }).toBe(1)
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(initial + 2)
  expect(await page.evaluate(() => Reflect.has(window, 'jumped'))).toBe(false)
  expect(await page.evaluate(() => localStorage.getItem('tally.prefs'))).toBeNull()
  await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
})

test('catch-up yields to a pause, a rewind, Go live and the end of the broadcast', async ({ page }) => {
  const { video, finish } = await stream(page)
  const rate = () => video.evaluate((v: HTMLVideoElement) => v.playbackRate)
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime -= 2 })
  await expect.poll(rate).toBeCloseTo(1.05, 4)
  await video.evaluate((v: HTMLVideoElement) => v.pause())
  await expect.poll(rate).toBe(1)
  await video.evaluate((v: HTMLVideoElement) => v.play())
  await expect.poll(rate).toBeCloseTo(1.05, 4)
  await page.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
  await expect.poll(rate).toBe(1)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 3)).toBe(true)
  expect(await rate()).toBe(1)
  await page.getByRole('button', { name: 'Go live', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime -= 2 })
  await expect.poll(rate).toBeCloseTo(1.05, 4)
  await finish()
  await expect(page.locator('button.edge')).toHaveCount(0)
  await expect.poll(rate).toBe(1)
})
