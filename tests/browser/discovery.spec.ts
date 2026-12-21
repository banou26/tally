import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const cdn = 'https://vod-secure.twitch.tv/demo/'
const feed = cdn + 'delivery?id=123'
const clip = cdn + 'movie/clip42'
/** Tally asks Twitch's playback service first. These pages matter once it has no answer. */
const visits = (page: Page) => page.evaluate(() => (Reflect.get(window, 'mediaVisits') as { hostname: string, pathname: string }[])
  .filter(visit => visit.hostname !== 'gql.twitch.tv').map(visit => visit.pathname))
const meta = (prop: string, value: string) => '<meta property="' + prop + '" content="' + value + '">'

for (const [name, markup, header, type] of [
  ['HTTP alternate', '', '<https://unrelated.test/player>; rel=preload, <' + feed + '>; rel="alternate"; type="application/vnd.apple.mpegurl"', 'hls'],
  ['HTML alternate', '<link href="' + feed + '" rel="alternate" type="application/x-mpegURL">', '', 'hls'],
  ['Open Graph', meta('og:video', 'https://player.twitch.tv/') + meta('og:video:type', 'text/html')
    + meta('og:video', clip) + meta('og:video:type', 'video/mp4'), '', 'mp4'],
  ['HTML video', '<video><source src="' + clip + '" type="video/mp4"></video>', '', 'mp4'],
  ['structured broadcast', '<script type="application/ld+json">' + JSON.stringify({
    '@graph': [{ '@type': 'WebPage', mainEntity: { '@type': ['VideoObject'], encodingFormat: 'video/mp4', contentUrl: clip } }],
  }) + '</script>', '', 'mp4'],
] as const) {
  test('a publisher can identify an extensionless source via ' + name, async ({ page }) => {
    await serve(page)
    await page.addInitScript(data => Reflect.set(window, 'published', data), { markup, header })
    await page.goto('/#/video/123')
    await page.getByRole('button', { name: 'Play', exact: true }).click({ timeout: 2400 })
    const video = page.locator('.player video')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(4)
    expect((await visits(page))[1]).toBe(type === 'hls' ? '/demo/delivery' : '/demo/movie/clip42')
    await expect(page.locator('iframe')).toHaveCount(0)
  })
}

test('unrelated links and HTML players cannot become a media source', async ({ page }) => {
  await serve(page)
  await page.addInitScript(data => Reflect.set(window, 'published', data), {
    markup: meta('og:video', 'https://player.twitch.tv/') + meta('og:video:type', 'video/mp4') +
      '<link rel="preload" href="' + feed + '" type="application/vnd.apple.mpegurl">' +
      '<video src="https://elsewhere.test/movie.mp4"></video>',
    header: '<' + feed + '>; rel="preload"; type="application/vnd.apple.mpegurl"',
  })
  await page.goto('/#/live/twitchdev')
  await expect(page.getByText('Stream unavailable')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open video link' })).toHaveCount(0)
  expect(await visits(page)).toEqual(['/twitchdev'])
  await expect(page.locator('iframe')).toHaveCount(0)
})
