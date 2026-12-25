import { expect, test } from '@playwright/test'
import { serve } from './fixture'

for (const type of ['hls', 'hls with a queued seeked event', 'mp4']) {
  test(type + ' keeps a paused frame, loads a new seek target, and resumes reading on Play', async ({ page }) => {
    await serve(page)
    const hls = type !== 'mp4'
    if (!hls) await page.addInitScript(() => Reflect.set(window, 'largeFile', true))
    else await page.addInitScript(() => Reflect.set(window, 'published', {
      markup: '<video src="https://vod-secure.twitch.tv/demo/tiles.m3u8"></video>',
    }))
    const hold = Promise.withResolvers<void>()
    const reads: string[] = []
    await page.route('**/fixture/' + (hls ? 'tiles.mp4' : 'seek.mp4'), async request => {
      // Release an in-flight segment after Pause. The remainder should wait for a seek or Play.
      reads.push(request.request().headers().range!)
      if (reads.length === 4 && hls) await hold.promise
      await request.fallback()
    })
    const player = page.locator('.main-video')
    const state = () => player.evaluate((v: HTMLVideoElement) => ({
      time: v.currentTime, ready: v.readyState, paused: v.paused, frames: v.getVideoPlaybackQuality().totalVideoFrames,
      end: v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0,
    }))
    const play = page.getByRole('button', { name: 'Play', exact: true })
    try {
      await page.goto('/#/video/123')
      await play.click()
      await expect.poll(async () => (await state()).frames).toBeGreaterThan(4)
      if (hls) await expect.poll(() => reads.length).toBe(4)
      await page.getByRole('button', { name: 'Pause', exact: true }).click()
      await expect(player).toHaveJSProperty('paused', true)
    } finally { hold.resolve() }
    if (hls) {
      await expect.poll(async () => (await state()).end).toBeGreaterThan(5)
      expect(reads).toHaveLength(4)
    }
    const before = reads.length
    const at = hls ? 17 : 55
    if (type === 'hls with a queued seeked event') await player.evaluate((v: HTMLVideoElement) => {
      // The decoder can clear seeking before the browser dispatches seeked.
      // Keep the native media reads and seek, only vary that ordering.
      const seeking = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'seeking')!.get!
      Object.defineProperty(v, 'seeking', { configurable: true, get() {
        for (let i = 0; i < v.buffered.length; i++) {
          if (v.buffered.start(i) <= v.currentTime && v.buffered.end(i) > v.currentTime) return false
        }
        return seeking.call(v)
      } })
    })
    await page.getByLabel('Playback position').fill(String(at))
    await expect.poll(async () => {
      const after = await state()
      return after.paused && after.ready >= 2 && Math.abs(after.time - at) < 0.1
    }).toBe(true)
    const paused = await state()
    expect(reads.slice(before)).toHaveLength(1)
    if (hls) expect(reads[before]).toBe('bytes=9666-10686')
    await play.click()
    await expect.poll(async () => (await state()).frames).toBeGreaterThan(paused.frames + 4)
    await expect.poll(() => reads.length).toBeGreaterThan(before + 1)
  })
}
