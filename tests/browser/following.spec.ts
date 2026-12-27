import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { played, saved, serve } from './fixture'
import { image, live, nothing, video, portrait, side, pages } from '../fixtures/following'

const setup = async (page: Page, start = '/#/following', overrides: Record<string, string> = {}, rail = side) => {
  await serve(page, 'dist')
  await page.addInitScript(data => {
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'fixturePages', data.pages)
    Reflect.set(window, 'fixtureAvatar', data.avatar)
    Reflect.set(window, 'fixtureRail', data.side)
    Reflect.set(window, 'channelPage', true)
    Reflect.set(window, 'mediaPage', true)
    if (window === window.top) sessionStorage.setItem('tally.reconnect', '1')
  }, { pages: { ...pages, ...overrides }, avatar: image('me'), side: rail })
  await page.route('https://static-cdn.jtvnw.net/**', r => r.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"></svg>',
  }))
  await page.goto(start)
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
}
const followed = (login: string, status: string) => side.replaceAll('studio', login).replace('Studio', login).replace('1.8K', status)
/** With somebody offline at its end the sidebar has everybody who is live. Tally needs no other page for them then. */
const complete = side + followed('nuit', 'Offline')
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Following views' })
const visits = (page: Page) => page.evaluate(() => Reflect.get(window, 'twitchVisits').map(([url]: string[]) => new URL(url!).pathname))

const waitForCard = async (page: Page) => {
  await expect.poll(() => page.evaluate(() => typeof Reflect.get(window, 'releaseCard'))).toBe('function')
}
const releaseCard = (page: Page, revoked = false) => page.evaluate(revoked => {
  Reflect.set(window, 'cardRevoked', revoked)
  Reflect.deleteProperty(window, 'holdCard')
  Reflect.get(window, 'releaseCard')()
}, revoked)

test('the sidebar keeps followed channels live when Twitch counts viewers in another language', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'fixtureFollows', { lune: 'off', hoshi: 'off', nuit: 'off' }))
  await setup(page, '/#/following', {}, followed('lune', '1,2\u00a0k') + followed('hoshi', '1.2万') + followed('nuit', 'Hors ligne'))
  const count = (login: string) => page.locator('.rail-row[href="#/live/' + login + '"] .rail-count')
  await expect(count('lune')).toHaveText('1.2K')
  await expect(count('hoshi')).toHaveText('12K')
  await expect(page.locator('.rail-row[href="#/live/nuit"]')).toBeVisible()
  await expect(count('nuit')).toHaveCount(0)
  // The watch page starts with the same count.
  await page.locator('.rail-row[href="#/live/lune"]').click()
  await expect(page.locator('.channel-info .viewers')).toHaveText('1.2K')
})

test('connected recording cards wait for confirmed chapters and leave the original resume point alone', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'catalogPage', true))
  await setup(page, '/#/following/videos')
  const titles: string[] = []
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID,Content-Type' }
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = request.postDataJSON()
    if (!query.includes('TallyVideo(')) return route.fulfill({ headers, json: { data: {} } })
    titles.push(variables.id)
    const moments = { edges: [{ node: { positionMilliseconds: 4000, description: 'Brushes' } }] }
    return route.fulfill({ headers, json: { data: { video: { id: variables.id, lengthSeconds: 20, moments } } } })
  })
  const card = page.locator('main .following-video').filter({ has: page.locator('a.tile[href="#/video/100?t=10s"]') }).first()
  await expect(card).toBeVisible()
  const chapters = card.getByRole('button', { name: /Chapters for/ })
  await expect(chapters).toHaveCount(0)
  expect(titles).toEqual([])
  await card.locator('.tile').focus()
  await expect(chapters).toContainText('1')
  await chapters.click()
  const link = card.getByRole('link', { name: /Brushes/ })
  await expect(link).toHaveAttribute('href', '#/video/100?t=4s')
  await page.keyboard.press('Escape')
  await expect(card.locator('.tile')).toHaveAttribute('href', '#/video/100?t=10s')
  await chapters.click()
  await expect(link).toBeVisible()
  expect(titles).toEqual(['100'])
})

test('a failed chapter read can recover on the next visit to a card, and a confirmed empty result stays hidden', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'catalogPage', true))
  await setup(page, '/#/following/videos')
  const card = page.locator('main .following-video').filter({ has: page.locator('a.tile[href="#/video/100?t=10s"]') }).first()
  const action = card.getByRole('button', { name: /Chapters for/ })
  const calls: string[] = []
  await page.route('https://gql.twitch.tv/gql', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID,Content-Type' }
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = request.postDataJSON()
    if (!query.includes('TallyVideo(')) return route.fallback()
    calls.push(variables.id)
    return route.fulfill({ headers, status: calls.length === 1 ? 503 : 200,
      json: { data: { video: { id: variables.id, lengthSeconds: 20, moments: { edges: [] } } } } })
  })
  const visit = async () => {
    const answer = page.waitForResponse(r => r.url() === 'https://gql.twitch.tv/gql' && r.request().postData()?.includes('TallyVideo(') === true,
      { timeout: 5000 })
    await card.dispatchEvent('pointerenter')
    // The failed response body is cancelled as soon as its status arrives.
    await answer
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    await expect(action).toHaveCount(0)
  }
  await visit()
  await visit()
  await card.locator('.tile').focus()
  expect(calls).toEqual(['100', '100'])
})

test('a slow later card does not hold back the first live rows, their menus, or the account avatar', async ({ page }) => {
  const content = Array.from({ length: 15 }, (_, i) => live('room' + i, 'Painting ' + i, 'Room' + i)).join('')
  await page.addInitScript(() => Reflect.set(window, 'holdCard', '/room6'))
  await setup(page, '/#/directory/all', { '/directory/all': content }, complete)
  await waitForCard(page)
  const rows = page.locator('main .stream-card')
  await expect(rows).toHaveCount(6, { timeout: 1500 })
  await expect(page.getByRole('button', { name: 'User menu' }).locator('img')).toHaveAttribute('src', image('me'))
  const options = rows.first().getByRole('button', { name: 'More about Room0' })
  await options.click()
  const link = rows.first().getByRole('link', { name: 'View channel' })
  await expect(link).toHaveAttribute('href', '#/channel/room0')
  await releaseCard(page)
  await expect(rows).toHaveCount(15)
  await expect(link).toBeVisible()
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
  expect(await visits(page)).toEqual(['/directory', '/directory/all'])
})

