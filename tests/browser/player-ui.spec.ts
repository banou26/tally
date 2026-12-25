import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serve } from './fixture'

const start = async (page: Page, target = 'live/twitchdev') => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'mediaPage', true)
    let pauses = 0
    document.addEventListener('pause', () => Reflect.set(window, 'pauses', ++pauses), true)
  })
  await page.goto('/#/' + target)
  const player = page.getByRole('region', { name: 'Tally player' })
  const video = player.locator('.main-video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(5)
  return { player, video }
}

test('pointing at a recording timeline shows the time without seeking the video', async ({ page }) => {
  const { video, player } = await start(page, 'video/123')
  await player.getByRole('button', { name: 'Pause', exact: true }).click()
  const current = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  const position = player.getByLabel('Playback position')
  const rect = (await position.boundingBox())!
  await page.mouse.move(rect.x + rect.width * 0.5, rect.y + rect.height / 2)
  await expect(player.locator('.hover-time')).toHaveText(/^0:1[12]$/)
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(current, 1)
  await page.mouse.move(40, 30)
  await expect(player.locator('.hover-time')).toHaveCount(0)
})

test('dismissing player settings on the picture keeps playback going', async ({ page }) => {
  const { player, video } = await start(page)
  const button = player.getByRole('button', { name: 'Player settings', exact: true })
  await button.click()
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  const box = (await video.boundingBox())!
  const before = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  await page.mouse.click(box.x + 50, box.y + box.height / 2)
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 2300 }).toBeGreaterThan(before + 0.6)
  expect(await page.evaluate(() => Reflect.get(window, 'pauses') ?? 0)).toBe(0)
})

test('double-click enters fullscreen with a channel overlay without pausing or reloading', async ({ page }) => {
  const { player, video } = await start(page)
  if (!await page.evaluate(() => document.fullscreenEnabled)) {
    await expect(player.getByRole('button', { name: 'Fullscreen' })).toHaveCount(0)
    await expect(player.getByRole('button', { name: 'Theater mode' })).toBeVisible()
    return
  }
  await video.dblclick()
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
  await expect(player.getByRole('heading', { name: 'twitchdev' })).toBeVisible()
  await expect(video).toHaveJSProperty('paused', false)
  expect(await page.evaluate(() => Reflect.get(window, 'pauses') ?? 0)).toBe(0)
  await player.getByRole('button', { name: 'Exit fullscreen' }).click()
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false)
  await expect(page.locator('.toolbar')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
})
