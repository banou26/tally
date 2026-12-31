import { expect, test, type Page } from '@playwright/test'
import { play } from './continuity'
import { choose, serve } from './fixture'

const mirror = (page: Page) => page.locator('video.pip-mirror')
const pipButton = (page: Page) => page.getByRole('button', { name: 'Picture in picture', exact: true })
const floating = (page: Page) => page.evaluate(() => document.pictureInPictureElement?.className ?? '')
const mirrorColor = (page: Page) => mirror(page).evaluate((v: HTMLVideoElement) => {
  if (!v.videoWidth || !v.videoHeight) return 'empty'
  const canvas = document.createElement('canvas')
  canvas.width = 16
  canvas.height = 16
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(v, 0, 0, 16, 16)
  const [r, , b] = ctx.getImageData(2, 2, 1, 1).data
  return r! > b! ? 'red' : b! > r! ? 'blue' : 'flat'
})

const watch = async (page: Page) => {
  await serve(page, 'dist')
  await choose(page, { overScreen: { enabled: true } })
  await page.addInitScript(() => {
    Reflect.set(window, 'mediaPage', true)
    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: { requestWindow: () => { throw new Error('Document Picture-in-Picture must not be called') } },
    })
  })
  await page.goto('/#/live/lake')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
}

test('native PiP stays in one page, never opens Document PiP, and keeps sound across channel changes', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native video PiP requires Chromium in this suite')
  await watch(page)
  await page.locator('.player').hover()
  await pipButton(page).click()
  await expect.poll(() => floating(page)).toBe('pip-mirror')
  expect(page.context().pages()).toHaveLength(1)
  await expect(mirror(page)).toHaveAttribute('data-mode', 'window')
  await expect(mirror(page)).toHaveAttribute('data-source', 'main')
  await expect(page.getByRole('button', { name: 'Return video to tab' })).toBeVisible()
  await page.evaluate(() => { location.hash = '#/live/studio' })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['lake', 'studio'])
  await expect(page.locator('.main-video')).toHaveJSProperty('muted', false)
  await expect.poll(() => floating(page)).toBe('pip-mirror')
  expect(page.context().pages()).toHaveLength(1)
  await page.getByRole('button', { name: 'Return video to tab' }).click()
  await expect.poll(() => floating(page)).toBe('')
  await expect(mirror(page)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.title ?? null)).toBe('studio')
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.playbackState)).toBe('playing')
})

test('a commercial break switches the native PiP mirror to the live preview and back', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native video PiP requires Chromium in this suite')
  await choose(page, { overScreen: { enabled: true } })
  await play(page, { start: 14, end: 20 }, async () => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'documentPictureInPicture', {
        configurable: true,
        value: { requestWindow: () => { throw new Error('Document Picture-in-Picture must not be called') } },
      })
    })
    await page.goto('/#/live/twitchdev')
  })
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await page.locator('.player').hover()
  await pipButton(page).click()
  await expect.poll(() => floating(page)).toBe('pip-mirror')
  expect(page.context().pages()).toHaveLength(1)
  await expect(mirror(page)).toHaveAttribute('data-source', 'preview', { timeout: 8000 })
  await expect.poll(() => mirrorColor(page), { timeout: 5000 }).toBe('blue')
  await expect(page.locator('.main-video')).toHaveJSProperty('muted', true)
  await expect(page.locator('.break-preview')).toHaveJSProperty('muted', false)
  await expect(mirror(page)).toHaveAttribute('data-source', 'main', { timeout: 12000 })
  await expect.poll(() => mirrorColor(page), { timeout: 5000 }).toBe('red')
  await expect(page.locator('.main-video')).toHaveJSProperty('muted', false)
  await expect.poll(() => floating(page)).toBe('pip-mirror')
  await page.getByRole('button', { name: 'Return video to tab' }).click()
  await expect.poll(() => floating(page)).toBe('')
})

test('burn-in mode on Firefox shows a composited mirror, a pop-out hint, and switches to the live preview on breaks', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'Uses Gecko burn-in mode or simulated Gecko capability')
  await choose(page, { overScreen: { enabled: true } })
  if (browserName === 'chromium') {
    await page.addInitScript(() => {
      Object.defineProperty(document, 'pictureInPictureEnabled', { configurable: true, value: false })
      Object.defineProperty(HTMLVideoElement.prototype, 'requestPictureInPicture', { configurable: true, value: undefined })
      Object.defineProperty(HTMLVideoElement.prototype, 'mozCaptureStream', { configurable: true, value: () => new MediaStream() })
    })
  }
  await play(page, { start: 14, end: 20 }, async () => {
    await page.goto('/#/live/twitchdev')
  })
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await page.locator('.player').hover()
  await pipButton(page).click()
  await expect(mirror(page)).toHaveAttribute('data-mode', 'burn-in')
  await expect(page.locator('.player')).toHaveAttribute('data-pip', 'burn-in')
  await expect(page.locator('.pip-hint')).toContainText('Now click your browser’s pop out button')
  expect(await page.locator('.main-video').evaluate((v: HTMLVideoElement) => v.disablePictureInPicture)).toBe(true)
  expect(await page.locator('.break-preview').evaluate((v: HTMLVideoElement) => v.disablePictureInPicture)).toBe(true)
  await expect(mirror(page)).toHaveAttribute('data-source', 'preview', { timeout: 8000 })
  await expect.poll(() => mirrorColor(page), { timeout: 5000 }).toBe('blue')
  await expect(mirror(page)).toHaveAttribute('data-source', 'main', { timeout: 12000 })
  await expect.poll(() => mirrorColor(page), { timeout: 5000 }).toBe('red')
  await page.locator('.player').press('k')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', true)
  await expect(mirror(page)).toHaveJSProperty('paused', true)
  await page.locator('.player').press('k')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await expect(mirror(page)).toHaveJSProperty('paused', false)
  await page.locator('.player').hover()
  await pipButton(page).click()
  await expect(mirror(page)).toHaveCount(0)
  expect(await page.locator('.main-video').evaluate((v: HTMLVideoElement) => v.disablePictureInPicture)).toBe(false)
})
