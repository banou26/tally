import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { serve } from './fixture'

const start = async (page: Page, target = 'live/twitchdev') => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await page.goto('/#/' + target)
  const player = page.getByRole('region', { name: 'Tally player' })
  await expect(player.getByLabel('Playback position')).toBeEnabled()
  await player.hover({ position: { x: 12, y: 12 } })
  await player.getByRole('button', { name: 'Pause', exact: true }).click()
  return player
}

const assertEdges = async (player: Locator) => {
  const frame = (await player.boundingBox())!
  const picture = (await player.locator('.main-video').boundingBox())!
  const row = (await player.locator('.control-row').boundingBox())!
  const range = (await player.getByLabel('Playback position').boundingBox())!
  expect(picture.height).toBeGreaterThan(100)
  expect(row.y).toBeGreaterThanOrEqual(picture.y + picture.height - .1)
  expect(range.x).toBeCloseTo(frame.x, 1)
  expect(range.width).toBeCloseTo(frame.width, 1)
  expect(range.y + range.height).toBeCloseTo(frame.y + frame.height, 1)
  expect(range.y).toBeGreaterThanOrEqual(row.y + row.height - .1)
  expect(range.height).toBeGreaterThanOrEqual(24)
  const paint = (await player.locator('.seek-track').boundingBox())!
  expect(paint.x).toBeCloseTo(frame.x, 1)
  expect(paint.width).toBeCloseTo(frame.width, 1)
  expect(paint.y + paint.height).toBeCloseTo(frame.y + frame.height, 1)
}

test('the timeline clears the picture and yields to compact controls in the mini player', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const player = await start(page)
  const video = await player.locator('.main-video').elementHandle()
  const chat = page.getByRole('complementary', { name: 'Stream chat' })
  await assertEdges(player)
  await player.getByRole('button', { name: 'Theater mode', exact: true }).click()
  await expect(page.locator('.watch.theater')).toBeVisible()
  await assertEdges(player)
  const box = (await player.boundingBox())!
  expect(box.x + box.width).toBeCloseTo((await chat.boundingBox())!.x, 1)
  await page.getByRole('button', { name: 'Hide chat', exact: true }).click()
  await expect(chat).toBeHidden()
  await assertEdges(player)
  await page.getByRole('button', { name: 'Show chat', exact: true }).click()
  await player.getByRole('button', { name: 'Theater mode', exact: true }).click()
  await player.press('i')
  await expect(page.getByRole('button', { name: 'Return to channel' })).toBeVisible()
  await expect(player.getByLabel('Playback position')).toBeHidden()
  const controls = (await player.locator('.control-row').boundingBox())!
  const screen = (await player.locator('.main-video').boundingBox())!
  expect(controls.y).toBeGreaterThanOrEqual(screen.y + screen.height - .1)
  await player.press('i')
  await expect(chat).toBeVisible()
  await assertEdges(player)
  if (await page.evaluate(() => document.fullscreenEnabled)) {
    await player.getByRole('button', { name: 'Fullscreen', exact: true }).click()
    await expect(player.getByRole('button', { name: 'Exit fullscreen' })).toBeVisible()
    await assertEdges(player)
    await player.getByRole('button', { name: 'Exit fullscreen' }).click()
  }
  expect(await video?.evaluate(v => v.isConnected && (v as HTMLVideoElement).paused)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
})

test('the recording strip stays slim until targeted and keeps each time preview above the controls', async ({ page }) => {
  const player = await start(page, 'video/123?t=2s')
  const position = player.getByLabel('Playback position')
  const track = player.locator('.seek-track')
  const tooltip = player.locator('.hover-time')
  for (const width of [1440, 821, 390, 280]) {
    await page.setViewportSize({ width, height: 820 })
    await player.hover({ position: { x: 12, y: 12 } })
    await assertEdges(player)
    await expect.poll(async () => (await track.boundingBox())!.height).toBeLessThanOrEqual(3)
    const rect = (await position.boundingBox())!
    const row = (await player.locator('.control-row').boundingBox())!
    for (const x of [1, rect.width / 2, rect.width - 2]) {
      await page.mouse.move(rect.x + x, rect.y + rect.height - 2)
      await expect(tooltip).toBeVisible()
      await expect.poll(async () => (await track.boundingBox())!.height).toBeGreaterThan(3)
      const tip = (await tooltip.boundingBox())!
      expect(tip.y + tip.height).toBeLessThan(row.y)
      expect(tip.x).toBeGreaterThanOrEqual(rect.x)
      expect(tip.x + tip.width).toBeLessThanOrEqual(rect.x + rect.width)
      const resume = player.getByRole('button', { name: 'Resume playback', exact: true })
      if (await resume.isVisible()) {
        const button = (await resume.boundingBox())!
        expect(tip.x + tip.width <= button.x || tip.x >= button.x + button.width ||
          tip.y + tip.height <= button.y || tip.y >= button.y + button.height).toBe(true)
      }
    }
    await assertEdges(player)
    await player.hover({ position: { x: 12, y: 12 } })
    await expect(player.getByRole('button', { name: 'Resume playback', exact: true })).toBeVisible()
  }
})

test.describe('touch seeking', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('a touch above the painted rule seeks while a tap at the right end returns to live', async ({ page }) => {
    const player = await start(page)
    await assertEdges(player)
    const range = player.getByLabel('Playback position')
    const rect = (await range.boundingBox())!
    const video = player.locator('.main-video')
    const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
    const position = await range.evaluate((s: HTMLInputElement) => [Number(s.min), Number(s.max)] as const)
    const x = rect.x + rect.width * .25
    await page.touchscreen.tap(x, rect.y + 3)
    await expect.poll(time).toBeCloseTo(position[0] + (position[1] - position[0]) / 4, 0)
    await expect(video).toHaveJSProperty('paused', true)
    await expect(player.getByRole('button', { name: 'Go live' })).toBeVisible()
    await page.touchscreen.tap(rect.x + rect.width - 2, rect.y + rect.height - 2)
    await expect.poll(time).toBeGreaterThan(position[1] - .3)
    await expect(player.getByRole('button', { name: 'Live', exact: true })).toBeVisible()
    await expect(video).toHaveJSProperty('paused', true)
    expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
  })
})

test('the timeline sits directly under the buttons with a full, separate seek target', async ({ page }) => {
  const player = await start(page)
  for (const [width, height] of [[1600, 900], [1030, 800], [390, 844], [320, 580]] as const) {
    await page.setViewportSize({ width, height })
    const gap = await player.evaluate(node => {
      const row = node.querySelector('.control-row')!.getBoundingClientRect()
      const target = node.querySelector('.controls > input')!.getBoundingClientRect()
      const line = node.querySelector('.seek-track')!
      const center = line.getBoundingClientRect().bottom - parseFloat(getComputedStyle(line, '::before').bottom)
      const knob = parseFloat(getComputedStyle(line, '::after').height)
      return {
        between: center - row.bottom - line.getBoundingClientRect().height / 2,
        knob: center - knob / 2 - row.bottom, hit: target.height, overlap: row.bottom - target.top,
      }
    })
    expect(gap.between, width + 'px').toBeLessThanOrEqual(5)
    expect(gap.knob).toBeGreaterThanOrEqual(-.1)
    expect(gap.hit).toBeGreaterThanOrEqual(24)
    expect(gap.overlap).toBeLessThanOrEqual(.1)
  }
})
