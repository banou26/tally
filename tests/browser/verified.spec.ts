import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

test('the partner badge belongs to the channel even when the broadcast is omitted from recommendations', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => { Object.assign(window, { catalogPage: true, channelPage: true }) })
  await page.route('https://gql.twitch.tv/gql', request => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID, Content-Type' }
    if (request.request().method() === 'OPTIONS') return request.fulfill({ headers, status: 204 })
    const { variables } = request.request().postDataJSON()
    const user = {
      login: variables.login, displayName: variables.login.toUpperCase(), roles: { isPartner: variables.login === 'studio' },
      stream: { type: 'live', title: 'Excluded broadcast', game: { slug: 'slots' } },
    }
    return request.fulfill({ headers, json: { data: { user, users: [user] } } })
  })
  await page.goto('/studio')
  const heading = page.locator('.channel-copy h1')
  await expect(heading.getByRole('img', { name: 'Verified' })).toBeVisible({ timeout: 1800 })
  await expect(heading).toHaveText('STUDIO')
  await expect(page.getByText('Excluded broadcast')).toHaveCount(0)
  await page.keyboard.press('Alt+t')
  await page.getByRole('button', { name: 'Channel details' }).click()
  await expect(page.locator('.stream-overlay .verified')).toBeVisible()
  await page.keyboard.press('Escape')
  const input = page.getByRole('combobox', { name: 'Channel or Twitch link' })
  await input.fill('@lake')
  await input.press('Enter')
  await expect(heading).toHaveText('LAKE')
  await expect(heading.getByRole('img', { name: 'Verified' })).toHaveCount(0)
  await expect(page.getByText('Excluded broadcast')).toHaveCount(0)
})

const listing = async (page: Page, stream: object | (() => object | null)) => {
  await page.route('https://static-cdn.jtvnw.net/**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"></svg>',
  }))
  await page.route('https://gql.twitch.tv/gql', request => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID, Content-Type' }
    if (request.request().method() === 'OPTIONS') return request.fulfill({ headers, status: 204 })
    const user = { login: 'studio', displayName: 'Studio', profileImageURL: 'https://static-cdn.jtvnw.net/jtv_user_pictures/listed.png', stream: typeof stream === 'function' ? stream() : stream }
    return request.fulfill({ headers, json: { data: /query TallyChannel\b/.test(request.request().postDataJSON().query) ? { user } : {} } })
  })
}
const pageReads = (page: Page) => page.evaluate(() =>
  Reflect.get(window, 'mediaVisits').filter((visit: { hostname: string }) => visit.hostname === 'www.twitch.tv').length)

/** Twitch's watch page for a live channel. Tally's listing leaves the title of a stream in a hidden category out. */
const watchPage = (title: string) => '<script type="application/ld+json">' + JSON.stringify({ '@graph': [
  { '@type': 'ProfilePage', mainEntity: { '@type': 'Person', name: 'Studio', url: 'https://www.twitch.tv/studio',
    image: 'https://static-cdn.jtvnw.net/jtv_user_pictures/page.png' } },
  { '@type': 'VideoObject', url: 'https://www.twitch.tv/studio', description: title, publication: { '@type': 'BroadcastEvent', isLiveBroadcast: true } },
] }) + '</script>'
const unlisted = { type: 'live', title: 'Excluded broadcast', viewersCount: 18, createdAt: '2026-10-23T00:00:00Z', game: { slug: 'slots' } }
const openUnlisted = async (page: Page) => {
  await serve(page)
  await page.addInitScript(markup => { Object.assign(window, { catalogPage: true, channelPage: true, published: { markup }, pageDelay: 700 }) }, watchPage('Night painting at the lake'))
  await listing(page, unlisted)
  await page.goto('/studio')
  const info = page.locator('.channel-info.toolbar')
  await expect(info).toContainText('Night painting at the lake', { timeout: 3500 })
  await expect(info.locator('.viewers')).toHaveText('18')
  await expect(info.locator('time')).toHaveAttribute('datetime', '2026-10-23T00:00:00Z')
  return info
}

