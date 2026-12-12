import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { chromium, expect } from '@playwright/test'

// Only local files are intercepted. Each target gets a fresh profile without any accounts.
const targets = process.argv.slice(2)
const mode = targets[0]?.startsWith('--') ? targets.shift() : '--local'
if (!['--local', '--site', '--fkn'].includes(mode)) throw Error('Choose --local, --site or --fkn')
if (!targets.length || targets.some(path => !/^(?:live|clip|video)\/[\w-]+$/.test(path))) {
  throw Error('Pass one or more public targets such as live/channel or video/123')
}

const files = (page, origin, directory) => page.route(origin + '/**', request => {
  const { pathname } = new URL(request.request().url())
  const path = resolve(directory, pathname === '/' ? 'index.html' : '.' + pathname)
  const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
  if (!path.startsWith(resolve(directory) + sep) || !existsSync(path)) return request.fulfill({ status: 404, headers })
  return request.fulfill({ path, headers })
})

const open = async (page, path) => {
  const options = { waitUntil: 'domcontentloaded', timeout: 15_000 }
  if (mode !== '--fkn') {
    if (mode === '--local') await files(page, 'https://localhost', 'build')
    const origin = mode === '--local' ? 'https://localhost' : 'https://tally.fkn.app'
    await page.goto(origin + '/#/' + path, options)
    return page
  }
  // The real shell and its worker load the private build from a browser-only .test origin.
  await files(page, 'https://tally.test', 'dist')
  await page.goto('https://fkn.app/app/https:tally.test', options)
  await page.getByText(/tally\.test wants to connect to \d+ sites/).waitFor()
  await page.getByRole('button', { name: 'Allow all', exact: true }).click()
  const app = page.frameLocator('iframe[src*=".sdbx.app"]').first()
  await expect(app.locator('header')).toHaveCSS('display', 'grid', { timeout: 20_000 })
  const [kind, id] = path.split('/')
  const input = app.getByLabel('Channel or Twitch link')
  await input.fill(kind === 'live' ? id : kind === 'video' ? 'twitch.tv/videos/' + id : 'clips.twitch.tv/' + id)
  await input.press('Enter')
  await expect(app.getByTitle('Twitch player')).toHaveAttribute('src', /\.sdbx\.app&parent=fkn\.app/)
  return app
}

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'], chromiumSandbox: true, timeout: 10_000 })
try {
  for (const path of targets) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const kind = path.split('/')[0]
    try {
      page.setDefaultTimeout(8_000)
      const app = await open(page, path)
      const player = app.frameLocator('iframe[title="Twitch player"]')
      const video = player.locator('video').first()
      await video.waitFor({ state: 'attached', timeout: 15_000 })
      if (kind === 'live') await expect(app.getByText('Sign in to chat', { exact: true })).toBeVisible({ timeout: 14_000 })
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