test('the first Following recordings are usable before the last batch, and revoked access discards them', async ({ page }) => {
  const list = '/directory/following/videos'
  const rows = Array.from({ length: 15 }, (_, i) => video(100 + i, '')).join('')
  await page.addInitScript(() => Reflect.set(window, 'holdCard', '/videos/106'))
  await setup(page, '/#/following/videos', { [list]: rows })
  await waitForCard(page)
  await expect(page.locator('main .following-video')).toHaveCount(6, { timeout: 1500 })
  await expect(page.locator('main .media-title').first()).toHaveText('Cloud study 100')
  await expect(page.locator('main .expand-row')).toHaveCount(0)
  await releaseCard(page, true)
  await expect(page.getByText('Twitch access declined.')).toBeVisible()
  await expect(page.locator('.following-video,.profile-menu img,iframe.catalog-source')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('Cloud study 100')
})

test('a return to a recent Following tab shows its last results while a fresh read is pending', async ({ page }) => {
  const list = '/directory/following/videos'
  await setup(page, '/#/following/videos')
  const cards = page.locator('main .following-video')
  await expect(cards).toHaveCount(4)
  await tabs(page).getByText('Categories').click()
  await expect(page.locator('main .category')).toHaveCount(2)
  await page.evaluate(({ list, next }) => {
    Reflect.set(window, 'holdCard', '/videos/205')
    Reflect.get(window, 'fixturePages')[list] = next
  }, { list, next: video(205, '', 'New recording') })
  await tabs(page).getByText('Videos').click()
  await waitForCard(page)
  await expect(cards).toHaveCount(4, { timeout: 1500 })
  await expect(page.getByRole('status', { name: 'Loading Following' })).toHaveCount(0)
  await releaseCard(page)
  await expect(cards).toHaveCount(1)
  await expect(cards).toContainText('New recording')
  await expect(page.locator('body')).not.toContainText('Cloud study 100')
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('recording')
})

test('Following Videos can close and restore Continue watching without forgetting its saved position', async ({ page }) => {
  await setup(page, '/#/following/videos')
  const main = page.locator('main')
  const before = await visits(page)
  const heading = main.getByRole('heading', { name: 'Continue watching' })
  await expect(heading).toBeVisible()
  await main.getByRole('button', { name: 'Hide Continue watching' }).click()
  await expect(heading).toHaveCount(0)
  await expect(main.getByRole('heading', { name: 'Latest videos' })).toBeVisible()
  await expect(main.locator('a[href="#/video/100?t=10s"]')).toHaveCount(0)
  const show = main.getByRole('button', { name: 'Show Continue watching' })
  await expect(show).toBeFocused()
  await show.press('Enter')
  await expect(heading).toBeVisible()
  await expect(main.locator('.tile[href="#/video/100?t=10s"]')).toBeVisible()
  expect(await visits(page)).toEqual(before)
  await main.getByRole('button', { name: 'Hide Continue watching' }).click()
  await tabs(page).getByText('Live').click()
  await tabs(page).getByText('Videos').click()
  await expect(show).toBeVisible()
  await main.getByRole('button', { name: 'Customize' }).click()
  await page.getByRole('switch', { name: 'Continue watching' }).click()
  await page.keyboard.press('Escape')
  await expect(heading).toBeVisible()
})

test('recordings open where the viewer left them in Tally, or on Twitch if they got further there', async ({ page }) => {
  const earlier = Array.from({ length: 8 }, (_, i) => played(i + 1, 'Earlier ' + (i + 1), 5, 25))
  await saved(page, Object.assign(played(100, 'Cloud study 100', 3, 15), played(101, 'Cloud study 101', 7, 35), ...earlier))
  await setup(page, '/#/following/videos')
  const shelf = (title: string) => page.locator('main .recording-shelf').filter({ has: page.getByRole('heading', { name: title }) })
  const resume = shelf('Continue watching')
  await expect(resume.locator('.tile').first()).toHaveAttribute('href', '#/video/101?t=7s')
  await expect(resume.locator('.tile').nth(1)).toHaveAttribute('href', '#/video/100?t=10s')
  const card = shelf('Latest videos').locator('.media-card').filter({ hasText: 'Cloud study 101' })
  await expect(card.locator('.tile')).toHaveAttribute('href', '#/video/101?t=7s')
  await expect(card.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '35')
  // The latest videos stay in reach below the unfinished ones.
  await expect(resume.locator('.tile')).toHaveCount(8)
  await resume.getByRole('link', { name: 'All', exact: true }).click()
  await expect(page.locator('main .media-card')).toHaveCount(10)
})

test('the calendar keeps Continue watching when Twitch has no new videos', async ({ page }) => {
  await saved(page, played(111, 'Earlier broadcast', 7, 35))
  await setup(page, '/#/following/videos', { '/directory/following/videos': nothing.videos })
  const resume = page.locator('main .tile[href="#/video/111?t=7s"]')
  await expect(resume).toBeVisible()
  await page.getByRole('button', { name: 'Calendar view' }).click()
  await expect(resume).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Continue watching' })).toBeVisible()
})

test('the recording timeline groups local dates, keeps undated entries and filters without another account read', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 21, 15, 0))
  const dated = (id: number, day: string, title: string) => video(id, '', title).replace('Dec 19, 2026', day)
  const cards = [
    dated(12, 'Dec 20, 2026', 'Evening sky'), dated(13, 'Dec 21, 2026', 'Clouds'),
    dated(14, 'Dec 21, 2026', 'Blue sky'), dated(15, 'Winter', 'Winter'),
    dated(16, 'Dec 17, 2026', 'Riverbank'), dated(17, 'Dec 19, 2026', 'Night sky'),
  ]
  await setup(page, '/#/following/videos', { '/directory/following/videos': cards.join('') })
  const main = page.locator('main')
  const timeline = main.getByRole('button', { name: 'Timeline view' })
  await expect(main.locator('.media-title')).toHaveCount(6)
  const before = await visits(page)
  await timeline.click()
  await expect(timeline).toHaveAttribute('aria-pressed', 'true')
  const groups = main.locator('[data-day]')
  await expect(groups).toHaveCount(5)
  await expect(groups.first().getByRole('heading')).toHaveText('Today')
  await expect(groups.first().locator('.media-title')).toHaveText(['Clouds', 'Blue sky'])
  await expect(groups.nth(1).getByRole('heading')).toHaveText('Yesterday')
  await expect(groups.last()).toContainText('Date unavailable')
  await main.getByLabel('Sort recordings').selectOption('oldest')
  await expect(groups.first()).toContainText('Riverbank')
  await expect(groups.nth(3).locator('.media-title')).toHaveText(['Blue sky', 'Clouds'])
  await expect(groups.last()).toContainText('Winter')
  const search = main.getByLabel('Search recordings')
  await search.fill('sky')
  await expect(main.locator('.media-title')).toHaveText(['Night sky', 'Evening sky', 'Blue sky'])
  await main.getByRole('button', { name: 'Date range' }).click()
  await main.getByLabel('From', { exact: true }).fill('2026-12-20')
  await main.getByLabel('To', { exact: true }).fill('2026-12-20')
  await expect(main.locator('.media-title')).toHaveText(['Evening sky'])
  await main.getByLabel('To', { exact: true }).fill('2026-12-19')
  await expect(main.getByRole('alert')).toBeVisible()
  await main.getByRole('button', { name: 'Clear dates' }).click()
  await search.fill('no matches')
  await expect(main.getByText('No matching recordings.')).toBeVisible()
  await main.getByRole('button', { name: 'Clear filters' }).click()
  await expect(main.locator('.media-title')).toHaveCount(6)
  for (const width of [970, 740, 390, 320, 280]) {
    await page.setViewportSize({ width, height: 800 })
    expect(await main.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect((await main.locator('.recording-toolbar').boundingBox())!.height).toBeLessThan(100)
    await expect(main.getByLabel('From', { exact: true })).toBeInViewport({ ratio: 1 })
  }
  await main.getByRole('button', { name: 'Grid view' }).click()
  await expect(groups).toHaveCount(0)
  await expect(main.locator('.media-title').first()).toHaveText('Evening sky')
  expect(await visits(page)).toEqual(before)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('sky')
})

