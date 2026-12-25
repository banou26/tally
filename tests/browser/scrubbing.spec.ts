import { expect, test } from '@playwright/test'
import { serve } from './fixture'

test('an ordinary live refresh keeps the marker, LIVE and chat together until a pause, seek or real delay', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/twitchdev')
  const video = page.locator('.main-video')
  await expect(video).toHaveJSProperty('paused', false)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(14)
  await video.hover()
  const sample = (delay: number, event = 'timeupdate') => video.evaluate(async (v: HTMLVideoElement, { delay, event }) => {
    const surface = v.parentElement!
    const input = surface.querySelector<HTMLInputElement>('[aria-label="Playback position"]')!
    // Hold only the presented timestamp while hls.js continues to update the seekable window.
    const position = Number(input.max) - delay
    Object.defineProperty(v, 'currentTime', { value: position, configurable: true, writable: true })
    v.dispatchEvent(new Event(event))
    await new Promise(resolve => requestAnimationFrame(resolve))
    return {
      button: surface.querySelector('.edge')?.getAttribute('aria-label'),
      label: input.getAttribute('aria-valuetext'),
      pinned: Math.abs(input.valueAsNumber - Number(input.max)) < .11,
      progress: surface.querySelector<HTMLElement>('.seek-track')?.style.getPropertyValue('--played'),
      unchanged: position === v.currentTime,
      chat: document.querySelector('.room-sync') ? 'behind' : 'live',
    }
  }, { delay, event })
  const live = { button: 'Live', label: 'Live', pinned: true, progress: '100%', unchanged: true, chat: 'live' }
  for (const delay of [.05, .8, 1.4, 2.1, 4.8, .3, 1.1]) expect(await sample(delay)).toEqual(live)
  expect(await sample(6)).toMatchObject({ button: 'Go live', pinned: false, unchanged: true, chat: 'behind' })
  expect(await sample(1.4)).toMatchObject({ button: 'Go live', pinned: false, chat: 'behind' })
  expect(await sample(.15)).toEqual(live)
  expect(await sample(1.6, 'seeking')).toMatchObject({ button: 'Go live', pinned: false, chat: 'behind' })
  expect(await sample(.2)).toEqual(live)
  await video.evaluate((v: HTMLVideoElement) => v.pause())
  expect(await sample(1.7)).toMatchObject({ button: 'Go live', pinned: false, unchanged: true, chat: 'behind' })
  await video.evaluate(v => Reflect.deleteProperty(v, 'currentTime'))
})

test('live previews use decoded frames only, fall back to time for unseen video and release their images', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'livePlaylist', true))
  await page.goto('/#/live/twitchdev')
  const video = page.locator('.main-video')
  const slider = page.getByLabel('Playback position')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(13)
  await video.hover()
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  const at = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  const before = await page.evaluate(() => Reflect.get(window, 'playbackLookups'))
  // The live target keeps moving while paused and may briefly trail the
  // decoded position. Aim at the visible playhead inside this slider.
  const image = page.locator('.seek-thumb img')
  await expect.poll(async () => {
    const cursor = await slider.evaluate((el: HTMLInputElement, time) => {
      const box = el.getBoundingClientRect()
      const part = (time - Number(el.min)) / (Number(el.max) - Number(el.min))
      return { x: Math.max(1, Math.min(box.width - 1, part * box.width)), y: box.height / 2 }
    }, at)
    await slider.hover({ position: { x: 1, y: cursor.y } })
    await slider.hover({ position: cursor })
    return image.isVisible()
  }).toBe(true)
  await expect(image).toHaveAttribute('src', /^blob:/)
  const url = await image.evaluate(async (img: HTMLImageElement) => {
    await img.decode()
    return img.currentSrc
  })
  await slider.hover({ position: { x: 1, y: 12 } })
  await expect(page.locator('.hover-time')).toBeVisible()
  await expect(image).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(before)
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(at)
  await page.evaluate(() => { location.hash = '#/live/studio' })
  await expect.poll(() => page.evaluate(src => fetch(src).then(r => r.ok, () => false), url)).toBe(false)
})