test('a channel whose listing leaves its title out gets it from Twitch\u2019s page', async ({ page }) => {
  const info = await openUnlisted(page)
  await expect(info.locator('.avatar img').first()).toHaveAttribute('src', /page\.png$/)
  await expect(page.getByText('Excluded broadcast')).toHaveCount(0)
  expect(await pageReads(page)).toBe(1)
  // The title came after playback had started. History has to learn it too.
  await page.evaluate(() => { location.hash = '#/library/history' })
  const card = page.locator('main .media-card')
  await expect(card).toContainText('Night painting at the lake')
  await expect(card.locator('.avatar img')).toHaveAttribute('src', /page\.png$/)
})

test('a channel opened again shows the title of its new stream, not the one it had before', async ({ page }) => {
  const info = await openUnlisted(page)
  await page.getByRole('link', { name: 'Tally home' }).click()
  await expect(page.locator('video.main-video')).toHaveCount(0)
  await page.evaluate(markup => Reflect.set(window, 'published', { markup }), watchPage('Morning sketches'))
  await page.evaluate(() => { location.hash = '#/live/studio' })
  await expect(info).toContainText('Morning sketches', { timeout: 3500 })
  await expect(page.getByText('Night painting at the lake')).toHaveCount(0)
})

test('a channel that went offline does not keep the title and category of its finished stream', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => { Object.assign(window, { catalogPage: true, channelPage: true }) })
  let live = true
  await listing(page, () => live ? { type: 'live', title: 'Summer at the lake', viewersCount: 18, game: { slug: 'art', displayName: 'Art' } } : null)
  await page.goto('/studio')
  const info = page.locator('.channel-info.toolbar')
  await expect(info).toContainText('Summer at the lake')
  await page.getByRole('link', { name: 'Tally home' }).click()
  await expect(page.locator('video.main-video')).toHaveCount(0)
  live = false
  await page.evaluate(() => { Reflect.set(window, 'playlistStatus', 404); location.hash = '#/live/studio' })
  await expect(page.getByText('Channel is offline')).toBeVisible()
  await expect(info).toContainText('Studio')
  await expect(info.locator('.avatar img').first()).toHaveAttribute('src', /listed\.png$/)
  await expect(info).not.toContainText('Summer at the lake')
  await expect(info.locator('.game-link')).toHaveCount(0)
  // Looking again must not bring them back, not even while it looks.
  await info.evaluate(element => new MutationObserver(() => {
    if (element.textContent?.includes('Summer at the lake')) Reflect.set(window, 'oldTitle', true)
  }).observe(element, { childList: true, characterData: true, subtree: true }))
  const lookups = () => page.evaluate(() => Reflect.get(window, 'mediaVisits').length)
  const before = await lookups()
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect.poll(lookups).toBeGreaterThan(before)
  await expect(page.getByText('Channel is offline')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'oldTitle'))).toBeUndefined()
})

test('a stream that has just begun gets its title while the listing still calls the channel offline', async ({ page }) => {
  await serve(page)
  await page.addInitScript(markup => { Object.assign(window, { catalogPage: true, channelPage: true, published: { markup } }) }, watchPage('First light'))
  await listing(page, () => null)
  await page.goto('/studio')
  await expect(page.locator('.channel-info.toolbar')).toContainText('First light', { timeout: 3500 })
})

test('the media controls keep the stream title while a channel plays in the corner', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => { Object.assign(window, { catalogPage: true, channelPage: true }) })
  await listing(page, { type: 'live', title: 'Summer at the lake', viewersCount: 18, game: { slug: 'art', displayName: 'Art' } })
  await page.goto('/studio')
  const controls = () => page.evaluate(() => {
    const { title, artist, album, artwork } = navigator.mediaSession.metadata ?? {}
    return { title, artist, album, artwork: artwork?.[0]?.src.split('/').at(-1) }
  })
  const listed = { title: 'Summer at the lake', artist: 'Studio', album: 'Art', artwork: 'listed.png' }
  await expect.poll(controls).toEqual(listed)
  await page.getByRole('link', { name: 'Browse', exact: true }).first().click()
  await expect(page.locator('.watch.mini video.main-video')).toHaveJSProperty('paused', false)
  await page.waitForTimeout(300)
  expect(await controls()).toEqual(listed)
  expect(await pageReads(page).catch(() => 0)).toBe(0)
})
