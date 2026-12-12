import { expect, test } from '@playwright/test'
import { serve } from './fixture'

test('a pointer drag previews the playhead and issues a single seek on release', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'largeFile', true))
  await page.goto('/#/video/123')
  const video = page.locator('.player video')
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
  await expect.poll(async () => {
    const state = await sample()
    return state.ready >= 2 && state.time > 51 && state.time < 54
  }).toBe(true)
  const final = await sample()
  expect(final.seeks).toBe(1)
  expect(final.ranges - initial.ranges).toBeLessThanOrEqual(4)
  expect(final.paused).toBe(true)
  await control.press('ArrowLeft')
  await expect.poll(async () => (await sample()).time).toBeLessThan(final.time)
})