test('Recent broadcasts and Library Continue use their own recording views', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 21, 15))
  await page.addInitScript(() => Reflect.set(window, 'fixtureLanguage', 'de-DE'))
  await setup(page, '/#/live/studio', {
    '/studio/videos': '<div data-a-target="video-tower-card-0">' + video(501, '').replace('Dec 19, 2026', '5. Nov. 2026') +
      video(502, '').replace('Dec 19, 2026', '19. Dez. 2026') + '</div>',
  })
  const shelf = page.getByRole('region', { name: 'Channel videos' })
  await shelf.getByRole('button', { name: 'Recent broadcasts' }).click()
  await shelf.getByRole('button', { name: 'Timeline view' }).click()
  const days = shelf.locator('[data-day]')
  await expect(days.first()).toHaveAttribute('data-day', '2026-12-19')
  await expect(days.last()).toHaveAttribute('data-day', '2026-11-05')
  expect((await visits(page)).filter((path: string) => path === '/studio/videos')).toHaveLength(1)
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Timeline view' }).click()
  await expect(page.locator('main [data-day] .tile').first()).toHaveAttribute('href', '#/video/100?t=10s')
})

test('the timeline merges a replay from both shelves', async ({ page }) => {
  const source = '<section><header><h3 data-a-target="followed-videos-continue-watching-header">Continue Watching</h3></header>' +
    '<div>' + video(304, '50') + '</div><header><h3 data-a-target="followed-videos-header">Latest</h3></header>' +
    '<div>' + video(304, '') + video(305, '').replace('Dec 19', 'Dec 18') + '</div></section>'
  await setup(page, '/#/following/videos', { '/directory/following/videos': source })
  await page.getByRole('button', { name: 'Timeline view' }).click()
  await page.getByRole('button', { name: 'Hide Continue watching' }).click()
  const day = page.locator('[data-day="2026-12-19"]')
  await expect(day.locator('.tile')).toHaveAttribute('href', '#/video/304?t=10s')
  await expect(day.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
  await expect(page.locator('.media-title').filter({ hasText: 'Cloud study 304' })).toHaveCount(1)
  await day.locator('.tile').hover()
  await expect(day.locator('video')).toHaveAttribute('data-playing', 'true')
  await day.locator('.tile').click()
  await expect(page).toHaveURL(/#\/video\/304\?t=10s$/)
})

test('leaving a partially painted list cannot cache it or leak it after logout', async ({ page }) => {
  const list = '/directory/following/videos'
  const contents = Array.from({ length: 10 }, (_, i) => video(600 + i, '50')).join('')
  await page.addInitScript(() => Reflect.set(window, 'holdCard', '/videos/606'))
  await setup(page, '/#/following/videos', { [list]: contents })
  await waitForCard(page)
  await expect(page.locator('.following-video')).toHaveCount(6)
  await tabs(page).getByText('Categories').click()
  await expect(page.locator('main .category')).toHaveCount(2)
  await releaseCard(page)
  await page.evaluate(() => Reflect.set(window, 'stalled', true))
  await tabs(page).getByText('Videos').click()
  await expect(page.getByRole('status', { name: 'Loading Following' })).toBeVisible()
  await expect(page.locator('.following-video')).toHaveCount(0)
  await page.getByRole('button', { name: 'User menu' }).click()
  await page.getByRole('button', { name: 'Log Out' }).click()
  await expect(page.getByText('Sign in to see followed channels')).toBeVisible()
  await expect(page.locator('.profile-menu img, .catalog-source, .category')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('Cloud study')
})

test('co-stream cards put localized verification badges next to their own names, even in a narrow grid', async ({ page }) => {
  const badge = '<svg role="img"><title>Vérifié</title></svg>'
  const pair = live('canniny', 'Two players', 'Canniny' + badge + ' avec Zumi' + badge)
  await setup(page, '/#/directory/all', { '/directory/all': pair })
  const author = page.locator('main .stream-card .video-owner')
  await expect(author).toHaveText('Canniny avec Zumi')
  const checks = author.getByRole('img', { name: 'Verified' })
  await expect(checks).toHaveCount(2)
  await expect(author.locator('.verified-name')).toHaveText(['Canniny', ' avec Zumi'])
  await expect(author.getByTitle('Canniny avec Zumi')).toBeVisible()
  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 780 })
    expect(await author.evaluate(el => {
      const box = el.getBoundingClientRect()
      return [...el.querySelectorAll('.verified')].every(svg => {
        const mark = svg.getBoundingClientRect()
        return mark.width > 8 && mark.left >= box.left && mark.right <= box.right + 1
      })
    })).toBe(true)
  }
})

