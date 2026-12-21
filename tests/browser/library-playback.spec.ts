import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serve } from './fixture'

const reads = (page: Page) => page.evaluate(() =>
  Reflect.get(window, 'mediaVisits') as { hostname: string, pathname: string, range: string | null }[])
const clock = (page: Page) => page.locator('.player video').evaluate((v: HTMLVideoElement) => ({
  time: v.currentTime, frames: v.getVideoPlaybackQuality().totalVideoFrames, width: v.videoWidth,
  playing: !v.paused && v.readyState > 1, local: v.currentSrc.startsWith('blob:'),
}))

for (const dir of ['dist', 'build']) {
  test(dir + ' opens a recording at its timestamp and switches to a clip without extra player input', async ({ page }) => {
    await serve(page, dir)
    await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    await page.goto('/')
    const open = async (link: string) => {
      const field = page.getByLabel('Channel or Twitch link')
      await field.fill(link)
      await field.press('Enter')
    }
    await open('https://www.twitch.tv/videos/123?t=9s')
    await expect.poll(async () => (await clock(page)).frames, { timeout: 3000 }).toBeGreaterThan(5)
    expect(await clock(page)).toMatchObject({ playing: true, local: true, width: 192 })
    expect((await clock(page)).time).toBeGreaterThanOrEqual(9)
    expect((await reads(page)).some(r => r.hostname === 'd2nvs31859zcd8.cloudfront.net' && r.range)).toBe(true)
    await open('https://clips.twitch.tv/Example')
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['123', 'Example'])
    await expect.poll(async () => (await clock(page)).frames).toBeGreaterThan(5)
    expect(await clock(page)).toMatchObject({ playing: true, local: true, width: 192 })
    // Nothing here lists a title, so Twitch's page is read once for each of them. The clip plays from its own file.
    await expect.poll(async () => (await reads(page)).filter(r => r.hostname === 'www.twitch.tv').map(r => r.pathname)).toEqual(['/videos/123', '/clip/Example'])
    expect((await reads(page)).filter(r => r.hostname !== 'www.twitch.tv').at(-1)).toMatchObject({ hostname: 'd1ndex63qxojbr.cloudfront.net', range: 'bytes=0-524287' })
    await expect(page.locator('.player iframe, .player-message, .edge')).toHaveCount(0)
    expect(await page.evaluate(() => JSON.stringify([location.href, history.state, document.title,
      localStorage, sessionStorage, document.body.innerHTML]))).not.toMatch(/clip-signature|recording-signature|token=|nauth=/)
  })
}

for (const path of ['video/123', 'clip/Example']) {
  test('declined guest playback for ' + path + ' stops before any playlist or MP4', async ({ page }) => {
    await serve(page)
    await page.addInitScript(() => {
      Reflect.set(window, 'mediaPage', true)
      Reflect.set(window, 'forbidden', true)
    })
    await page.goto('/#/' + path)
    await expect(page.getByText('Couldn’t load video')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open video link' })).toHaveCount(0)
    // A refused recording is looked up on its page once, for the public archive. A refused clip has none.
    expect((await reads(page)).map(r => r.hostname)).toEqual(['gql.twitch.tv', ...path.startsWith('video') ? ['www.twitch.tv'] : []])
    expect((await clock(page)).frames).toBe(0)
    await expect(page.locator('.player iframe')).toHaveCount(0)
  })
}

test('a channel removed from History stays out of it when its player closes', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/lake')
  await expect.poll(async () => (await clock(page)).playing).toBe(true)
  await page.evaluate(() => { location.hash = '#/library/history' })
  const card = page.locator('main .media-card')
  await expect(card.locator('.tile')).toHaveAttribute('href', '#/live/lake')
  await expect(page.locator('.watch.mini video.main-video')).toHaveJSProperty('paused', false)
  await card.getByRole('button', { name: /^Options for/ }).click()
  await page.getByRole('button', { name: 'Remove from history', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'No recent plays' })).toBeVisible()
  const video = page.locator('.watch.mini video.main-video')
  await video.evaluate((v: HTMLVideoElement) => v.pause())
  await video.evaluate((v: HTMLVideoElement) => v.play())
  await expect(card).toHaveCount(0)
  await page.getByRole('button', { name: 'Close mini player' }).click()
  await expect(page.locator('.player video')).toHaveCount(0)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  await expect(card).toHaveCount(0)
})
