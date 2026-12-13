import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serve } from './fixture'

const settings = (page: Page) => page.getByRole('button', { name: 'Player settings' })
const layer = (page: Page) => page.locator('canvas.ambient-layer')
const mode = (page: Page) => page.getByLabel('Ambient mode', { exact: true })
const video = (page: Page) => page.locator('.player video')
const reads = (page: Page) => page.evaluate(() => Reflect.get(window, 'ambientReads') as number)
const frames = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames)

test.beforeEach(async ({ page }) => {
  await serve(page, 'dist')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.addInitScript(() => {
    Reflect.set(window, 'mediaPage', true)
    Reflect.set(window, 'ambientReads', 0)
    const draw = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (...args: unknown[]) {
      if (this.canvas.classList.contains('ambient-layer') && args[0] instanceof HTMLVideoElement) {
        Reflect.set(window, 'ambientReads', Reflect.get(window, 'ambientReads') + 1)
      }
      return Reflect.apply(draw, this, args)
    }
  })
  // Start inside the recording. The first fragment begins after zero and can trigger
  // a separate startup seek. Check the playback clock before measuring canvas reads.
  await page.goto('/#/video/123?t=2s')
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(2.35)
  await expect.poll(() => frames(page)).toBeGreaterThan(4)
  await settings(page).click()
})

test('ambient light samples the current player only by request and keeps choices in this tab', async ({ page }) => {
  const original = await video(page).elementHandle()
  await expect(mode(page)).not.toBeChecked()
  await expect(layer(page)).toHaveCount(0)
  expect(await reads(page)).toBe(0)
  await mode(page).check()
  await expect.poll(() => reads(page)).toBeGreaterThan(1)
  await expect(layer(page)).toBeVisible()
  await expect(layer(page)).toHaveCSS('pointer-events', 'none')
  await expect(layer(page)).toHaveAttribute('aria-hidden', 'true')
  expect(await layer(page).evaluate((c: HTMLCanvasElement) => {
    const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
    return c.width * c.height <= 64 * 36 && data.some((value, index) => index % 4 !== 3 && value > 0)
  })).toBe(true)
  await page.getByLabel('Ambient area').selectOption('full-page')
  await page.getByLabel('Ambient color').selectOption('vivid')
  await page.getByLabel('Ambient spread').fill('165')
  await expect(page.getByLabel('Ambient spread')).toHaveAttribute('aria-valuetext', '165%')
  await expect.poll(() => layer(page).evaluate((c: HTMLCanvasElement) =>
    c.getContext('2d')!.getImageData(0, 0, 1, 1).data[3])).toBeGreaterThan(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(await original?.evaluate(v => v.isConnected)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['123'])
  await page.evaluate(() => { location.hash = '#/clip/Demo' })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['123', 'Demo'])
  await expect(layer(page)).toBeVisible()
  await expect(layer(page)).toHaveCount(1)
  await expect(page.locator('video')).toHaveCount(1)
  await settings(page).click()
  await expect(page.getByLabel('Ambient area')).toHaveValue('full-page')
  await expect(page.getByLabel('Ambient color')).toHaveValue('vivid')
  await expect(page.getByLabel('Ambient spread')).toHaveValue('165')
  await mode(page).uncheck()
  await expect(layer(page)).toHaveCount(0)
  const last = await reads(page)
  const start = await frames(page)
  await expect.poll(() => frames(page)).toBeGreaterThan(start + 6)
  expect(await reads(page)).toBe(last)
})

test('motion, visibility, fullscreen and pause suspend ambient sampling', async ({ page }) => {
  await mode(page).check()
  await expect(layer(page)).toBeVisible()
  await page.keyboard.press('Escape')
  const stopped = async () => {
    await expect(layer(page)).toBeHidden()
    const last = await reads(page)
    const start = await frames(page)
    await expect.poll(() => frames(page)).toBeGreaterThan(start + 4)
    expect(await reads(page)).toBe(last)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await stopped()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(layer(page)).toBeVisible()
  for (const key of ['fullscreenElement', 'hidden']) {
    await page.evaluate(property => {
      Object.defineProperty(document, property, {
        configurable: true, value: property === 'hidden' ? true : document.querySelector('.player'),
      })
      document.dispatchEvent(new Event(property === 'hidden' ? 'visibilitychange' : 'fullscreenchange'))
    }, key)
    await stopped()
    await page.evaluate(property => {
      Reflect.deleteProperty(document, property)
      document.dispatchEvent(new Event(property === 'hidden' ? 'visibilitychange' : 'fullscreenchange'))
    }, key)
    await expect(layer(page)).toBeVisible()
  }
  await page.getByRole('region', { name: 'Tally player' }).press('k')
  await expect(video(page)).toHaveJSProperty('paused', true)
  const paused = await reads(page)
  await settings(page).click()
  await page.getByLabel('Ambient area').selectOption('sides')
  await page.keyboard.press('Escape')
  expect(await reads(page)).toBe(paused)
  await page.getByRole('region', { name: 'Tally player' }).press('k')
  await expect.poll(() => reads(page)).toBeGreaterThan(paused)
  await page.evaluate(() => { location.hash = '#/' })
  await expect(layer(page)).toHaveCount(0)
})