test('a pointer drag previews the playhead and issues a single seek on release', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'largeFile', true))
  await page.goto('/#/video/123')
  const video = page.locator('.main-video')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames))
    .toBeGreaterThan(6)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await video.evaluate(v => {
    Reflect.set(window, 'seekEvents', 0)
    v.addEventListener('seeking', () => Reflect.set(window, 'seekEvents', Reflect.get(window, 'seekEvents') + 1))
  })
  const sample = () => video.evaluate((v: HTMLVideoElement) => ({
    seeks: Reflect.get(window, 'seekEvents') as number,
    ranges: Reflect.get(window, 'mediaVisits').filter((i: { range?: string }) => i.range).length,
    time: v.currentTime, paused: v.paused, ready: v.readyState,
  }))
  const control = page.getByLabel('Playback position')
  const box = (await control.boundingBox())!
  const y = box.y + box.height / 2
  const initial = await sample()
  await page.mouse.move(box.x + box.width * 0.02, y)
  await page.mouse.down()
  for (const fraction of [0.8, 0.52, 0.09, 0.34, 0.96, 0.33, 0.9, 0.45, 0.75]) {
    await page.mouse.move(box.x + box.width * fraction, y, { steps: 3 })
  }
  await expect(control).toHaveAttribute('aria-valuetext', /0:5[12] \/ 1:10/)
  expect(await sample()).toMatchObject({ seeks: 0, time: initial.time, ranges: initial.ranges, paused: true })
  await page.mouse.up()
  await expect(control).toBeFocused()
  await expect.poll(async () => {
    const state = await sample()
    return state.ready >= 2 && state.time > 51 && state.time < 54
  }).toBe(true)
  const final = await sample()
  expect(final.seeks).toBe(1)
  expect(final.ranges - initial.ranges).toBeLessThanOrEqual(4)
  expect(final.paused).toBe(true)
  await page.mouse.move(box.x + box.width / 2, box.y - 80)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(async () => (await sample()).time).toBeLessThan(final.time)
  await expect(control).toBeFocused()
  await expect(page.locator('.seek-track')).toHaveCSS('outline-style', 'solid')
  await expect(page.locator('.seek-track')).toHaveCSS('height', '6px')
})

test('a drag can be cancelled or released beyond the edge of the timeline', async ({ page }) => {
  await serve(page)
  await page.goto('/#/video/123')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const control = page.getByLabel('Playback position')
  const time = () => page.locator('.main-video').evaluate((video: HTMLVideoElement) => video.currentTime)
  await expect.poll(time).toBeGreaterThan(0.2)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  const initial = await time()
  const box = (await control.boundingBox())!
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await expect(control).toHaveAttribute('aria-valuetext', /^0:12/)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(control).toHaveAttribute('aria-valuetext', /^0:0/)
  expect(await time()).toBeCloseTo(initial, 1)
  await page.mouse.down()
  await page.mouse.move(box.x - 5, y - 28, { steps: 4 })
  await page.mouse.up()
  await expect.poll(time).toBeLessThan(0.2)
})

test('dragging at the live edge shows the proposed delay before seeking', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'livePlaylist', true))
  await page.goto('/#/live/twitchdev')
  const time = () => page.locator('.main-video').evaluate((v: HTMLVideoElement) => v.currentTime)
  await expect.poll(time).toBeGreaterThan(13)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  const paused = await time()
  const box = (await page.getByLabel('Playback position').boundingBox())!
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2)
  await page.mouse.down()
  await expect(page.locator('.playtime')).toHaveText(/^-0:1\d$/, { timeout: 1100 })
  expect(await time()).toBeCloseTo(paused, 1)
  await page.mouse.up()
  await expect(page.locator('.edge')).toContainText('Go live')
  await expect.poll(time).toBeLessThan(10)
})
