import { resolve } from 'node:path'
import { chromium, expect } from '@playwright/test'

// Only the local build is intercepted. All Twitch traffic comes from a fresh browser context.
const targets = process.argv.slice(2)
if (!targets.length || targets.some(path => !/^(?:live|clip|video)\/[\w-]+$/.test(path))) {
  throw Error('Pass one or more public targets such as live/channel or video/123')
}
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'], chromiumSandbox: true, timeout: 10_000 })
try {
  for (const path of targets) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const kind = path.split('/')[0]
    try {
      page.setDefaultTimeout(8_000)
      await page.route('https://localhost/**', request => {
        const { pathname } = new URL(request.request().url())
        return request.fulfill({ path: resolve('build', pathname === '/' ? 'index.html' : '.' + pathname) })
      })
      await page.goto('https://localhost/#/' + path, { waitUntil: 'domcontentloaded', timeout: 10_000 })
      const player = page.frameLocator('iframe[title="Twitch player"]')
      const video = player.locator('video').first()
      await video.waitFor({ state: 'attached', timeout: 15_000 })
      if (kind === 'live') await expect(page.getByText('Sign in to chat', { exact: true })).toBeVisible({ timeout: 14_000 })
      const play = player.locator('[data-a-target="player-overlay-play-button"]')
      // Twitch draws Play before it attaches the handler. Wait for channel details before clicking.
      await player.locator('a[href*="twitch.tv/"][target="_blank"]').first().waitFor({ state: 'visible', timeout: 8_000 })
      await play.click({ timeout: 6_000 })
      const measure = () => video.evaluate(element => ({
        seconds: element.currentTime,
        width: element.videoWidth,
        frames: element.getVideoPlaybackQuality().totalVideoFrames,
      }), undefined, { timeout: 2_000 })
      const start = await measure()
      await expect.poll(async () => {
        const sample = await measure()
        return sample.width > 0 && sample.seconds > start.seconds + 1 && sample.frames > start.frames + 12
      }, { timeout: 20_000 }).toBe(true)
      console.log(kind, await measure())
    } catch (error) {
      console.error(kind, error.name, 'Playback did not advance')
      process.exitCode = 1
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
