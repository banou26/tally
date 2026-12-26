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
  let still = 0
  let served = 0
  await page.route('**/fixture/tiles.m3u8', route => {
    start ||= Date.now()
    served = still || Date.now()
    const first = Math.round((served - start) / 1000)
    return route.fulfill({ body: header!.replace('SEQUENCE:0', 'SEQUENCE:' + first) +
      parts.slice(first, first + 15).join('') + (end ? '#EXT-X-ENDLIST\n' : '') })
  })
  const release = Promise.withResolvers<void>()
  let held = false
  if (slow) {
    page.once('close', () => release.resolve())
    const offset = parts[15]!.match(/BYTERANGE:\d+@(\d+)/)![1]
    await page.route('**/fixture/tiles.mp4', async route => {
      if (route.request().headers().range?.startsWith('bytes=' + offset + '-')) {
        held = true
        await release.promise
      }
      return route.fallback()
    })
  }
  await page.goto('/#/live/twitchdev')
  const video = page.locator('.main-video')
  // The list begins with the first question for it, so a slow start costs nothing.
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 }).toBeGreaterThan(11)
  const finish = async () => {
    await page.evaluate(() => Reflect.set(window, 'broadcastEnded', true))
    end = true
  }
  /** The list stands still, or goes on where it stood. The player asks again once it has the last one, so then it knows no other. */
  const hold = async (on: boolean) => {
    if (on) {
      still = served
      await page.waitForRequest('**/fixture/tiles.m3u8')
    } else {
      start += Date.now() - still
      still = 0
    }
  }
  return { video, finish, hold, held: () => held, release: release.resolve }
}

test('a short buffer underrun recovers near live without skipping or changing the saved playback speed', async ({ page }) => {
  test.setTimeout(95_000)
  const { video, held, release } = await stream(page, true)
  try {
    // The 12 fps fixture can stall before 14.8s without dispatching waiting.
    // Check the withheld request and the last half second of buffered media.
    const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
    await expect.poll(() => held() && video.evaluate((v: HTMLVideoElement) => {
      if (!v.buffered.length) return false
      const end = v.buffered.end(v.buffered.length - 1)
      return end >= 14.8 && v.currentTime >= end - 0.5 && v.currentTime <= end
    }), { intervals: [80], timeout: 6500 }).toBe(true)
    await page.waitForTimeout(450)
    const stopped = await time()
    // Every tenth of a second here takes two more below, at 1.05 times the speed.
    await page.waitForTimeout(500)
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
  // Each second behind takes twenty to win back.
  await expect.poll(rate, { timeout: 75_000 }).toBe(1)
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(initial + 2)
  expect(await page.evaluate(() => Reflect.has(window, 'jumped'))).toBe(false)
  expect(await page.evaluate(() => localStorage.getItem('tally.prefs'))).toBeNull()
  await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
})

test('a hiccup of more than five seconds is made up for too, and a step back ends that', async ({ page }) => {
  const { video, hold, held, release } = await stream(page, true)
  const rate = () => video.evaluate((v: HTMLVideoElement) => v.playbackRate)
  const late = () => page.getByRole('slider', { name: 'Playback position' }).evaluate((bar: HTMLInputElement) => Number(bar.max) - bar.valueAsNumber)
  try {
    await expect.poll(held, { timeout: 10_000 }).toBe(true)
    await expect.poll(late, { timeout: 15_000 }).toBeGreaterThan(7)
    expect(await rate()).toBe(1)
    // A list that goes on would soon leave the place behind, and the player with it.
    await hold(true)
  } finally { release() }
  await expect.poll(rate, { timeout: 5000 }).toBeCloseTo(1.05, 4)
  expect(await late()).toBeGreaterThan(5)
  await expect(page.getByRole('button', { name: 'Go live', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 3)).toBe(true)
  await page.waitForTimeout(1000)
  expect(await rate()).toBe(1)
})

test('a stream that jumps ahead to end a wait stays live, and one the viewer moves back does not', async ({ page }) => {
  const { video, hold, release } = await stream(page, true)
  const bar = page.getByRole('slider', { name: 'Playback position' })
  const late = () => video.evaluate((v: HTMLVideoElement) =>
    Number(v.parentElement!.querySelector<HTMLInputElement>('[aria-label="Playback position"]')!.max) - v.currentTime)
  const staysLive = async () => {
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
    await expect(page.locator('.room-sync')).toHaveCount(0)
  }
  try {
    await expect.poll(late, { timeout: 15_000 }).toBeGreaterThan(2)
    await hold(true)
    // hls.js does so itself where the picture waits.
    await video.evaluate((v: HTMLVideoElement) => new Promise<void>(done => {
      v.addEventListener('seeking', () => done(), { once: true })
      v.currentTime += .2
    }))
    expect(await late()).toBeGreaterThan(1.2)
    await staysLive()
  } finally { release() }
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 3)).toBe(true)
  await staysLive()
  await hold(false)
  await video.hover()
  const { x, y, width, height } = (await bar.boundingBox())!
  const seconds = await bar.evaluate((bar: HTMLInputElement) => Number(bar.max) - Number(bar.min))
  await page.mouse.click(x + width * (1 - 4.5 / seconds), y + height / 2)
  await expect(page.getByRole('button', { name: 'Go live', exact: true })).toBeVisible()
  await expect(page.locator('.room-sync')).toBeVisible()
  expect(await late()).toBeLessThan(5)
})

test('catch-up yields to a pause, a rewind, Go live and the end of the broadcast', async ({ page }) => {
  const { video, finish, hold } = await stream(page)
  const rate = () => video.evaluate((v: HTMLVideoElement) => v.playbackRate)
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime -= 2 })
  await expect.poll(rate).toBeCloseTo(1.05, 4)
  await video.evaluate((v: HTMLVideoElement) => v.pause())
  await expect.poll(rate).toBe(1)
  await video.evaluate((v: HTMLVideoElement) => v.play())
  await expect.poll(rate).toBeCloseTo(1.05, 4)
  // A list that goes on would soon leave the place behind, and the player with it.
  await hold(true)
  await page.getByRole('button', { name: 'Rewind up to 10 seconds' }).click()
  await expect.poll(rate).toBe(1)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 3)).toBe(true)
  expect(await rate()).toBe(1)
  await page.getByRole('button', { name: 'Go live', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
  await hold(false)
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime -= 2 })
  await expect.poll(rate).toBeCloseTo(1.05, 4)
  await finish()
  await expect(page.locator('button.edge')).toHaveCount(0)
  await expect.poll(rate).toBe(1)
})
