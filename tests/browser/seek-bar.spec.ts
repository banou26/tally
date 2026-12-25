import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { serve } from './fixture'

const start = async (page: Page, target = 'live/twitchdev') => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await page.goto('/#/' + target)
  const player = page.getByRole('region', { name: 'Tally player' })
  await expect(player.getByLabel('Playback position')).toBeEnabled()
  await player.hover({ position: { x: 12, y: 72 } })
  await player.getByRole('button', { name: 'Pause', exact: true }).click()
  return player
}

const assertEdges = async (player: Locator) => {
  if (await player.locator('.controls').getAttribute('data-quiet')) await player.hover({ position: { x: 20, y: 80 } })
  await expect(player.locator('.controls')).toHaveCSS('opacity', '1')
  // The decoded picture and the controls can resize on different updates.
  // Read a single layout after the video reports its new size.
  const { frame, picture, ratio, row, range, paint } = await player.evaluate(async root => {
    const video = root.querySelector<HTMLVideoElement>('video.main-video')!
    await new Promise<void>(resolve => {
      const observer = new ResizeObserver(() => { observer.disconnect(); resolve() })
      observer.observe(video)
    })
    const bounds = (selector: string) => root.querySelector(selector)!.getBoundingClientRect().toJSON()
    return {
      frame: root.getBoundingClientRect().toJSON(), picture: video.getBoundingClientRect().toJSON(),
      ratio: video.videoHeight / video.videoWidth,
      row: bounds('.control-row'), range: bounds('[aria-label="Playback position"]'), paint: bounds('.seek-track'),
    }
  })
  const barHeight = Math.max(0, picture.height - picture.width * ratio) / 2
  const bottom = picture.y + picture.height - barHeight
  expect(picture.height).toBeGreaterThan(100)
  expect(row.y).toBeGreaterThanOrEqual(picture.y)
  expect(row.y + row.height).toBeLessThanOrEqual(bottom)
  expect(range.x).toBeCloseTo(frame.x, 1)
  expect(range.width).toBeCloseTo(frame.width, 1)
  expect(range.y).toBeLessThanOrEqual(bottom + .1)
  expect(range.y + range.height).toBeGreaterThan(bottom)
  expect(range.height).toBeGreaterThanOrEqual(24)
  expect(paint.x).toBeCloseTo(frame.x, 1)
  expect(paint.width).toBeCloseTo(frame.width, 1)
  expect(paint.y + paint.height).toBeCloseTo(bottom + 2, 1)
  expect(row.y + row.height).toBeLessThanOrEqual(paint.y)
  expect(paint.y + paint.height).toBeCloseTo(frame.y + frame.height - barHeight, 1)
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
  // The floating version uses an overlay and a separate draggable title.
  expect(controls).toEqual(screen)
  const title = (await page.locator('.dock-meta').boundingBox())!
  expect(title.y).toBeGreaterThanOrEqual(screen.y + screen.height - .1)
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
    await player.hover({ position: { x: 12, y: 72 } })
    await assertEdges(player)
    await expect.poll(async () => (await track.boundingBox())!.height).toBeLessThanOrEqual(3)
    const rect = (await position.boundingBox())!
    const row = (await player.locator('.control-row').boundingBox())!
    for (const x of [1, rect.width / 2, rect.width - 2]) {
      await page.mouse.move(rect.x + x, rect.y + rect.height / 2)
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
    await player.hover({ position: { x: 12, y: 72 } })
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

test('the timeline stays below the buttons without stealing a button press', async ({ page }) => {
  const player = await start(page)
  for (const [width, height] of [[1600, 900], [1030, 800], [390, 844], [320, 580]] as const) {
    await page.setViewportSize({ width, height })
    await player.hover({ position: { x: 20, y: 80 } })
    await expect(player.locator('.controls')).toHaveCSS('opacity', '1')
    const gap = await player.evaluate(node => {
      const row = node.querySelector('.control-row')!.getBoundingClientRect()
      const slider = node.querySelector('.controls > input')!
      const target = slider.getBoundingClientRect()
      const line = node.querySelector('.seek-track')!
      const track = line.getBoundingClientRect()
      const knob = track.bottom - parseFloat(getComputedStyle(line, '::after').height)
      const buttons = [...node.querySelectorAll('.control-row button, .volume-control input')]
        .filter(button => button.getBoundingClientRect().width)
      return {
        between: track.top - row.bottom, hit: target.height,
        // Check hit testing at each control, including the part of the slider that
        // extends through blank space in the row. Only the button should win there.
        separate: buttons.every(button => {
          const box = button.getBoundingClientRect()
          const x = box.x + box.width / 2
          return box.bottom <= knob && button.contains(document.elementFromPoint(x, box.bottom - 2)) &&
            document.elementFromPoint(x, track.bottom - 2) === slider
        }),
      }
    })
    expect(gap.between, width + 'px').toBeGreaterThanOrEqual(0)
    expect(gap.between, width + 'px').toBeLessThanOrEqual(13)
    expect(gap.hit).toBeGreaterThanOrEqual(24)
    expect(gap.separate, width + 'px').toBe(true)
  }
})

test('the painted timeline itself reaches both sides at the lower edge of the picture', async ({ page }) => {
  const player = await start(page)
  for (const [width, height] of [[1440, 900], [821, 720], [390, 844], [320, 580]] as const) {
    await page.setViewportSize({ width, height })
    await player.hover({ position: { x: 15, y: 80 } })
    const paint = await player.locator('.seek-track').evaluate(line => {
      const rule = getComputedStyle(line, '::before')
      return { inset: [rule.left, rule.right, rule.bottom], clip: rule.clipPath, shift: rule.transform }
    })
    expect(paint).toEqual({ inset: ['0px', '0px', '0px'], clip: 'none', shift: 'none' })
    await assertEdges(player)
  }
})

test('the playhead sits flush with the picture at the selected moment and stays inside both ends', async ({ page }) => {
  const player = await start(page, 'video/123?t=2s')
  const slider = player.getByLabel('Playback position')
  for (const ratio of [0, .4, 1]) {
    const box = (await slider.boundingBox())!
    await page.mouse.move(box.x + (box.width - 2) * ratio + 1, box.y + box.height / 2)
    await page.mouse.down()
    const marker = await player.locator('.seek-track').evaluate(line => {
      const style = getComputedStyle(line, '::after')
      const x = parseFloat(style.left)
      const half = parseFloat(style.width) / 2
      return { shape: style.clipPath, width: style.width, height: parseFloat(style.height),
        start: x - half, end: x + half, point: x, bottom: style.bottom }
    })
    expect(marker.shape).toBe('none')
    expect(marker.width).toBe('2px')
    expect(marker.height).toBeGreaterThanOrEqual(6)
    expect(marker.height).toBeLessThanOrEqual(10)
    expect(marker.bottom).toBe('0px')
    expect(marker.start).toBeGreaterThanOrEqual(-.1)
    expect(marker.end).toBeLessThanOrEqual(box.width + .1)
    if (ratio === .4) expect(Math.abs(marker.point / box.width - ratio)).toBeLessThan(.01)
    await page.keyboard.press('Escape')
    await page.mouse.up()
  }
})

for (const path of ['live/twitchdev', 'video/123?t=2s']) {
  test('the idle player keeps a fine progress line without a seek handle on ' + path, async ({ page }) => {
    const player = await start(page, path)
    const slider = player.getByLabel('Playback position')
    const bar = player.locator('.idle-progress')
    const layout = () => page.evaluate(() => ['.player', '.main-video', '.toolbar'].map(selector => {
      const box = document.querySelector(selector)!.getBoundingClientRect()
      return [box.x, box.y, box.width, box.height]
    }))
    const before = await layout()
    await page.mouse.move(4, 4)
    await expect(player.locator('.controls')).toHaveCSS('opacity', '0')
    await expect(bar).toBeVisible()
    expect(await layout()).toEqual(before)
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 })
      const frame = (await player.boundingBox())!
      const line = (await bar.boundingBox())!
      const video = (await player.locator('.main-video').boundingBox())!
      expect(line.y).toBeCloseTo(video.y + video.height, 1)
      expect(line.x).toBeCloseTo(frame.x, 1)
      expect(line.width).toBeCloseTo(frame.width, 1)
      expect(line.y + line.height).toBeCloseTo(frame.y + frame.height, 1)
      expect(line.height).toBe(2)
      await expect(bar).toHaveCSS('pointer-events', 'none')
      // The live point moves on while the picture is paused, so read the line and the slider in one go.
      const position = await bar.evaluate((el, slider) => {
        const { valueAsNumber, min, max } = slider as HTMLInputElement
        const marker = getComputedStyle(el, '::after')
        return { value: (valueAsNumber - Number(min)) / (Number(max) - Number(min)),
          fraction: parseFloat(marker.left) / el.getBoundingClientRect().width, height: marker.height, width: marker.width }
      }, await slider.elementHandle())
      expect(position.height).toBe('2px')
      expect(position.width).toBe('3px')
      expect(Math.abs(position.fraction - position.value)).toBeLessThan(.01)
    }
    await player.hover({ position: { x: 30, y: 95 } })
    await expect(bar).toBeHidden()
    await expect(player.locator('.controls')).toHaveCSS('opacity', '1')
  })
}

