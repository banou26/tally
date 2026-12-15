import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { serve } from './fixture'

const directory = 'tests/fixtures/media/continuity/'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

const monitor = async (page: Page) => {
  await page.addInitScript(() => {
    Object.assign(window, { mediaPage: true, liveQualities: true })
    // The two layers should share a single pending video-frame callback.
    const scheduled = new Map<HTMLVideoElement, Set<number>>()
    const prototype = HTMLVideoElement.prototype
    const next = prototype.requestVideoFrameCallback
    const cancel = prototype.cancelVideoFrameCallback
    prototype.requestVideoFrameCallback = function (callback) {
      const callbacks = scheduled.get(this) ?? new Set<number>()
      const id = next.call(this, (time, frame) => {
        callbacks.delete(id)
        callback(time, frame)
      })
      callbacks.add(id)
      scheduled.set(this, callbacks)
      return id
    }
    prototype.cancelVideoFrameCallback = function (id) {
      scheduled.get(this)?.delete(id)
      cancel.call(this, id)
    }
    Reflect.set(window, 'ambientCallbacks', () => [...scheduled].flatMap(([video, ids]) =>
      Array.from(ids, () => video.classList.contains('main-video') ? 'main' : 'picture')))
  })
}

const callbacks = (page: Page) => page.evaluate(() => Reflect.get(window, 'ambientCallbacks')())
const glow = (page: Page) => page.locator('.ambient-layer[data-lit]')
const color = (page: Page) => glow(page).evaluate((canvas: HTMLCanvasElement) => {
  const context = canvas.getContext('2d')!
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
  let tint = 0
  for (let i = 0; i < pixels.length; i += 4) tint += pixels[i]! - pixels[i + 2]!
  return Math.sign(tint)
})

test('the glow and bars share one sampler and follow the larger break picture through both swaps', async ({ page }) => {
  await serve(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await monitor(page)
  await page.route(/\/assets\/platform-[\w-]+\.js$/, r => r.fulfill({
    path: 'tests/browser/continuity-media.mjs', contentType: 'text/javascript',
  }))
  await page.route('https://tally.test/assets/twitch-frames.mjs', r => r.fulfill({
    path: 'tests/browser/twitch-frames.mjs', contentType: 'text/javascript',
  }))
  for (const which of ['primary', 'live']) {
    const start = '2026-01-01T12:00:00.000Z'
    const marker = which === 'live' ? '' :
      '#EXT-X-DATERANGE:ID="test",CLASS="twitch-stitched-ad",START-DATE="' + start + '",DURATION=32\n'
    const body = readFileSync(directory + which + '.m3u8', 'utf8').replace('#EXT-X-ENDLIST', '')
      .replaceAll('live.mp4', 'live.mp4?fixture=1').replaceAll('2.000000,', which === 'live' ? '2.000000,live' : '2.000000,')
      .replace('#EXTINF:', marker + '#EXT-X-PROGRAM-DATE-TIME:' + start + '\n#EXTINF:')
    const bytes = readFileSync(directory + which + '.mp4')
    await page.route('**/fixture/clock/' + which + '.m3u8*', r => r.fulfill({ body }))
    await page.route('**/fixture/clock/' + which + '.mp4', r => {
      const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(r.request().headers().range!)!
      return r.fulfill({ status: 206, body: bytes.subarray(Number(first), Number(last) + 1),
        headers: { 'content-range': 'bytes ' + first + '-' + last + '/' + bytes.byteLength } })
    })
  }
  await page.goto('/#/live/twitchdev')
  const swap = button(page, 'Swap pictures')
  await expect(swap).toBeVisible()
  await page.locator('.main-video').evaluate((v: HTMLVideoElement) => { v.playbackRate = 0.4 })
  await button(page, 'Player settings').click()
  // Picture startup can still have its one-shot verification queued when playback starts.
  await expect.poll(() => callbacks(page)).toEqual([])
  await page.getByLabel('Ambient mode', { exact: true }).check()
  await page.keyboard.press('Escape')
  await expect(page.locator('.ambient-bars canvas[data-lit]')).toHaveCount(1)
  await expect.poll(() => callbacks(page)).toEqual(['picture'])
  await expect.poll(() => color(page)).toBe(-1)
  await swap.click()
  await expect.poll(() => callbacks(page)).toEqual(['main'])
  await expect.poll(() => color(page)).toBe(1)
  await swap.click()
  await expect.poll(() => callbacks(page)).toEqual(['picture'])
  await expect.poll(() => color(page)).toBe(-1)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(() => callbacks(page)).toEqual([])
  await expect(glow(page)).toHaveCount(0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect.poll(() => callbacks(page)).toEqual(['picture'])
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect.poll(() => callbacks(page)).toEqual([])
  await expect(page.locator('.ambient-glow, .ambient-bars')).toHaveCount(0)
  await expect(button(page, 'Return to channel')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
})
