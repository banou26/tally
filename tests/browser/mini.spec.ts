import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serve, serveChannels } from './fixture'

const prepare = async (page: Page) => {
  await serveChannels(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/twitchdev')
  const surface = page.getByRole('region', { name: 'Tally player' })
  await expect(surface.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  return surface
}
const lookups = (page: Page) => page.evaluate(() => Reflect.get(window, 'playbackLookups'))

test('the first visible mini player control already handles the keyboard shortcut', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'channelPage', true)
    const observer = new MutationObserver(() => {
      const surface = document.querySelector<HTMLElement>('.player')
      if (!surface?.querySelector('.mini-mode')) return
      observer.disconnect()
      surface.focus()
      const event = new KeyboardEvent('keydown', { key: 'i', bubbles: true, cancelable: true })
      surface.dispatchEvent(event)
      Reflect.set(window, 'handledMini', event.defaultPrevented)
    })
    observer.observe(document, { subtree: true, childList: true })
  })
  await page.goto('/#/live/twitchdev')
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'handledMini'))).toBe(true)
  await expect(page.getByRole('button', { name: 'Return to channel' })).toBeVisible()
  await page.keyboard.press('i')
  await expect(page.getByRole('log')).toBeVisible()
  expect(await lookups(page)).toEqual(['twitchdev'])
})

test('Browse keeps scrolling keys until the mini player itself has focus', async ({ page }) => {
  const surface = await prepare(page)
  await surface.press('i')
  await expect(page.getByRole('button', { name: 'Return to channel' })).toBeVisible()
  const keys = await page.evaluate(() => ['ArrowDown', 'ArrowRight', ' '].map(key =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))))
  expect(keys).toEqual([true, true, true])
  await expect(surface.locator('.main-video')).toHaveJSProperty('paused', false)
  await surface.press('Space')
  await expect(surface.locator('.main-video')).toHaveJSProperty('paused', true)
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
  await page.keyboard.press('i')
  await expect(page.getByRole('log')).toBeVisible()
  expect(await lookups(page)).toEqual(['twitchdev'])
})

test('mini player stays on one video through Browse and restore, and closes cleanly', async ({ page }) => {
  const surface = await prepare(page)
  const video = (await surface.locator('.main-video').elementHandle())!
  await surface.getByRole('button', { name: 'Mini player' }).click()
  const restore = page.getByRole('button', { name: 'Return to channel' })
  await expect(restore).toBeVisible()
  await expect(page.getByRole('log')).toHaveCount(0)
  await expect(page.locator('main.discovery')).toBeVisible()
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect(page).toHaveURL(/#\/directory$/)
  await expect(page.getByRole('heading', { name: 'Browse' })).toBeVisible()
  await expect(page.locator('video:not([hidden])')).toHaveCount(1)
  expect(await video.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  expect(await lookups(page)).toEqual(['twitchdev'])
  await restore.click()
  await expect(page).toHaveURL(/#\/live\/twitchdev$/)
  await expect(page.getByRole('log')).toBeVisible()
  expect(await video.evaluate(v => v.isConnected)).toBe(true)
  await surface.press('i')
  await page.getByRole('button', { name: 'Close mini player' }).click()
  await expect(page.locator('video')).toHaveCount(0)
  expect(await video.evaluate(v => (v as HTMLVideoElement).paused && !v.getAttribute('src'))).toBe(true)
  await expect(page.getByRole('heading', { name: 'Browse' })).toBeVisible()
})

test('a new selection replaces the mini player, typing in chat cannot minimize playback', async ({ page }) => {
  const surface = await prepare(page)
  const old = (await surface.locator('.main-video').elementHandle())!
  const input = page.getByLabel('Chat draft')
  await input.press('i')
  await expect(input).toHaveValue('i')
  await expect(page).toHaveURL(/#\/live\/twitchdev$/)
  await surface.press('i')
  await expect(page.getByRole('button', { name: 'Close mini player' })).toBeVisible()
  await page.locator('.rail-row[href="#/live/bobross"]').click()
  await expect.poll(() => lookups(page)).toEqual(['twitchdev', 'bobross'])
  await expect(page.locator('video:not([hidden])')).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Close mini player' })).toHaveCount(0)
  expect(await old.evaluate(v => !v.isConnected)).toBe(true)
})

test('private links never enter the mini player or its browse history', async ({ page }) => {
  const surface = await prepare(page)
  const input = page.getByLabel('Channel or Twitch link')
  await input.fill('https://media.test/tiles.mp4?private=test')
  await input.press('Enter')
  await expect(page.getByRole('heading', { name: 'MP4 video' })).toBeVisible()
  await expect(surface.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  await expect(surface.getByRole('button', { name: 'Mini player' })).toHaveCount(0)
  await surface.press('i')
  await expect(page.locator('.main-video')).toHaveCount(1)
  expect(page.url()).toBe('https://tally.test/')
})

test('opening Browse carries the playing channel, but a pause or a disabled preference stops the handoff', async ({ page }) => {
  const surface = await prepare(page)
  const video = (await surface.locator('.main-video').elementHandle())!
  const browse = page.getByRole('link', { name: 'Browse', exact: true })
  const close = page.getByRole('button', { name: 'Close mini player' })
  await browse.click()
  await expect(close).toBeVisible()
  expect(await video.evaluate(el => el.isConnected && !(el as HTMLVideoElement).paused)).toBe(true)
  expect(await lookups(page)).toEqual(['twitchdev'])
  await page.goBack()
  await expect(close).toHaveCount(0)
  await expect(page.getByRole('log')).toBeVisible()
  expect(await video.evaluate(el => el.isConnected)).toBe(true)
  await surface.getByRole('button', { name: 'Pause', exact: true }).click()
  await browse.click()
  await expect(surface).toHaveCount(0)
  await page.goBack()
  await expect(surface.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'User menu' }).click()
  await page.getByRole('button', { name: 'Keep playing in Browse' }).click()
  await page.keyboard.press('Escape')
  await browse.click()
  await expect(surface).toHaveCount(0)
})

test('the restored player accepts the first theater shortcut as soon as the room returns', async ({ page }) => {
  const surface = await prepare(page)
  await surface.press('i')
  const restore = page.getByRole('button', { name: 'Return to channel' })
  await expect(restore).toBeVisible()
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const player = document.querySelector<HTMLElement>('.watch:not(.mini) .player')
      if (!player || !document.querySelector('.watch .chat')) return
      observer.disconnect()
      player.focus()
      const key = new KeyboardEvent('keydown', { code: 'KeyT', key: 't', bubbles: true, cancelable: true })
      player.dispatchEvent(key)
      Reflect.set(window, 'theaterKeyHandled', key.defaultPrevented)
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  await restore.click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'theaterKeyHandled')), { timeout: 1800 }).toBe(true)
  await expect(page.locator('.watch.theater')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.watch.theater')).toHaveCount(0)
  expect(await lookups(page)).toEqual(['twitchdev'])
})