test('the controls disappear under a stationary pointer, including after a click, and wake only in the player', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/twitchdev')
  const player = page.locator('.player')
  const controls = player.locator('.controls')
  const video = player.locator('.main-video')
  const mute = player.getByRole('button', { name: 'Mute', exact: true })
  await expect(video).toHaveJSProperty('paused', false)
  await expect(controls).toHaveCSS('opacity', '0', { timeout: 1300 })
  await expect(player).toHaveCSS('cursor', 'none', { timeout: 800 })
  await expect(video).toHaveCSS('cursor', 'none')
  await expect(page.locator('aside.chat')).not.toHaveCSS('cursor', 'none')
  await page.mouse.move(80, 25)
  await expect(controls).toHaveCSS('opacity', '0')
  await video.hover()
  await expect(controls).toHaveCSS('opacity', '1')
  await expect(video).not.toHaveCSS('cursor', 'none')
  const bounds = await player.boundingBox()
  await mute.click()
  await expect(video).toHaveJSProperty('muted', true)
  await expect(controls).toHaveCSS('opacity', '0')
  const unmute = player.getByRole('button', { name: 'Unmute', exact: true })
  await expect(unmute).toHaveCSS('cursor', 'none')
  expect(await player.boundingBox()).toEqual(bounds)
  await expect(video).toHaveJSProperty('paused', false)
  await page.mouse.down()
  await page.mouse.up()
  await expect(controls).toHaveCSS('opacity', '1')
  await expect(video).toHaveJSProperty('muted', true)
  await expect(unmute).toHaveCSS('cursor', 'pointer')
  await video.hover()
  await expect(controls).toHaveCSS('opacity', '1')
  await page.mouse.move(80, 25)
  await expect(controls).toHaveCSS('opacity', '0', { timeout: 1100 })
  await video.hover()
  await player.getByRole('button', { name: 'Player settings' }).click()
  await page.mouse.move(80, 25)
  await expect(controls).toHaveCSS('opacity', '1')
  await page.keyboard.press('Escape')
  await expect(player.getByRole('button', { name: 'Player settings' })).toBeFocused()
  await expect(controls).toHaveCSS('opacity', '1')
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
})

test('an idle scrub stays visible until release and keyboard focus can always bring the controls back', async ({ page }) => {
  const player = await start(page, 'video/123?t=2s')
  const controls = player.locator('.controls')
  const range = player.getByLabel('Playback position')
  const box = (await range.boundingBox())!
  await page.mouse.move(box.x + box.width * .55, box.y + box.height - 2)
  await page.mouse.down()
  await expect(range).toHaveAttribute('data-seeking', 'drag')
  await page.waitForTimeout(2250)
  await expect(controls).toHaveCSS('opacity', '1')
  await page.mouse.up()
  await page.mouse.move(40, 25)
  await expect(controls).toHaveCSS('opacity', '0')
  await page.keyboard.press('ArrowLeft')
  await expect(range).toBeFocused()
  await expect(controls).toHaveCSS('opacity', '1')
  await expect(player.locator('.main-video')).toHaveJSProperty('paused', true)
})