test('the connected directory reads the actual name, avatar, tag, category and sidebar in one attachment', async ({ page }) => {
  await setup(page, '/#/directory/all', {}, complete)
  const card = page.locator('main .stream-card').first()
  await expect(card.locator('.video-owner')).toHaveText('OpenArt', { timeout: 2200 })
  await expect(card.getByRole('img', { name: 'Verified' })).toBeVisible()
  await expect(card.locator('.card-copy strong')).toHaveText('Drawing outdoors')
  await expect(card.locator('.avatar img')).toHaveAttribute('src', image('openart'))
  await expect(card.getByRole('link', { name: 'Art', exact: true })).toHaveAttribute('href', '#/directory/game/art')
  await card.getByRole('button', { name: 'More about OpenArt' }).click()
  await expect(card.getByRole('link', { name: 'Painting' })).toBeVisible()
  await page.keyboard.press('Escape')
  const rail = page.getByRole('navigation', { name: 'Channels' })
  await expect(rail.locator('a[href="#/live/studio"]')).toHaveAccessibleName(/Studio.*Art.*1800 viewers/)
  await expect(rail.locator('a[href="#/live/other"]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'User menu' }).locator('img')).toHaveAttribute('src', image('me'))
  expect(await visits(page)).toEqual(['/directory', '/directory/all'])
  await expect(page.locator('.catalog-source')).toHaveCount(0)
})

test('Following loads only the selected page and separates recommendations from follows', async ({ page }) => {
  await page.setViewportSize({ width: 1574, height: 1253 })
  await setup(page)
  const nav = tabs(page)
  const main = page.locator('main')
  await expect(nav.getByRole('link')).toHaveText(['Overview', 'Live', 'Timeline', 'Videos', 'Categories', 'Channels'], { timeout: 1800 })
  await expect(nav.locator('[aria-current=page]')).toHaveText('Overview')
  const followedTile = main.locator('.featured')
  await expect(followedTile).toContainText('Studio')
  await expect(followedTile.locator('.featured-name')).toHaveText('Studio')
  await expect(followedTile.getByRole('img', { name: 'Verified' })).toBeVisible()
  await expect(followedTile).not.toContainText('Other')
  await expect(main.locator('.streams .tile[href="#/live/studio"]')).toHaveCount(0)
  await expect(main.getByRole('heading', { name: 'Recommended channels' })).toBeVisible({ timeout: 1200 })
  const recommendedTile = main.locator('.stream-card').first()
  await expect(recommendedTile).toContainText('Other')
  await expect(recommendedTile.getByRole('img', { name: 'Verified' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Followed Channels' })).not.toContainText('Other')
  await expect(main.getByRole('heading', { name: 'Continue Watching' })).toBeVisible()
  await expect(main.getByRole('heading', { name: 'Latest videos' })).toBeVisible()
  expect(await visits(page)).toEqual(['/directory', '/directory/following'])
  await nav.getByText('Live').click()
  await expect(main.locator('.tile')).toHaveCount(1)
  await expect(main).toContainText('Plein air')
  await nav.getByText('Categories').click()
  await expect(main.locator('.category')).toHaveCount(2)
  await expect(main.locator('.category').first()).toHaveAttribute('href', '#/directory/game/art')
  await nav.getByText('Channels').click()
  const studio = main.locator('a.person[href="#/channel/studio"]')
  await expect(studio.locator('strong')).toHaveText('Studio')
  await expect(studio.locator('strong')).toHaveAttribute('data-channel', 'studio')
  await expect(studio.getByRole('img', { name: 'Verified' })).toBeVisible()
  const channel = main.getByRole('link', { name: 'bluehour', exact: true })
  await expect(channel.getByRole('img', { name: 'Verified' })).toHaveCount(0)
  await expect(channel).toBeVisible()
  await expect(channel.locator('img')).toHaveAttribute('src', image('bluehour'))
  await expect(channel).toHaveAttribute('href', '#/channel/bluehour')
  expect(await visits(page)).toEqual(['/directory', '/directory/following', '/directory/following/live',
    '/directory/following/games', '/directory/following/channels'])
  await main.getByRole('button', { name: 'More about bluehour' }).click()
  await main.getByRole('link', { name: 'Open stream' }).click()
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await expect(page.getByRole('button', { name: 'Unfollow', exact: true })).toBeVisible()
  await page.goBack()
  await expect(nav.locator('[aria-current=page]')).toHaveText('Channels')
})

test('a partially played video resumes from the visible progress cue with no account or media URL in its link', async ({ page }) => {
  await setup(page, '/#/following/videos')
  const main = page.locator('main')
  const resume = main.getByRole('link', { name: /Cloud study 100/ }).first()
  await expect(resume).toHaveAttribute('href', '#/video/100?t=10s', { timeout: 2200 })
  await expect(main.locator('[role=progressbar]')).toHaveCount(1)
  await expect(main).toContainText('56 views')
  await expect(main).toContainText('Dec 19, 2026')
  const owner = main.locator('.following-video').first().locator('a.video-owner')
  await expect(owner.locator(':scope > span').last()).toHaveText('Studio')
  await expect(owner.getByRole('img', { name: 'Verified' })).toBeVisible()
  await expect(owner).toHaveAttribute('href', '#/channel/studio')
  await expect(main.locator('.following-video').nth(1).locator('a.video-owner').getByRole('img', { name: 'Verified' })).toHaveCount(0)
  await expect(owner.locator('img')).toHaveAttribute('src', image('studio'), { timeout: 1000 })
  await expect(main.getByRole('link', { name: /Cloud study 102/ }).first()).toHaveAttribute('href', '#/video/102')
  await resume.click()
  await expect(page).toHaveURL(/#\/video\/100\?t=10s$/)
  const videoElement = page.locator('.main-video')
  await expect(videoElement).toHaveJSProperty('paused', false)
  await expect.poll(() => videoElement.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(9.9)
  await expect(page.locator('.channel-info')).toContainText('Cloud study 100')
})

test('phone tabs and avatars keep the selection visible across width changes', async ({ page }) => {
  await setup(page, '/#/following/channels')
  const current = tabs(page).locator('[aria-current=page]')
  await expect(current).toHaveText('Channels')
  for (const width of [390, 380, 375, 335, 320, 280, 480, 516, 560, 761, 821, 1050, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(current).toBeInViewport({ ratio: 1, timeout: 1500 })
    expect(await tabs(page).evaluate(bar => bar.scrollWidth <= bar.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  await page.setViewportSize({ width: 390, height: 800 })
  for (const tab of await tabs(page).getByRole('link').all()) await expect(tab).toBeInViewport({ ratio: 1 })
  await page.getByLabel('Filter followed channels').fill('BLUE')
  await expect(page.locator('.person-card')).toHaveCount(1)
  await expect(page.locator('.person-card')).toContainText('bluehour')
})

test('followed channel cards copy Tally links and open in place without a new tab', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 })
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await setup(page, '/#/following/channels')
  const card = page.locator('.person-card').filter({ hasText: 'bluehour' })
  await expect(card).toBeVisible()
  await expect(card.locator('a[target="_blank"],a[href^="http"]')).toHaveCount(0, { timeout: 1200 })
  await card.getByRole('button', { name: 'More about bluehour' }).click()
  await card.getByRole('button', { name: 'Copy link' }).click()
  await expect(card.getByLabel('Share link')).toHaveValue('https://tally.fkn.app/bluehour')
  expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await card.getByRole('link', { name: 'Open stream' }).click()
  await expect(page).toHaveURL('https://tally.test/#/live/bluehour')
  expect(page.context().pages()).toHaveLength(1)
})

test('the active account menu clears personal lists, thumbnails and shortcuts when disconnected', async ({ page }) => {
  await setup(page, '/#/following/videos')
  await expect(page.getByText('Cloud study 100', { exact: true })).toBeVisible()
  const menu = page.getByRole('button', { name: 'User menu' })
  await expect(menu.locator('img')).toHaveAttribute('src', image('me'))
  await menu.click()
  const open = page.getByRole('group', { name: 'User menu' })
  await expect(open.getByRole('link', { name: 'Followed videos' })).toHaveAttribute('href', '#/following/videos')
  await expect(open.getByRole('button', { name: 'Log Out' })).toBeVisible()
  await open.getByRole('button', { name: 'Log Out' }).click()
  await expect(page.getByText('Sign in to see followed channels')).toBeVisible()
  await expect(menu.locator('img')).toHaveCount(0)
  await expect(page.locator('.following-video,.catalog-source')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('Cloud study 100')
  await page.keyboard.press('/')
  await page.getByRole('combobox').fill('studio')
  await expect(page.getByRole('option', { name: /^Studio/ })).toHaveCount(0)
  expect(await page.evaluate(() => [sessionStorage.length, localStorage.length])).toEqual([0, 0])
})

test('followed channels fill the available width in row order and remember custom rows and columns', async ({ page }) => {
  await page.setViewportSize({ width: 2200, height: 920 })
  const people = Array.from({ length: 26 }, (_, i) => portrait('painter' + i))
  await setup(page, '/#/following/channels', { '/directory/following/channels': people.join('') })
  const names = page.locator('main .person strong')
  await expect(names).toHaveCount(24)
  const columns = () => names.evaluateAll(nodes => nodes.filter(n =>
    Math.abs(n.getBoundingClientRect().y - nodes[0]!.getBoundingClientRect().y) < 3).length)
  await expect.poll(columns).toBeGreaterThanOrEqual(2)
  await page.getByLabel('Channels per row').selectOption('2')
  await expect.poll(columns).toBe(2)
  await page.getByLabel('Rows per page').fill('3')
  await expect(names).toHaveText(['painter0', 'painter1', 'painter2', 'painter3', 'painter4', 'painter5'])
  const cells = await names.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()))
  expect(cells[1].x).toBeGreaterThan(cells[0].x)
  expect(cells[2].x).toBe(cells[0].x)
  expect(cells[2].y).toBeGreaterThan(cells[1].y)
  await page.getByRole('button', { name: 'Show more rows' }).click()
  await expect(names).toHaveCount(12)
  await page.reload()
  await expect(page.getByLabel('Channels per row')).toHaveValue('2')
  await expect(page.getByLabel('Rows per page')).toHaveValue('3')
  await page.setViewportSize({ width: 320, height: 780 })
  await expect.poll(columns).toBe(1)
  await page.getByLabel('Filter followed channels').fill('painter22')
  await expect(names).toHaveText(['painter22'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(await page.evaluate(() => localStorage.getItem('tally.prefs'))).not.toContain('painter')
})

test('channel paging reaches follows beyond the first lazy viewport and can find the last name', async ({ page }) => {
  const list = '/directory/following/channels'
  const people = Array.from({ length: 43 }, (_, i) => portrait('painter' + i))
  await page.addInitScript(batches => Reflect.set(window, 'followingBatches', batches), {
    [list]: [people.slice(15, 30).join(''), people.slice(30).join('')],
  })
  await setup(page, '/#/following/channels', { [list]: people.slice(0, 15).join('') })
  const cards = page.locator('main .person')
  await expect(cards).toHaveCount(24)
  await page.locator('main').getByRole('button', { name: 'Show more' }).click()
  await expect(cards).toHaveCount(43)
  await page.getByLabel('Filter followed channels').fill('painter42')
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('painter42')
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
})

test('a slow continuation leaves the first follows usable and a stalled next page can be retried', async ({ page }) => {
  const list = '/directory/following/channels'
  const people = Array.from({ length: 27 }, (_, i) => portrait('ink' + i))
  await page.addInitScript(batches => Object.assign(window, { followingBatches: batches, followingBatchDelay: 1400 }),
    { [list]: [people.slice(15).join('')] })
  await setup(page, '/#/following/channels', { [list]: people.slice(0, 15).join('') })
  const cards = page.locator('main .person')
  await expect(cards.first()).toContainText('ink0')
  await expect(cards).toHaveCount(24)
  await page.evaluate(() => Reflect.deleteProperty(window, 'followingBatches'))
  await page.locator('main').getByRole('button', { name: 'Show more' }).click()
  const retry = page.locator('main').getByRole('button', { name: 'Retry' })
  await expect(retry).toBeVisible()
  await expect(cards).toHaveCount(24)
  await page.evaluate(({ list, data }) => { Reflect.get(window, 'fixturePages')[list] = data }, { list, data: people.join('') })
  await retry.click()
  await expect(cards).toHaveCount(27)
  await expect(cards.last()).toContainText('ink26')
})

test('Following overview fills whole rows and can reveal the remaining live channels', async ({ page }) => {
  const rooms = Array.from({ length: 24 }, (_, i) => live('water' + i, 'Outdoor painting', 'Water' + i))
  await page.setViewportSize({ width: 2360, height: 1100 })
  await setup(page, '/#/following', { '/directory/following':
    '<div><header><h3 data-a-target="live-channels-header">Live channels</h3></header>' + rooms.join('') + '</div>' })
  const grid = page.locator('main .streams').first()
  const rows = () => grid.locator('.stream-card').evaluateAll(items => {
    const counts = new Map<number, number>()
    for (const item of items) {
      const y = item.getBoundingClientRect().top
      counts.set(y, (counts.get(y) ?? 0) + 1)
    }
    return [...counts.values()]
  })
  await expect(page.locator('.live-heading')).toContainText('24')
  for (const width of [2360, 1440, 1850]) {
    await page.setViewportSize({ width, height: 1100 })
    await expect.poll(async () => {
      const counts = await rows()
      return counts.length === 2 && counts[0] === counts[1]
    }).toBe(true)
  }
  await page.locator('main .channel-section').first().getByRole('button', { name: 'Show more' }).click()
  await expect(grid.locator('.stream-card')).toHaveCount(24)
})

test('loading more channels uses the same page, removes overlap and keeps visible results on failure', async ({ page }) => {
  const list = '/directory/following/channels'
  const people = Array.from({ length: 28 }, (_, i) => portrait('art' + i))
  await setup(page, '/#/following/channels', { [list]: people.join('') })
  const cards = page.locator('.person')
  const next = page.locator('main').getByRole('button', { name: 'Show more' })
  await expect(cards).toHaveCount(24)
  await expect(next).toBeVisible()
  await page.evaluate(() => Reflect.set(window, 'fixtureDenied', true))
  await next.click()
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  await expect(cards).toHaveCount(24)
  await page.evaluate(({ list, contents }) => {
    Reflect.set(window, 'fixtureDenied', false)
    Reflect.get(window, 'fixturePages')[list] = contents
  }, { list, contents: [people[1], ...people].join('') })
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(cards).toHaveCount(28)
  await expect(next).toHaveCount(0)
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
  expect(await visits(page)).toEqual(['/directory', list, list])
})

test('an empty category list stays empty, never borrowing the public catalog', async ({ page }) => {
  await setup(page, '/#/following/games', { '/directory/following/games': nothing.games })
  await expect(page.getByText('No followed categories.')).toBeVisible()
  await expect(page.locator('.category')).toHaveCount(0)
  expect(await visits(page)).toEqual(['/directory', '/directory/following/games'])
})

test('Overview waits for its shelves even when Twitch says first that there are no videos and categories', async ({ page }) => {
  await page.addInitScript(late => Reflect.set(window, 'lateShelves', late), { '/directory/following': pages['/directory/following'] })
  await setup(page, '/#/following', { '/directory/following': nothing.videos + nothing.games })
  await expect(page.locator('main .featured')).toContainText('Studio')
  await expect(page.locator('main .following-video').first()).toContainText('Cloud study 100')
})

for (const start of ['/#/following/videos', '/#/library']) {
  test('Continue watching can come after the text that there are no videos, on ' + start, async ({ page }) => {
    const path = '/directory/following/videos'
    await page.addInitScript(late => Reflect.set(window, 'lateShelves', late), { [path]: video(100, '50') })
    await setup(page, start, { [path]: nothing.videos })
    await expect(page.locator('main .tile[href="#/video/100?t=10s"]')).toBeVisible()
  })
}

test('only a pending account read substitutes the avatar and Following cards', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'stalled', true))
  await setup(page, '/#/following/games')
  const account = page.getByRole('button', { name: 'User menu' })
  const loading = page.getByRole('status', { name: 'Loading Following' })
  await expect(loading.locator('.loading-cover').first()).toBeVisible()
  await expect(account.locator('.loading-avatar')).toBeVisible()
  await expect(loading.locator('a, button, video, img')).toHaveCount(0)
  await page.evaluate(() => {
    Reflect.set(window, 'stalled', false)
    Reflect.set(window, 'fixtureAvatar', '')
  })
  await tabs(page).getByText('Channels').click()
  await expect(page.locator('.person')).toHaveCount(2)
  await expect(page.locator('.shimmer')).toHaveCount(0)
  await account.click()
  await expect(page.getByRole('button', { name: 'Log Out' })).toBeVisible()
})

test('changing views abandons a pending list without losing the original mini player', async ({ page }) => {
  await setup(page, '/#/live/studio')
  const video = await page.locator('.main-video').elementHandle()
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await page.evaluate(() => Reflect.set(window, 'stalled', true))
  await page.getByRole('link', { name: 'Following' }).click()
  await expect(page.getByRole('status', { name: 'Loading Following' })).toBeVisible()
  const frame = await page.getByTitle('Twitch directory').elementHandle()
  await page.evaluate(() => Reflect.set(window, 'stalled', false))
  await tabs(page).getByText('Channels').click()
  await expect(page.locator('.person')).toHaveCount(2)
  expect(await frame?.evaluate(node => !node.isConnected)).toBe(true)
  await expect(page.locator('.person[href="#/channel/studio"]')).toBeVisible()
  await page.getByRole('button', { name: 'Return to channel' }).click()
  await expect(page.getByRole('log')).toBeVisible()
  expect(await video?.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['studio'])
})

for (const copyStays of [false, true]) test('an expired Twitch session clears Following and its account menu in place' +
  (copyStays ? ', also where Twitch’s page cannot remove its sign-in' : ''), async ({ page }) => {
  await setup(page, '/#/following/channels')
  await expect(page.locator('.person').first()).toBeVisible()
  await page.evaluate(copyStays => Object.assign(window, { expired: true, copyStays }), copyStays)
  await tabs(page).getByText('Videos').click()
  await expect(page.getByText('Sign in to see followed channels')).toBeVisible()
  await expect(page.locator('img[src*="me.png"], .person, .following-video')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('tally.reconnect') ?? sessionStorage.getItem('tally.reconnect'))).toBeNull()
  expect(await page.evaluate(() => Reflect.get(window, 'signOutAttachments'))).toBeUndefined()
})

test('the avatar gives way to a progress mark while Twitch logs out, and returns when the viewer declines', async ({ page }) => {
  await setup(page, '/#/following/channels')
  const menu = page.getByRole('button', { name: 'User menu' })
  const announced = page.getByRole('status').filter({ hasText: 'Logging out…' })
  await expect(menu.locator('img')).toHaveAttribute('src', image('me'))
  await page.evaluate(() => Object.assign(window, { holdLogout: true, denyLogout: true }))
  await menu.click()
  await page.getByRole('button', { name: 'Log Out' }).click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'answerLogout'))).toBe(true)
  await expect(menu.locator('.loading-avatar')).toBeVisible()
  await expect(menu.locator('img')).toHaveCount(0)
  await expect(announced).toHaveCount(1)
  await page.evaluate(() => Reflect.get(window, 'answerLogout')())
  await expect(menu.locator('img')).toHaveAttribute('src', image('me'))
  await expect(announced).toHaveCount(0)
})

test('the video shelf retains Twitch’s grouping even when a recent recording has progress', async ({ page }) => {
  const source = '<section><header><h3 data-a-target="followed-videos-continue-watching-header">Continue Watching</h3></header>' +
    '<div class="tw-tower">' + video(310, '34') + '</div><header><h3 data-a-target="followed-videos-header">Latest videos</h3></header>' +
    '<div class="tw-tower">' + video(311, '45') + video(312, '') + '</div></section>'
  await setup(page, '/#/following/videos', { '/directory/following/videos': source })
  const lists = page.locator('.following-videos')
  await expect(lists).toHaveCount(2)
  await expect(lists.first().locator('.tile')).toHaveCount(1, { timeout: 1000 })
  await expect(lists.nth(1).locator('.tile')).toHaveCount(2)
  await expect(lists.nth(1).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '45')
  await lists.nth(1).getByRole('button', { name: 'Options for Cloud study 311' }).click({ timeout: 1100 })
  await lists.nth(1).getByRole('link', { name: 'Start from beginning' }).click()
  await expect(page).toHaveURL(/#\/video\/311$/)
})

test('a permission refusal clears stale account controls and cancels paging until a retry', async ({ page }) => {
  const path = '/directory/following/videos'
  await setup(page, '/#/following/videos', { [path]: Array.from({ length: 26 }, (_, i) => video(601 + i, '')).join('') })
  const main = page.locator('main')
  await expect(main.locator('.tile')).toHaveCount(24)
  await page.evaluate(() => Reflect.set(window, 'denyDirectory', true))
  await main.getByRole('button', { name: 'Show more' }).click()
  await expect(main).toContainText('Twitch access declined.')
  await expect(main.locator('.tile')).toHaveCount(0)
  await expect(page.locator('.profile-menu img')).toHaveCount(0)
  expect(await visits(page)).toEqual(['/directory', path])
  await page.evaluate(() => Reflect.set(window, 'denyDirectory', false))
  await main.getByRole('button', { name: 'Retry' }).click()
  await expect(main.locator('.tile')).toHaveCount(24)
  await main.getByRole('button', { name: 'Show more' }).click()
  await expect(main.locator('.tile')).toHaveCount(26)
  expect(await visits(page)).toEqual(['/directory', path, path, path])
})

for (const way of ['a log out', 'a refused permission']) {
  test(way + ' takes the rows from Twitch away and leaves what the viewer saved', async ({ page }) => {
    await saved(page, { ...played(321, 'Morning Sketch', 50, 52), 'later/video/7': { at: 7, value: { title: 'Seven', thumbnail: '' } } })
    await setup(page, '/#/following/videos', {
      '/directory/following/videos': video(100, '50') + Array.from({ length: 25 }, (_, i) => video(601 + i, '')).join(''),
    })
    const main = page.locator('main')
    await expect(main.getByText('Cloud study 100', { exact: true })).toBeVisible()
    if (way === 'a log out') {
      await page.getByRole('button', { name: 'User menu' }).click()
      await page.getByRole('button', { name: 'Log Out', exact: true }).click()
      await expect(page.getByText('Sign in to see followed channels')).toBeVisible()
    } else {
      await page.evaluate(() => Reflect.set(window, 'denyDirectory', true))
      await main.getByRole('button', { name: 'Show more' }).click()
      await expect(main).toContainText('Twitch access declined.')
    }
    for (const [path, title] of [['', 'Morning Sketch'], ['/later', 'Seven'], ['/history', 'Morning Sketch']]) {
      await page.evaluate(path => { location.hash = path }, '#/library' + path)
      await expect(main.locator('.media-title')).toHaveText([title!])
    }
  })
}

test('an unfollow in the list takes the pin and the hiding along', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'fixtureFollows', { studio: 'off', bluehour: 'off' }))
  await saved(page, { 'pin/studio': { at: 5, value: 1 }, 'hide/bluehour': { at: 6, value: true } })
  await setup(page, '/#/following/channels')
  for (const name of ['Studio', 'bluehour']) {
    const control = page.getByRole('button', { name: 'Unfollow ' + name, exact: true })
    await control.click()
    await page.getByRole('dialog').getByRole('button', { name: 'Unfollow', exact: true }).click()
    await expect(control).toHaveCount(0)
  }
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('tally.library')!)[''])
  expect(kept).toEqual({ 'pin/studio': { at: expect.any(Number) }, 'hide/bluehour': { at: expect.any(Number) } })
})

