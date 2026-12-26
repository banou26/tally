import { expect, test, type Page } from '@playwright/test'
import { androidBack, serve } from './fixture'

const cdn = 'https://d2nvs31859zcd8.cloudfront.net/'

const openRecording = async (page: Page) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'mediaPage', true)
    Reflect.set(window, 'clipboardText', '')
    Reflect.set(window, 'storyboardSpec', [
      {
        quality: 'high',
        width: 220,
        height: 124,
        cols: 5,
        rows: 10,
        interval: 2,
        count: 15,
        images: ['321-high-0.jpg'],
      },
    ])
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { Reflect.set(window, 'clipboardText', text) } },
    })
  })

  await page.route(cdn + 'storyboards/321-high-0.jpg', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="1240"/>',
  }))
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query } = req.postDataJSON() as { query: string }
    if (query.includes('query TallyVideo(')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            video: {
              id: '321',
              title: 'Morning Sketch',
              lengthSeconds: 24,
              viewCount: 500,
              publishedAt: '2026-01-10T12:00:00Z',
              seekPreviewsURL: cdn + 'storyboards/321-info.json',
              game: { displayName: 'Art', slug: 'art' },
              owner: { id: '1', login: 'studio', displayName: 'Studio', roles: {} },
            },
            badges: [],
          },
        },
      })
    }
    return route.fulfill({ headers, json: { data: {} } })
  })

  await page.goto('/#/video/321')
  const video = page.locator('.main-video')
  await expect(video).toBeVisible()
  await expect.poll(() => video.evaluate(v => (v as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2)

  const slider = page.getByLabel('Playback position', { exact: true })
  await expect(slider).toBeEnabled()
  return { slider, video }
}

test('VOD scrubber renders storyboard thumbnails across positions and Share offers current timestamp link', async ({ page }) => {
  const { slider, video } = await openRecording(page)
  const box = (await slider.boundingBox())!

  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2)
  const preview = page.locator('.seek-preview')
  await expect(preview).toBeVisible()
  const img = preview.locator('img')
  await expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
  await expect(img).toHaveAttribute('src', cdn + 'storyboards/321-high-0.jpg')
  const firstTransform = await img.evaluate(el => el.style.transform)

  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2)
  const secondTransform = await img.evaluate(el => el.style.transform)
  expect(secondTransform).not.toBe(firstTransform)

  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 12 })
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const copyTimed = page.getByRole('button', { name: 'Copy link at 0:12', exact: true })
  await expect(copyTimed).toBeVisible()
  await copyTimed.click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'clipboardText'))).toBe('https://tally.fkn.app/#/video/321?t=12s')
})

test('recording thumbnails stay inside the picture at both ends on desktop and phones', async ({ page }) => {
  const { slider } = await openRecording(page)
  const thumb = page.locator('.seek-thumb')
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 840 })
    const bar = (await slider.boundingBox())!
    for (const x of [2, bar.width - 2]) {
      await page.mouse.move(bar.x + x, bar.y + bar.height / 2)
      await expect(thumb).toBeVisible()
      const frame = (await thumb.boundingBox())!
      expect(frame.x).toBeGreaterThanOrEqual(bar.x)
      expect(frame.x + frame.width).toBeLessThanOrEqual(bar.x + bar.width + .1)
      expect(frame.y).toBeGreaterThanOrEqual((await page.locator('.main-video').boundingBox())!.y)
      expect(frame.width / frame.height).toBeCloseTo(220 / 124, 1)
    }
  }
})

