import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { AMBIENT_SAMPLE_HEIGHT, AMBIENT_SAMPLE_WIDTH, computeAmbientBakedCanvas, createAmbientRenderer } from '@banou/media-player/ambient'
import { serve } from './fixture'

const settings = (page: Page) => page.getByRole('button', { name: 'Player settings' })
const layer = (page: Page) => page.locator('canvas.ambient-layer')
const mode = (page: Page) => page.getByLabel('Ambient mode', { exact: true })
const video = (page: Page) => page.locator('.main-video')
const reads = (page: Page) => page.evaluate(() => Reflect.get(window, 'ambientReads') as number)
const frames = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames)

test.beforeEach(async ({ page }) => {
  await serve(page, 'dist')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.addInitScript(({ width, height }) => {
    Reflect.set(window, 'mediaPage', true)
    Reflect.set(window, 'ambientReads', 0)
    const draw = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (...args: unknown[]) {
      if (this.canvas.width === width && this.canvas.height === height && args[0] instanceof HTMLVideoElement) {
        Reflect.set(window, 'ambientReads', Reflect.get(window, 'ambientReads') + 1)
      }
      return Reflect.apply(draw, this, args)
    }
    const bitmap = window.createImageBitmap
    if (bitmap) window.createImageBitmap = ((...args: unknown[]) => {
      if (args[0] instanceof HTMLVideoElement && (args[1] as ImageBitmapOptions)?.resizeWidth === width) {
        Reflect.set(window, 'ambientReads', Reflect.get(window, 'ambientReads') + 1)
      }
      return Reflect.apply(bitmap, window, args)
    }) as typeof window.createImageBitmap
  }, { width: AMBIENT_SAMPLE_WIDTH, height: AMBIENT_SAMPLE_HEIGHT })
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
  const shape = await layer(page).evaluate((c: HTMLCanvasElement) => {
    const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
    const rect = c.getBoundingClientRect()
    return {
      width: c.width, height: c.height, cssWidth: rect.width, cssHeight: rect.height,
      unit: parseFloat(getComputedStyle(document.documentElement).fontSize), baked: !!c.dataset.ambientBakedFilter,
      painted: data.some((value, index) => index % 4 !== 3 && value > 0),
    }
  })
  expect(shape.painted).toBe(true)
  const layout = createAmbientRenderer().computeAmbientGlowVars('around', 100, 'edge')
  const expected = shape.baked ? computeAmbientBakedCanvas(shape.cssWidth, shape.cssHeight, layout.filterSpec, shape.unit) :
    { width: AMBIENT_SAMPLE_WIDTH, height: AMBIENT_SAMPLE_HEIGHT }
  expect(shape.width).toBe(expected.width)
  expect(shape.height).toBe(expected.height)
  await expect(page.locator('.ambient-glow')).toHaveCSS('position', 'absolute')
  await page.getByLabel('Ambient area').selectOption('full-page')
  await expect(page.locator('.ambient-glow')).toHaveCSS('position', 'fixed')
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
  await expect(page.locator('video:not([hidden])')).toHaveCount(1)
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

test('the last ambient frame stays visible during a stalled seek, then sampling resumes or hides on exit', async ({ page }) => {
  await mode(page).check()
  await expect.poll(() => reads(page)).toBeGreaterThan(2)
  const canvases = page.locator('.ambient-layer, .ambient-bars canvas')
  await expect(canvases).toHaveCount(2)
  const pending = () => video(page).evaluate((node: HTMLVideoElement) => {
    Object.defineProperties(node, { seeking: { configurable: true, value: true }, readyState: { configurable: true, value: 1 } })
    node.dispatchEvent(new Event('seeking'))
  })
  const complete = () => video(page).evaluate((node: HTMLVideoElement) => {
    Reflect.deleteProperty(node, 'seeking')
    Reflect.deleteProperty(node, 'readyState')
    node.dispatchEvent(new Event('seeked'))
  })
  await pending()
  const last = await reads(page)
  const start = await frames(page)
  await expect.poll(() => frames(page)).toBeGreaterThan(start + 6)
  expect(await reads(page)).toBe(last)
  for (const canvas of await canvases.all()) await expect(canvas).toBeVisible()
  expect(await layer(page).evaluate((node: HTMLCanvasElement) =>
    node.getContext('2d')!.getImageData(0, 0, node.width, node.height).data.some((v, i) => i % 4 !== 3 && v > 0))).toBe(true)
  await complete()
  await expect.poll(() => reads(page)).toBeGreaterThan(last)
  await pending()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(layer(page)).toBeHidden()
  await complete()
  await expect(layer(page)).toBeHidden()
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
  for (const key of ['fullscreenElement', 'hidden', 'pictureInPictureElement']) {
    await page.evaluate(property => {
      const pip = property === 'pictureInPictureElement'
      const main = document.querySelector('video')!
      Object.defineProperty(document, property, {
        configurable: true, value: pip ? main : property === 'hidden' ? true : document.querySelector('.player'),
      })
      if (pip) main.dispatchEvent(new Event('enterpictureinpicture'))
      else document.dispatchEvent(new Event(property === 'hidden' ? 'visibilitychange' : 'fullscreenchange'))
    }, key)
    await stopped()
    await page.evaluate(property => {
      Reflect.deleteProperty(document, property)
      if (property === 'pictureInPictureElement') document.querySelector('video')!.dispatchEvent(new Event('leavepictureinpicture'))
      else document.dispatchEvent(new Event(property === 'hidden' ? 'visibilitychange' : 'fullscreenchange'))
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

test('a sticky phone player keeps the light behind controls and title without stretching the document', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 })
  await mode(page).check()
  await page.getByLabel('Ambient area').selectOption('top-bottom')
  await page.getByLabel('Ambient spread').fill('200')
  await page.keyboard.press('Escape')
  await expect(layer(page)).toBeVisible()
  const stage = page.locator('.player')
  const behind = page.locator('#app > .ambient-surface')
  await expect(behind).toHaveCSS('z-index', '-1', { timeout: 1300 })
  await expect(behind).toHaveCSS('pointer-events', 'none')
  await expect(behind).toHaveCSS('overflow', 'hidden')
  for (const width of [390, 1180, 840, 280]) {
    await page.setViewportSize({ width, height: 720 })
    await expect.poll(async () => {
      const frame = (await stage.boundingBox())!
      const glow = (await page.locator('.ambient-glow').boundingBox())!
      return Math.abs(frame.x - glow.x) + Math.abs(frame.width - glow.width)
    }).toBeLessThan(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
})

test('full-page lighting stops offscreen and resumes on the same video', async ({ page }) => {
  await mode(page).check()
  await page.getByLabel('Ambient area').selectOption('full-page')
  await expect(layer(page)).toBeVisible()
  await page.keyboard.press('Escape')
  const original = await video(page).elementHandle()
  await page.evaluate(() => {
    document.body.style.paddingBottom = '200vh'
    window.scrollTo(0, innerHeight)
  })
  await expect(layer(page)).toBeHidden()
  const count = await reads(page)
  const initial = await frames(page)
  await expect.poll(() => frames(page)).toBeGreaterThan(initial + 6)
  expect(await reads(page)).toBe(count)
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(layer(page)).toBeVisible()
  await expect.poll(() => reads(page)).toBeGreaterThan(count)
  expect(await original!.evaluate(node => node.isConnected)).toBe(true)
})

test('full-page light reaches the page through the header, rail and chat without fading their text', async ({ page }) => {
  const surfaces = page.locator('.topbar, .channel-rail, aside.chat')
  const opacity = () => surfaces.evaluateAll(nodes => {
    const pixel = document.createElement('canvas').getContext('2d')!
    return nodes.map(node => {
      const style = getComputedStyle(node)
      pixel.clearRect(0, 0, 1, 1)
      pixel.fillStyle = style.backgroundColor
      pixel.fillRect(0, 0, 1, 1)
      return { alpha: pixel.getImageData(0, 0, 1, 1).data[3]! / 255, opacity: Number(style.opacity) }
    })
  })
  const solid = await opacity()
  expect(solid).toHaveLength(3)
  await mode(page).check()
  await page.getByLabel('Ambient area').selectOption('full-page')
  await expect(layer(page)).toBeVisible()
  const backdrop = page.locator('.ambient-surface')
  for (const theme of ['dark', 'light']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
    const chat = page.locator('.watch > aside.chat')
    const surface = await page.locator('.watch').evaluate(el => getComputedStyle(el).backgroundColor)
    for (const selector of ['.topbar', '.channel-rail']) {
      await expect(page.locator(selector)).toHaveCSS('background-color', surface)
      await expect(page.locator(selector)).toHaveCSS('backdrop-filter', 'none')
    }
    await expect(page.locator('.chat-head')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    for (const [target, edge] of [['.topbar', 'bottom'], ['.channel-rail', 'right'], ['.chat-head', 'bottom'],
      ['.replay-clock', 'bottom'], ['.chat-body > .chat-actions', 'top']] as const) {
      await expect(page.locator(target)).toHaveCSS('border-' + edge + '-color', 'rgba(0, 0, 0, 0)')
    }
    await expect(chat.getByRole('tab', { name: 'Replay' })).not.toHaveCSS('border-bottom-color', 'rgba(0, 0, 0, 0)')
    await expect(chat).toHaveCSS('border-left-color', 'rgba(0, 0, 0, 0)')
    await expect(chat).toHaveCSS('border-right-color', 'rgba(0, 0, 0, 0)')
    await expect(chat).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(page.locator('.watch > article > .toolbar')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(page.locator('.watch')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    const strength = await backdrop.evaluate(node => Number(getComputedStyle(node).opacity))
    for (const surface of await opacity()) {
      expect(surface.opacity).toBe(1)
      expect(strength * (1 - surface.alpha)).toBeGreaterThan(.3)
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Chat settings' }).click()
  const panel = page.locator('.chat-panel')
  await expect(panel).toBeVisible()
  await expect(panel).toHaveCSS('opacity', '1')
  expect(await panel.evaluate(node => {
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.fillStyle = getComputedStyle(node).backgroundColor
    ctx.fillRect(0, 0, 1, 1)
    return ctx.getImageData(0, 0, 1, 1).data[3]
  })).toBeLessThan(245)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(layer(page)).toBeHidden()
  await expect(panel).toHaveCSS('background-color', 'rgb(24, 24, 29)')
  expect(await opacity()).toEqual(solid)
  await expect(page.locator('.watch > aside.chat')).not.toHaveCSS('border-left-color', 'rgba(0, 0, 0, 0)')
})
