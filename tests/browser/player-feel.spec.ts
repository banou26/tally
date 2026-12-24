import { expect, test } from '@playwright/test'
import { serve, stored } from './fixture'

test('VOD playback speed persists across reloads, syncs across tabs, leaves live streams at 1x, and clears defaults', async ({ context, page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'mediaPage', true)
    Reflect.set(window, 'channelPage', true)
  })
  await page.goto('/#/video/123')
  const video = page.locator('.player video')
  await expect(video).toHaveJSProperty('paused', false)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)

  const tab = await context.newPage()
  await serve(tab, 'dist')
  await tab.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await tab.goto('/#/video/123')
  await expect(tab.locator('.player video')).toHaveJSProperty('paused', false)

  await page.getByRole('button', { name: 'Player settings' }).click()
  await page.getByLabel('Playback speed', { exact: true }).selectOption('1.5')
  await expect(video).toHaveJSProperty('playbackRate', 1.5)
  await expect(tab.locator('.player video')).toHaveJSProperty('playbackRate', 1.5)

  await page.reload()
  await expect(video).toHaveJSProperty('paused', false)
  await expect(video).toHaveJSProperty('playbackRate', 1.5)

  await page.goto('/#/live/twitchdev')
  await expect(video).toHaveJSProperty('paused', false)
  await expect(video).toHaveJSProperty('playbackRate', 1)
  await page.getByRole('button', { name: 'Player settings' }).click()
  await expect(page.getByLabel('Playback speed', { exact: true })).toHaveCount(0)

  await page.goto('/#/video/123')
  await expect(video).toHaveJSProperty('paused', false)
  await expect(video).toHaveJSProperty('playbackRate', 1.5)
  await page.getByRole('button', { name: 'Player settings' }).click()
  await page.getByLabel('Playback speed', { exact: true }).selectOption('1')
  await page.keyboard.press('Escape')
  expect(await stored(page)).toEqual({ local: {}, tab: {} })
  await tab.close()
})

test('holding the video boosts to 2x speed without pausing on release, and keyboard toggles show a bezel', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await page.goto('/#/video/123')
  const player = page.getByRole('region', { name: 'Tally player' })
  const video = player.locator('video')
  await expect(video).toHaveJSProperty('paused', false)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)

  await page.getByRole('button', { name: 'Player settings' }).click()
  await page.getByLabel('Playback speed', { exact: true }).selectOption('1.25')
  await page.keyboard.press('Escape')
  await expect(video).toHaveJSProperty('playbackRate', 1.25)

  const box = (await video.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect(page.locator('.speed-boost-pill')).toHaveText('2× speed')
  await expect(video).toHaveJSProperty('playbackRate', 2)
  await page.mouse.up()

  await expect(page.locator('.speed-boost-pill')).toHaveCount(0)
  await expect(video).toHaveJSProperty('playbackRate', 1.25)
  await page.waitForTimeout(300)
  await expect(video).toHaveJSProperty('paused', false)

  await player.press('k')
  await expect(video).toHaveJSProperty('paused', true)
  await expect(page.locator('.player-bezel')).toBeVisible()
  await expect(page.locator('.player-bezel')).toHaveCount(0)

  await player.press('k')
  await expect(video).toHaveJSProperty('paused', false)
  await expect(page.locator('.player-bezel')).toBeVisible()

  await player.press('m')
  await expect(video).toHaveJSProperty('muted', true)
  await expect(page.locator('.player-bezel')).toBeVisible()
})

test('sleep timer shows a live countdown in Advanced settings and pauses playback on expiration', async ({ page }) => {
  await page.clock.install()
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await page.goto('/#/video/123')
  const video = page.locator('.player video')
  await expect(video).toHaveJSProperty('paused', false)

  await page.getByRole('button', { name: 'Player settings' }).click()
  await page.getByRole('button', { name: 'Advanced', exact: true }).click()
  await page.getByLabel('Sleep timer', { exact: true }).selectOption('15')
  await expect(page.locator('.sleep-remaining')).toContainText(/Pauses in 1[45]:/)
  await page.keyboard.press('Escape')

  // It outlives a lost connection.
  await video.evaluate((v: HTMLVideoElement) => { v.dispatchEvent(new Event('error')) })
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible()
  await page.clock.fastForward(1000)
  await expect(page.getByRole('button', { name: 'Player settings' })).toBeVisible()
  await expect(video).toHaveJSProperty('paused', false)

  await page.clock.fastForward('15:05')
  await expect(video).toHaveJSProperty('paused', true)
  await expect(page.locator('.sleep-notice')).toHaveText('Sleep timer paused playback')

  await page.getByRole('button', { name: 'Resume playback', exact: true }).click()
  await expect(video).toHaveJSProperty('paused', false)
  await expect(page.locator('.sleep-notice')).toHaveCount(0)
})