test('a pinned channel waits in the sidebar for the list from Twitch', async ({ page }) => {
  // Without the list its row would have the bare login, and change its name and picture later.
  await page.addInitScript(() => Reflect.set(window, 'denyDirectory', true))
  await saved(page, { 'pin/studio': { at: 5, value: 1 } })
  await setup(page, '/#/following/videos')
  await expect(page.locator('main')).toContainText('Twitch access declined.')
  await expect(page.locator('.rail-row')).toHaveCount(0)
})

test('the same video can appear in both Twitch sections and shared links omit viewing progress', async ({ page }) => {
  const source = '<section><header><h3 data-a-target="followed-videos-continue-watching-header">Continue Watching</h3></header>' +
    '<div class="tw-tower">' + video(100, '50') + '</div><header><h3 data-a-target="followed-videos-header">Latest videos</h3></header>' +
    '<div class="tw-tower">' + video(100, '50') + video(101, '') + '</div></section>'
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await setup(page, '/#/following/videos', { '/directory/following/videos': source })
  const lists = page.locator('.following-videos')
  await expect(lists).toHaveCount(2, { timeout: 2200 })
  const first = lists.first()
  await first.getByRole('button', { name: 'Options for Cloud study 100' }).click()
  await expect(first.getByRole('link', { name: 'View channel' })).toHaveAttribute('href', '#/channel/studio', { timeout: 1200 })
  await expect(first.getByText('Copy Twitch link')).toHaveCount(0)
  await first.getByRole('button', { name: 'Copy Tally link' }).click()
  await expect(first.getByRole('textbox', { name: 'Share link' })).toHaveValue('https://tally.fkn.app/#/video/100')
  await page.keyboard.press('Escape')
  await first.locator('a.video-owner img').click()
  await expect(page).toHaveURL(/#\/channel\/studio$/)
  await expect(page.locator('.main-video')).toHaveCount(0)
})

test('a video menu near the bottom opens above its button and stays reachable after resizing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 })
  await setup(page, '/#/following/videos')
  const options = page.getByRole('button', { name: 'Options for Cloud study 100' })
  const menu = page.getByRole('group', { name: 'Options for Cloud study 100' })
  await options.click()
  await expect(menu).toBeInViewport({ ratio: 1, timeout: 1300 })
  expect((await menu.boundingBox())!.y).toBeLessThan((await options.boundingBox())!.y)
  await page.setViewportSize({ width: 390, height: 900 })
  await expect.poll(async () => (await menu.boundingBox())!.y).toBeGreaterThan((await options.boundingBox())!.y)
  await page.keyboard.press('Escape')
  await expect(options).toBeFocused()
  await expect(menu).toHaveCount(0)
})

