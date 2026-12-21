import { expect, test } from '@playwright/test'
import { serve } from './fixture'

test('keyboard shortcuts seek with J/L, jump 0-9 on VODs only, and toggle captions with C', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'tracks', true))
  await page.goto('/#/video/123')
  await page.getByRole('button', { name: 'Play', exact: true }).click()

  const player = page.getByRole('region', { name: 'Tally player' })
  const video = player.locator('video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration)).toBeGreaterThan(20)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.textTracks.length)).toBeGreaterThan(0)

  await player.press('5')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(10)

  await player.press('j')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(6)

  await player.press('l')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(10)

  await player.press('0')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(3)

  const captionsShowing = () => video.evaluate((v: HTMLVideoElement) =>
    Array.from(v.textTracks).some(track => (track.kind === 'subtitles' || track.kind === 'captions') && track.mode === 'showing'))
  await player.press('c')
  await expect.poll(captionsShowing).toBe(true)
  await player.press('c')
  await expect.poll(captionsShowing).toBe(false)

  await page.getByRole('button', { name: 'User menu' }).click()
  await page.getByRole('button', { name: 'Keyboard shortcuts' }).click()
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(shortcuts.locator('.shortcut').filter({ hasText: 'J or L' })).toContainText('Seek 10 seconds')
  await expect(shortcuts.locator('.shortcut').filter({ hasText: '← or →' })).toContainText('Seek 15 seconds in recordings')
  await expect(shortcuts).toContainText('Jump to percent in video')
  await expect(shortcuts).toContainText('Captions')
  await page.keyboard.press('Escape')

  await page.evaluate(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/twitchdev')
  await expect(video).toHaveJSProperty('paused', false)
  const beforeLive = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  await player.press('5')
  await expect(video).toHaveJSProperty('paused', false)
  expect(await video.evaluate((v: HTMLVideoElement, start: number) => Number.isFinite(v.currentTime) && v.currentTime >= start, beforeLive)).toBe(true)
})

test('Media Session exposes metadata on public Twitch targets and clears it for direct links', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await page.evaluate(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/twitchdev')
  const video = page.locator('.player video')
  await expect(video).toHaveJSProperty('paused', false)
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.title ?? null)).toBe('twitchdev')

  const field = page.getByRole('combobox', { name: /Channel or Twitch link/ })
  await field.fill('https://media.test/tiles.mp4?token=private')
  await field.press('Enter')
  await expect(page.getByRole('heading', { name: 'MP4 video' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata)).toBeNull()
})

test.describe('touch double-tap seek', () => {
  test.use({ hasTouch: true })
  test('double-tapping the left or right edge seeks +/-10s without pausing playback', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 820 })
    await serve(page, 'dist')
    await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    await page.goto('/#/video/123')
    const video = page.locator('.player video')
    await expect(video).toHaveJSProperty('paused', false)
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
    await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 12 })

    const box = (await video.boundingBox())!
    const tapSide = async (ratio: number) => {
      const x = Math.round(box.x + box.width * ratio)
      const y = Math.round(box.y + box.height * 0.5)
      await page.touchscreen.tap(x, y)
      await page.touchscreen.tap(x, y)
    }

    await tapSide(0.15)
    await expect(page.locator('.seek-indicator.left')).toHaveText('-10s')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(5)
    await expect(video).toHaveJSProperty('paused', false)

    await tapSide(0.85)
    await expect(page.locator('.seek-indicator.right')).toHaveText('+10s')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(10)
    await expect(video).toHaveJSProperty('paused', false)
  })
})