test('pulling up opens the filmstrip without seeking, dragging it commits once and Escape cancels', async ({ page }) => {
  const { slider, video } = await openRecording(page)
  await video.hover()
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  const original = await video.elementHandle()
  await video.evaluate(v => {
    Reflect.set(window, 'seeks', 0)
    v.addEventListener('seeking', () => Reflect.set(window, 'seeks', Reflect.get(window, 'seeks') + 1))
  })
  const moves = () => page.evaluate(() => Reflect.get(window, 'seeks'))
  const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
  const initial = await time()
  const strip = page.getByRole('group', { name: 'Fine scrubbing filmstrip' })
  const pull = async () => {
    const bar = (await slider.boundingBox())!
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2)
    await page.mouse.down()
    await page.mouse.move(bar.x + bar.width / 2, bar.y - 48, { steps: 4 })
    await page.mouse.up()
    await expect(strip).toBeVisible()
    await expect(page.locator('.seek-preview')).toHaveCount(0)
  }
  await pull()
  const track = strip.locator('.filmstrip-track')
  const bounds = (await track.boundingBox())!
  const tile = (await track.locator('img').first().locator('..').boundingBox())!
  expect(await track.locator('img').count()).toBeGreaterThan(3)
  const center = (await track.locator('.filmstrip-playhead').boundingBox())!
  expect(center.x + center.width / 2).toBeCloseTo(bounds.x + bounds.width / 2, 0)
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - tile.width, y, { steps: 7 })
  expect(await moves()).toBe(0)
  expect(await time()).toBe(initial)
  const proposed = await slider.evaluate((i: HTMLInputElement) => i.valueAsNumber)
  expect(proposed).toBeCloseTo(await video.evaluate((v: HTMLVideoElement) => v.duration / 2 + 2), 0)
  await page.mouse.up()
  await expect(strip).toHaveCount(0)
  await expect.poll(moves).toBe(1)
  await expect.poll(time).toBeCloseTo(proposed, 0)
  await pull()
  await page.keyboard.press('Escape')
  await expect(strip).toHaveCount(0)
  expect(await moves()).toBe(1)
  await expect(video).toHaveJSProperty('paused', true)
  expect(await original!.evaluate(el => el.isConnected)).toBe(true)
})

test('a keyboard user can open the filmstrip and select a frame or cancel without a seek', async ({ page }) => {
  const { slider, video } = await openRecording(page)
  await video.hover()
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await slider.hover()
  await expect(page.locator('.seek-thumb')).toBeVisible()
  await slider.press('ArrowUp')
  const strip = page.getByRole('group', { name: 'Fine scrubbing filmstrip' })
  await expect(strip).toBeVisible()
  await strip.getByRole('button', { name: 'Close filmstrip' }).click()
  await expect(slider).toBeFocused()
  await slider.press('ArrowUp')
  await strip.getByRole('button', { name: 'Seek to 0:04' }).click()
  await expect(strip).toHaveCount(0)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(4, 1)
  await expect(video).toHaveJSProperty('paused', true)
})

test('a missing sprite still offers precise time choices and a fine keyboard seek', async ({ page }) => {
  const { slider, video } = await openRecording(page)
  await video.hover()
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.route(cdn + 'storyboards/321-high-0.jpg', route => route.abort())
  await slider.hover()
  await expect(page.locator('.hover-time')).toBeVisible()
  const before = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  await slider.press('ArrowUp')
  const strip = page.getByRole('group', { name: 'Fine scrubbing filmstrip' })
  await expect(strip.getByRole('button', { name: 'Seek to 0:02' })).toHaveText('0:02')
  await slider.press('ArrowRight')
  await slider.press('ArrowRight')
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(before)
  await slider.press('Enter')
  await expect(strip).toHaveCount(0)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(before + 2, 1)
})

test.describe('touch filmstrip', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('a phone can pick a time or go Back without exposing any horizontal page overflow', async ({ page }) => {
    const back = await androidBack(page)
    const { slider, video } = await openRecording(page)
    // A tap on Pause only wakes the controls when they have hidden themselves by now.
    await video.evaluate((v: HTMLVideoElement) => v.pause())
    await slider.press('ArrowUp')
    const strip = page.getByRole('group', { name: 'Fine scrubbing filmstrip' })
    await expect(strip).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    // A swipe from the edge can land on the strip as well.
    const { y, height } = (await strip.locator('.filmstrip-track').boundingBox())!
    for (const at of [100, y + height / 2]) {
      expect(await back(at)).toBe(false)
      await expect(strip).toHaveCount(0)
      await slider.press('ArrowUp')
    }
    await strip.getByRole('button', { name: 'Seek to 0:02' }).tap()
    await expect(strip).toHaveCount(0)
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(2, 0)
  })
})