test('a wide account places the first resume entry beside the spotlight above the fold', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page)
  await expect(page.locator('.resume-card')).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => true))
  const header = (await page.locator('.topbar').boundingBox())!
  expect(header.height).toBe(52)
  await expect(page.locator('.profile-menu .avatar')).toHaveCSS('width', '32px')
  const spotlight = (await page.locator('.featured').boundingBox())!
  const shelf = (await page.locator('.resume-panel').boundingBox())!
  expect(Math.round(spotlight.x)).toBe(251)
  expect(Math.round(spotlight.y - header.y - header.height)).toBe(140)
  expect(Math.round(spotlight.height)).toBe(320)
  expect(Math.round(shelf.x - (spotlight.x + spotlight.width))).toBe(32)
  expect(shelf.y).toBe(spotlight.y)
  await expect(page.locator('.resume-card')).toBeInViewport({ ratio: 1 })
})

test('a followed live room from the sidebar gets one stream card and never a Story ring', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page, '/#/following', { '/directory/following': pages['/directory/following'].replaceAll('/studio', '/lake') })
  const feed = page.locator('main.following')
  const extra = feed.locator('.stream-card:has(.tile[href="#/live/studio"])')
  await expect(extra).toHaveCount(1, { timeout: 2500 })
  await expect(extra.locator('.live-label')).toHaveText('LIVE')
  await expect(extra.locator('.preview img')).toHaveAttribute('src', /previews-ttv\/live_user_studio-/)
  await expect(feed.locator('.story-shelf')).toHaveCount(0)
  await tabs(page).getByText('Live').click()
  await expect(feed.locator('.tile[href="#/live/studio"]')).toHaveCount(1)
  await tabs(page).getByText('Channels').click()
  await expect(feed.locator('.person')).toHaveCount(2)
  await expect(feed.locator('.story-picture')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'storyClicks') ?? 0)).toBe(0)
})
