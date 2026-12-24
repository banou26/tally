import { expect, test, type Page } from '@playwright/test'
import { image, live, pages, side, video } from '../fixtures/following'
import { choose, played, saved, serve, stored } from './fixture'

const item = (login: string, name: string, viewers: string, tag: string, slug: string, game: string) =>
  live(login, name + ' on location', name, login === 'studio').replaceAll('Painting', tag)
    .replace('1.8K viewers', viewers + ' viewers').replace('/category/art', '/category/' + slug).replace('>Art<', '>' + game + '<')
const rooms = [
  item('studio', 'Studio', '1.8K', 'English', 'art', 'Art'),
  item('bluehour', 'Bluehour', '472', 'Japanese', 'music', 'Music'),
  item('craft', 'Craft', '145', 'English', 'makers-and-crafting', 'Makers & Crafting'),
  item('wood', 'Wood', '11', 'Japanese', 'art', 'Art'),
  item('creek', 'Creek', '5.5K', 'French', 'travel-and-outdoors', 'Travel & Outdoors'),
]
const list = '/directory/following'
const overview = '<div><header><h3 data-a-target="live-channels-header">Live channels</h3></header>' + rooms.join('') + '</div>' +
  video(100, '50') + video(101, '35') + video(102, '72') + video(103, '')
const mockImages = (page: Page) => page.route('https://static-cdn.jtvnw.net/**', route => route.fulfill({
  contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#494458"/></svg>',
}))
const connected = async (page: Page, tab = '') => {
  await serve(page, 'dist')
  await mockImages(page)
  await page.addInitScript(({ content, rail, avatar }) => {
    Object.assign(window, { fixtureReturning: true, fixturePages: content, fixtureRail: rail, fixtureAvatar: avatar,
      fixtureFollows: { studio: 'off', bluehour: 'always' }, mediaPage: true, channelPage: true })
    if (window === window.top) sessionStorage.setItem('tally.reconnect', '1')
  }, { content: { ...pages, [list]: overview, [list + '/live']: rooms.join('') }, rail: side, avatar: image('me') })
  await page.goto('/#/following' + tab)
  await expect(page.getByRole('navigation', { name: 'Following views' })).toBeVisible()
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const changes = (page: Page) => page.evaluate(() => Reflect.get(window, 'accountChanges') ?? [])
const persisted = async (page: Page) => JSON.stringify(await stored(page))

test('Following live cards hand one muted preview between rooms in grid and list view', async ({ page }) => {
  await connected(page, '/live')
  const cards = page.locator('.streams .stream-card .tile')
  const first = cards.first()
  const second = cards.nth(1)
  const lookups = () => page.evaluate(() => Reflect.get(window, 'playbackLookups') ?? [])
  await first.hover()
  await expect(first.locator('video')).toHaveAttribute('data-playing', 'true', { timeout: 3000 })
  const movie = (await first.locator('video').elementHandle())!
  await second.hover()
  await expect(second.locator('video')).toHaveAttribute('data-playing', 'true')
  await expect(page.locator('video')).toHaveCount(1)
  expect(await movie.evaluate((v: HTMLVideoElement) => v.paused && !v.isConnected && !v.getAttribute('src'))).toBe(true)
  await button(page, 'List view').click()
  await first.hover()
  await expect(first.locator('video')).toHaveAttribute('data-playing', 'true')
  await expect(first.locator('video')).toHaveJSProperty('muted', true)
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await expect(page.locator('video')).toHaveCount(0)
  expect(await lookups()).toEqual(['studio', 'bluehour', 'studio'])
  expect(await changes(page)).toEqual([])
})

test('recording cards preview at the saved point without changing progress, the quality preference or the click target', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'recordingLevels', [2160, 0, 720, 480, 360, 160]))
  await choose(page, { quality: 2160 })
  await connected(page)
  const card = page.locator('.resume-card').first()
  const tile = card.locator('.tile')
  const title = card.locator('.media-title')
  await expect(tile).toHaveAttribute('href', '#/video/100?t=10s')
  await expect(card.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
  const saved = await persisted(page)
  const movie = tile.locator('video')
  await expect(movie).toHaveCount(0)
  await tile.hover()
  await expect(movie).toHaveAttribute('data-playing', 'true')
  await expect(movie).toHaveJSProperty('muted', true)
  await expect.poll(() => movie.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(10)
  const first = (await movie.elementHandle())!
  const height = await movie.evaluate(node => node.clientHeight * devicePixelRatio)
  const expected = height <= 160 ? 160 : height <= 360 ? 360 : 480
  const variants = () => page.evaluate(() => [...new Set((Reflect.get(window, 'mediaVisits') ?? [])
    .map((v: { pathname: string }) => v.pathname).filter((s: string) => /^\/vod\/\d+\/tiles\.m3u8$/.test(s)))])
  expect(await variants()).toEqual(['/vod/' + expected + '/tiles.m3u8'])
  await expect(tile.locator('.card-play')).toBeHidden()
  await expect(tile.locator('.video-length')).toBeVisible()
  await card.getByRole('button', { name: 'Unmute card previews' }).click()
  await expect(movie).toHaveJSProperty('muted', false)
  expect(await first.evaluate(v => v.isConnected)).toBe(true)
  await expect(card.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
  await page.mouse.move(1, 1)
  await expect.poll(() => first.evaluate(v => !v.isConnected && !(v as HTMLVideoElement).src)).toBe(true)
  await title.hover()
  await expect(movie).toHaveAttribute('data-playing', 'true')
  await expect(movie).toHaveJSProperty('muted', false)
  const replay = (await movie.elementHandle())!
  await card.getByRole('button', { name: 'Mute card previews', exact: true }).click()
  expect(await replay.evaluate(v => v.isConnected && (v as HTMLVideoElement).muted)).toBe(true)
  expect(await persisted(page)).toBe(saved)
  expect(await changes(page)).toEqual([])
  await title.click()
  await expect(page).toHaveURL(/#\/video\/100\?t=10s$/)
  await expect(page.locator('video.main-video')).toHaveJSProperty('paused', false)
  await expect(page.locator('video')).toHaveCount(1)
})

for (const scenario of ['refused', 'only HD', 'pending'] as const) {
  test('an unavailable recording preview stays local and clickable when ' + scenario, async ({ page }) => {
    await connected(page)
    await page.evaluate(state => Object.assign(window, state === 'refused' ? { recordingStatus: 403 }
      : state === 'only HD' ? { recordingLevels: [720, 1080, 0] } : { slowPart: true }), scenario)
    const card = page.locator('.resume-card').first()
    const tile = card.locator('.tile')
    const loadedRecording = () => page.evaluate(() => Reflect.get(window, 'mediaVisits')?.some(
      (item: { pathname: string }) => item.pathname.startsWith('/vod/') && item.pathname.endsWith('.mp4')))
    await tile.hover()
    if (scenario === 'pending') {
      await expect.poll(loadedRecording).toBe(true)
      await page.locator('header.topbar').hover()
      await expect.poll(() => page.evaluate(() => Reflect.get(window, 'partCancelled'))).toBe(true)
    } else {
      await expect(tile.getByText('Preview unavailable')).toBeVisible()
      const status = (await tile.getByRole('status').boundingBox())!
      const duration = (await tile.locator('.video-length').boundingBox())!
      expect(status.y + status.height).toBeLessThanOrEqual(duration.y)
      expect(await loadedRecording()).toBe(false)
    }
    await expect(tile.locator('video')).toHaveCount(0)
    await expect(tile.locator('img')).toBeVisible()
    expect(await page.evaluate(() => Reflect.get(window, 'recordingChecks') ?? [])).toEqual([])
    expect(await changes(page)).toEqual([])
    await page.evaluate(() => Object.assign(window, { recordingStatus: null, recordingLevels: null, slowPart: false }))
    await tile.click()
    await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
    await expect(page).toHaveURL(/#\/video\/100\?t=10s$/)
  })
}

test('Following puts actionable resume entries beside an autoplaying, deduplicated spotlight', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await connected(page)
  const spotlight = page.locator('.featured')
  const cards = page.locator('main .streams .tile')
  const resumes = page.locator('.resume-card')
  await expect(resumes).toHaveCount(3)
  await expect(resumes.first()).toContainText('0:10 left')
  await expect(resumes.first().locator('.tile')).toHaveAttribute('href', '#/video/100?t=10s')
  await expect(resumes.first()).toBeInViewport({ ratio: 1 })
  await expect(spotlight.locator('.cover')).toHaveAttribute('href', '#/live/studio')
  await expect(spotlight.locator('video')).toHaveAttribute('data-playing', 'true')
  await expect(spotlight.locator('video')).toHaveJSProperty('muted', true)
  await expect(cards).toHaveCount(4)
  await expect(cards.first()).toHaveAttribute('href', '#/live/bluehour')
  await button(page, 'Next live pick').click()
  await expect(spotlight.locator('.cover')).toHaveAttribute('href', '#/live/bluehour')
  await expect(page.locator('main .streams [href="#/live/bluehour"]')).toHaveCount(0)
  await expect(cards.first()).toHaveAttribute('href', '#/live/studio')
  await button(page, 'Save this stream').click()
  await expect(spotlight.getByRole('button', { name: 'Remove bookmark' })).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Previous live pick').press('Enter')
  await page.keyboard.press('ArrowRight')
  await expect(spotlight.locator('.cover')).toHaveAttribute('href', '#/live/bluehour')
  await button(page, 'Options for Cloud study 100').click()
  await button(page, 'Remove from Continue watching').click()
  await expect(resumes).toHaveCount(2)
  await expect(page.locator('.recording-shelf')).toContainText('Cloud study 103')
  await button(page, 'Customize').click()
  const sheet = page.getByRole('dialog', { name: 'Customize Following' })
  await sheet.getByRole('switch', { name: 'Continue watching' }).click()
  await sheet.getByRole('switch', { name: 'Hide viewer counts' }).click()
  await sheet.getByRole('button', { name: 'Outdoors' }).click()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Customize')).toBeFocused()
  await expect(resumes).toHaveCount(0)
  await expect(page.locator('main .audience-count')).toHaveCount(0)
  await expect(page.locator('main .genres')).not.toContainText('Outdoors')
  await button(page, 'Customize').click()
  await sheet.getByRole('button', { name: 'Outdoors' }).click()
  await sheet.getByRole('switch', { name: 'Continue watching' }).click()
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('main .genres')).toContainText('Outdoors')
  await expect(resumes).toHaveCount(2)
  await expect(resumes.first()).toContainText('Cloud study 101')
  expect(await changes(page)).toEqual([])
  await expect(spotlight.locator('video')).toHaveAttribute('data-playing', 'true')
  await expect(page.locator('video')).toHaveCount(1)
  expect(await persisted(page)).not.toMatch(/bluehour|studio|Cloud study|100/)
})

test('phone layouts preserve filters and reading position when switching between list and grid', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await connected(page)
  const first = page.locator('.resume-card').first()
  await expect(first).toBeInViewport({ ratio: 1 })
  await page.evaluate(() => document.fonts.ready.then(() => true))
  const box = (await first.boundingBox())!
  expect(box.y).toBeLessThan(465)
  expect(box.y).toBeGreaterThan(420)
  const nav = page.getByRole('navigation', { name: 'Following views' })
  await nav.getByRole('link', { name: 'Live', exact: true }).click()
  const cards = page.locator('main .stream-card')
  await expect(cards).toHaveCount(5)
  await page.getByLabel('Sort by').selectOption('low')
  await expect(cards.first()).toContainText('Wood')
  await page.evaluate(() => window.scrollTo(0, 55))
  await button(page, 'List view').click()
  await expect(page.locator('.as-list .stream-card')).toHaveCount(5)
  expect(await page.evaluate(() => window.scrollY)).toBe(55)
  await button(page, 'Language').click()
  await page.getByRole('checkbox', { name: 'Japanese', exact: true }).check()
  await page.keyboard.press('Escape')
  await expect(cards).toHaveCount(2)
  await button(page, 'Creative').click()
  await expect(cards).toHaveCount(1)
  await expect(cards.first().locator('.video-owner')).toHaveAttribute('href', '#/channel/wood')
  await cards.first().getByRole('button', { name: 'Save for later' }).click()
  await button(page, 'Grid view').click()
  await expect(page.getByLabel('Sort by')).toHaveValue('low')
  await expect(cards.first().getByRole('button', { name: 'Remove bookmark' })).toBeVisible()
  await expect(cards).toHaveCount(1)
  for (const width of [280, 320, 390, 570, 760, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  await expect(page.locator('video')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits').length)).toBe(3)
})

test('channel order and visibility affect the feed and rail without changing relationships', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await connected(page, '/channels')
  const people = page.locator('.person')
  const nav = page.getByRole('navigation', { name: 'Following views' })
  await expect(people).toHaveCount(2)
  await button(page, 'Pin Studio').click()
  await button(page, 'Pin bluehour').click()
  await button(page, 'Move bluehour up').click()
  await expect(people.first()).toHaveAttribute('href', '#/channel/bluehour')
  const rail = page.getByRole('navigation', { name: 'Channels', exact: true })
  await expect(rail.locator('.rail-row').first()).toHaveAttribute('href', '#/live/bluehour')
  await nav.getByRole('link', { name: 'Live', exact: true }).click()
  await expect(page.locator('.streams .tile').first()).toHaveAttribute('href', '#/live/bluehour')
  await page.getByRole('link', { name: 'Manage', exact: true }).click()
  await button(page, 'Hide bluehour').click()
  await expect(people).toHaveCount(2)
  await expect(rail.locator('a[href="#/live/bluehour"]')).toHaveCount(0)
  await nav.getByRole('link', { name: 'Live', exact: true }).click()
  await expect(page.locator('main .stream-card')).toHaveCount(4)
  await expect(page.locator('main .tile[href="#/live/bluehour"]')).toHaveCount(0)
  await nav.getByRole('link', { name: 'Channels', exact: true }).click()
  await page.getByLabel('Filter followed channels').fill('blue')
  await button(page, 'Show bluehour').click()
  await expect(button(page, 'Hide bluehour')).toBeVisible()
  expect(await changes(page)).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'accountVisits'))).toBeUndefined()
  expect(await persisted(page)).not.toMatch(/studio|bluehour/)
})

test('Manage reads the requested bell and confirms only deliberate notification and unfollow actions', async ({ page }) => {
  await connected(page, '/channels')
  const studio = page.locator('.person-card').filter({ hasText: 'Studio' })
  await studio.getByRole('button', { name: 'Alerts for Studio' }).click()
  const alerts = page.getByRole('dialog', { name: 'Alerts for Studio' })
  await expect(alerts.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true')
  expect(await changes(page)).toEqual([])
  await alerts.getByRole('button', { name: 'Go Live Only' }).click()
  await expect(studio.getByRole('button', { name: 'Alerts for Studio' })).toHaveAttribute('title', 'Go Live Only')
  expect(await changes(page)).toEqual(['studio live'])
  await button(page, 'Unfollow Studio').click()
  const confirm = page.getByRole('dialog', { name: 'Unfollow Studio?' })
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  expect(await changes(page)).toEqual(['studio live'])
  await button(page, 'Unfollow Studio').click()
  await confirm.getByRole('button', { name: 'Unfollow', exact: true }).click()
  await expect(studio).toHaveCount(0)
  await expect(page.locator('.person-card')).toHaveCount(1)
  expect(await changes(page)).toEqual(['studio live', 'unfollow studio'])
  await page.evaluate(() => Reflect.set(window, 'denyAccountRead', true))
  await button(page, 'Alerts for bluehour').click()
  await expect(page.locator('main')).toContainText('Twitch access declined.')
  await expect(page.locator('.person-card, .catalog-source')).toHaveCount(0)
  expect(await changes(page)).toEqual(['studio live', 'unfollow studio'])
})


const category = (displayName: string, slug: string, tag: string, viewersCount: number) => ({
  slug, displayName, boxArtURL: 'https://static-cdn.jtvnw.net/box/' + slug + '.jpg',
  viewersCount, tags: [{ localizedName: tag }],
})
const art = category('Art', 'art', 'Creative', 14800)
const music = category('Music', 'music', 'Music', 62100)
const makers = category('Makers & Crafting', 'makers-and-crafting', 'Creative', 212)
const games = { edges: [music, makers, art, category('Football', 'football', 'Sports', 1000)].map(node => ({ node })) }
const stream = (login: string, viewersCount: number, language = 'EN') => ({ node: {
  type: 'live', broadcaster: { login, displayName: login, profileImageURL: image(login) },
  viewersCount, language, game: art, title: 'Summer at the lake',
} })
const publicDirectory = async (page: Page, start: string, signed = false) => {
  await serve(page, 'dist')
  await mockImages(page)
  await page.addInitScript(account => {
    Reflect.set(window, 'catalogPage', true)
    if (account) {
      Object.assign(window, { fixtureReturning: true, fixturePages: {
        '/search': '<div data-test-selector="search-result-live-channel__name"><a href="/privatefixture">Private fixture</a></div>',
      } })
      if (window === window.top) sessionStorage.setItem('tally.reconnect', '1')
    }
  }, signed)
  const calls: { name: string, variables: Record<string, unknown> }[] = []
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    expect(request.headers().cookie).toBeUndefined()
    expect(request.headers().authorization).toBeUndefined()
    const { query, variables } = JSON.parse(request.postData()!)
    const name = /query (\w+)/.exec(query)?.[1] ?? ''
    calls.push({ name, variables })
    const channel = stream('lakeradio', 3840).node
    const recording = { id: '500', title: 'A replay of the lake', lengthSeconds: 180, viewCount: 21,
      game: art, publishedAt: '2026-08-01T10:00:00Z', resourceRestriction: null }
    const fixtures: Record<string, object> = {
      TallyHome: { games, streams: { edges: [stream('large', 6200)] } },
      TallyCategory: { games, game: { ...art, streams: { edges: [stream('studio', 3000), stream('haru', 350, 'JA')] } } },
      TallyGameLanguages: { game: { ...art, streams: { edges: [stream('haru', 350, 'JA'), stream('new', 1600)] } } },
      TallySmallRooms: { streams: { edges: [
        stream('quiet', 0), stream('quiet', 0), { node: { ...stream('near', 2499).node, isMature: true } }, stream('large', 2500),
        stream('fourth', 4), stream('fifth', 38), stream('sixth', 21, 'JA'),
        { node: { ...stream('omitted', 27).node, game: { name: 'Slots', slug: 'slots' } } }, { node: { ...stream('missing', 43).node, game: null } },
      ] } },
      TallySearch: { searchUsers: { edges: [{ node: { ...channel.broadcaster, stream: channel } }] },
        searchCategories: { edges: [{ node: art }] }, searchStreams: { edges: [] }, tagged: { edges: [] } },
      TallyBroadcasts: { user: { login: 'lakeradio', videos: { edges: [
        { node: recording }, { node: { ...recording, id: '501', resourceRestriction: { type: 'UNAVAILABLE' } } },
        { node: { ...recording, id: '502', game: { slug: 'poker' } } },
      ] } } },
    }
    return route.fulfill({ headers, json: { data: fixtures[name] ?? {} } })
  })
  await page.goto(start)
  return calls
}

test('Browse filters and orders categories, keeps local interests, and gives smaller rooms a dedicated route', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const calls = await publicDirectory(page, '/#/directory')
  const topics = page.locator('main a.category')
  await expect(topics).toHaveCount(4)
  await page.getByLabel('Sort by').selectOption('name')
  await expect(topics.first()).toContainText('Art')
  await page.getByLabel('Filter categories').fill('craft')
  await expect(topics).toHaveCount(1)
  await page.getByLabel('Filter categories').fill('')
  await button(page, 'Creative').click()
  await expect(topics).toHaveCount(2)
  await topics.first().click()
  await button(page, 'Follow category').click()
  await expect(button(page, 'Following')).toHaveAttribute('aria-pressed', 'true')
  await expect(topics.first()).toContainText('Makers & Crafting')
  await button(page, 'Language').click()
  await page.getByRole('checkbox', { name: 'Japanese', exact: true }).check()
  await page.keyboard.press('Escape')
  await expect(page.locator('.streams .tile')).toHaveCount(1)
  await expect(page.locator('.streams .tile')).toHaveAttribute('href', '#/live/haru')
  await button(page, 'Language').click()
  await page.getByRole('checkbox', { name: 'All languages' }).check()
  await page.keyboard.press('Escape')
  await page.locator('main .back-link').click()
  await expect(topics.first()).toContainText('Art')
  await expect(topics.first().getByLabel('Following category')).toBeVisible()
  await expect(page.locator('.streams .tile')).toHaveCount(4)
  await page.getByRole('link', { name: 'See more', exact: true }).click()
  await expect(page).toHaveURL(/#\/directory\/small$/)
  await expect(page.locator('.streams .tile')).toHaveCount(5)
  await expect(page.locator('.streams .tile').first()).toHaveAttribute('href', '#/live/quiet')
  await expect(page.locator('main')).not.toContainText(/omitted|large|missing/)
  await button(page, 'Language').click()
  await page.getByRole('checkbox', { name: 'Japanese', exact: true }).check()
  await page.keyboard.press('Escape')
  await expect(page.locator('.streams .tile')).toHaveAttribute('href', '#/live/sixth')
  expect(calls.some(call => call.name === 'TallySmallRooms')).toBe(true)
  expect(await persisted(page)).not.toContain('art')
  expect(await changes(page)).toEqual([])
})

test('search separates public replays, live cards and creator destinations without searching on each edit', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const calls = await publicDirectory(page, '/#/search?term=Lake')
  const media = page.locator('main .following-video .tile')
  await expect(media).toHaveCount(1)
  await expect(media).toHaveAttribute('href', '#/video/500')
  await expect(page.locator('main .streams .tile')).toHaveCount(1)
  await expect(page.locator('main .channel-match')).toHaveAttribute('href', '#/channel/lakeradio')
  await expect(page.locator('main .category')).toHaveCount(1)
  await button(page, 'Videos').click()
  await expect(page.locator('main .channel-match, main .streams .tile, main .category')).toHaveCount(0)
  await button(page, 'Save for later').click()
  await expect(page.locator('video')).toHaveCount(0)
  await button(page, 'Live').click()
  await expect(media).toHaveCount(0)
  await expect(page.locator('main .streams .tile')).toHaveAttribute('href', '#/live/lakeradio')
  await button(page, 'Edit search').click()
  const search = page.getByRole('combobox')
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('Lake')
  await search.fill('A replay')
  await expect(page.getByRole('option', { name: /A replay of the lake/ })).toBeVisible()
  await search.press('Escape')
  expect(calls).toEqual([{ name: 'TallySearch', variables: { query: 'Lake', tag: 'Lake' } }, { name: 'TallyBroadcasts', variables: { login: 'lakeradio' } }])
  expect(await persisted(page)).not.toMatch(/lakeradio|Lake|500/)
})

test('what a search found stands behind two of the viewer’s own videos at most', async ({ page }) => {
  await saved(page, Object.assign(...[3, 2, 1].map(id => played(id, 'Lake ' + id, 5, 25)) as [object, object, object]))
  await publicDirectory(page, '/#/search?term=Lake')
  const media = page.locator('main .following-video .media-title')
  await expect(media).toHaveText(['Lake 3', 'Lake 2', 'A replay of the lake', 'Lake 1'])
  await button(page, 'Videos').click()
  await expect(media).toHaveText(['Lake 3', 'Lake 2', 'Lake 1', 'A replay of the lake'])
})

test('connected search never supplies an attached channel or follow list to public recording lookups', async ({ page }) => {
  const calls = await publicDirectory(page, '/#/search?term=Lake', true)
  await expect(page.locator('main .channel-match')).toHaveAttribute('href', '#/channel/privatefixture')
  await expect(page.locator('main .streams .tile')).toHaveAttribute('href', '#/live/privatefixture')
  await expect(page.locator('main .audience-count')).toHaveCount(0)
  await expect(page.locator('main .following-video')).toHaveCount(1)
  expect(calls.map(call => call.variables)).toEqual([{ query: 'Lake', tag: 'Lake' }, { login: 'lakeradio' }])
  expect(JSON.stringify(calls)).not.toContain('privatefixture')
  await expect(page.locator('video')).toHaveCount(0)
})

const partialSearch = async (page: Page, connected = false, tagged: object[] = []) => {
  await serve(page, 'dist')
  await mockImages(page)
  await page.addInitScript(connected => {
    Object.assign(window, { catalogPage: true })
    if (connected) {
      sessionStorage.setItem('tally.reconnect', '1')
      Object.assign(window, { fixtureReturning: true, fixturePages: {
        '/search': '<div data-test-selector="search-result-live-channel__name"><a href="/privatefixture">Private fixture</a></div>',
      } })
    }
  }, connected)
  const calls: string[] = []
  let fails = true
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = request.postDataJSON()
    expect(request.headers().cookie).toBeUndefined()
    expect(request.headers().authorization).toBeUndefined()
    const name = /query (\w+)/.exec(query)?.[1] ?? ''
    calls.push(name + (variables.login ? '/' + variables.login : ''))
    const response = (data: object) => route.fulfill({ headers, json: { data } })
    if (name === 'TallySearch') {
      if (fails) return route.fulfill({ headers, json: {
        data: { searchUsers: null, searchCategories: null, searchStreams: null, tagged: { edges: tagged } }, errors: [{ message: 'failed integrity check' }],
      } })
      const none = { edges: [] }
      return response({ searchUsers: { edges: [{ node: { login: 'success' } }] }, searchCategories: none, searchStreams: none, tagged: none })
    }
    if (name === 'TallyHome') return response({ games, streams: { edges: [stream('artroom', 410)] } })
    if (name === 'TallyChannel') {
      const login = variables.login
      return response({ user: login === 'studio' ? { login, displayName: 'Studio', stream: stream('studio', 780).node }
        : login === 'hidden' ? { login, stream: { ...stream('hidden', 30).node, game: { slug: 'slots' } } }
          : login === 'different' ? { login: 'notrequested' } : null })
    }
    if (name === 'TallyBroadcasts') return response({ user: { login: variables.login, videos: { edges: [{ node: {
      id: '816', title: 'Winter landscape', lengthSeconds: 600, game: art, resourceRestriction: null,
    } }] } } })
    return response({})
  })
  return { calls, recover: () => { fails = false } }
}

for (const signed of [false, true]) {
  test('search puts watched games first and finds streams by title or tag for a ' + (signed ? 'connected viewer' : 'guest'), async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await publicDirectory(page, '/', signed)
    const rows = <T,>(count: number, row: (i: number) => T) => ({ edges: Array.from({ length: count }, (_, i) => ({ node: row(i) })) })
    await page.route('https://gql.twitch.tv/gql', route => {
      const request = route.request()
      if (request.method() === 'OPTIONS' || !/query TallySearch\b/.test(request.postDataJSON().query)) return route.fallback()
      return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { data: {
        searchUsers: rows(8, i => ({ login: 'lake' + i })),
        searchCategories: rows(14, i => category('Lake ' + i, 'lake-' + i, 'Outdoors', i)),
        searchStreams: rows(9, i => stream(i === 8 ? 'privatefixture' : 'painter' + i, 100 + i).node),
        tagged: rows(3, i => stream(i ? 'tagged' + i : 'painter0', 100 + i).node),
      } } })
    })
    await page.evaluate(() => { location.hash = '#/search?term=lake' })
    const channels = page.locator('main .channel-match')
    const streams = page.locator('main .streams .tile')
    const found = page.locator('main .category')
    const tab = (name: string) => page.getByRole('navigation', { name: 'Search results' }).getByText(name, { exact: true }).click()
    // The overview stays short enough to reach every kind of result.
    await expect(found.first()).toHaveAttribute('href', '#/directory/game/lake-13')
    await expect(found).toHaveCount(12)
    await expect(channels).toHaveCount(signed ? 1 : 8)
    await expect(streams.first()).toHaveAttribute('href', signed ? '#/live/privatefixture' : '#/live/painter0')
    // A connected row only has a name. The public lists fill in the rest of the same stream.
    await expect(page.locator('main .stream-card').first()).toContainText('Summer at the lake')
    await expect(button(page, 'Show more')).toHaveCount(1)
    await expect(page.getByText('Limited results')).toHaveCount(0)
    await tab('Live')
    await expect(streams).toHaveCount(11)
    await tab('Categories')
    await expect(found).toHaveCount(14)
    await tab('Channels')
    await expect(found).toHaveCount(0)
    await expect(channels).toHaveCount(signed ? 1 : 8)
    expect(await page.locator('.channel-matches').evaluate(list => list.scrollWidth <= list.clientWidth)).toBe(true)
  })
}

for (const own of ['no channel', 'one channel']) test('connected search keeps loading until the public lists answer when the account finds ' + own, async ({ page }) => {
  await publicDirectory(page, '/', true)
  await expect(page.locator('main .stream-card').first()).toBeVisible()
  let answer!: () => void
  const held = new Promise<void>(resolve => { answer = resolve })
  let asked = false
  await page.route('https://gql.twitch.tv/gql', async route => {
    if (route.request().method() === 'OPTIONS' || !/query TallySearch\b/.test(route.request().postDataJSON().query)) return route.fallback()
    asked = true
    await held
    return route.fallback()
  })
  await page.evaluate(empty => {
    if (empty) Reflect.get(window, 'fixturePages')['/search'] = '<div class="no-search-results">No results</div>'
    location.hash = '#/search?term=lake'
  }, own === 'no channel')
  await expect.poll(() => asked).toBe(true)
  // A name can match while its games are still unknown, so ask the tab that is still empty.
  await page.getByRole('navigation', { name: 'Search results' }).getByText('Categories', { exact: true }).click()
  await expect(page.getByRole('status', { name: 'Loading results' })).toBeVisible()
  await expect(page.getByText('No matches here.')).toHaveCount(0)
  answer()
  await expect(page.locator('main .category')).toHaveCount(1)
})

test('guest search shows the exact public channel and recordings when search is declined, and can retry', async ({ page }) => {
  // The tag list is an ordinary listing. It keeps answering when Twitch declines every search.
  const { calls, recover } = await partialSearch(page, false, [stream('taggedroom', 95)])
  await page.goto('/#/search?term=Studio')
  await expect(page.locator('.channel-match')).toHaveAttribute('href', '#/channel/studio')
  await expect(page.locator('main .streams .tile')).toHaveCount(2)
  await expect(page.locator('main .streams .tile').first()).toHaveAttribute('href', '#/live/studio')
  await expect(page.locator('main .streams .tile').last()).toHaveAttribute('href', '#/live/taggedroom')
  await expect(page.locator('main .following-video .tile')).toHaveAttribute('href', '#/video/816')
  await expect(page.getByText('Limited results')).toBeVisible()
  await expect(page.locator('video, iframe.catalog-source')).toHaveCount(0)
  await button(page, 'Save for later').last().click()
  expect(calls.filter(name => name === 'TallySearch')).toHaveLength(1)
  expect(calls.filter(name => name.startsWith('TallyBroadcasts'))).toEqual(['TallyBroadcasts/studio'])
  recover()
  await button(page, 'Retry search').click()
  await expect(page.locator('.channel-match')).toHaveAttribute('href', '#/channel/success')
  await expect(page.getByText('Limited results')).toHaveCount(0)
  expect(calls.filter(name => name === 'TallySearch')).toHaveLength(2)
  expect(await persisted(page)).not.toMatch(/studio|816|Winter landscape/i)
})

test('the Videos search tab can filter its own timeline without another public search', async ({ page }) => {
  const { calls } = await partialSearch(page)
  await page.goto('/#/search?term=Studio')
  await expect(page.locator('main .following-video')).toHaveCount(1)
  await expect(button(page, 'Timeline view')).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Search results' }).getByText('Videos', { exact: true }).click()
  const previous = [...calls]
  await button(page, 'Timeline view').click()
  await expect(page.locator('[data-day] .tile')).toHaveAttribute('href', '#/video/816')
  await page.getByLabel('Search recordings').fill('Elsewhere')
  await expect(page.getByText('No matching recordings.')).toBeVisible()
  await button(page, 'Clear filters').click()
  await expect(page.locator('[data-day] .tile')).toBeVisible()
  expect(calls).toEqual(previous)
})

test('limited guest results keep local videos, categories and relevant stream titles without treating titles as logins', async ({ page }) => {
  const { calls } = await partialSearch(page)
  await page.goto('/#/search?term=studio')
  const recording = page.locator('.following-video')
  await recording.getByRole('button', { name: 'Save for later' }).click()
  const search = async (query: string) => {
    await page.evaluate(value => { location.hash = '#/search?term=' + encodeURIComponent(value) }, query)
    await expect(page.locator('main h1')).toContainText(query)
    await expect(button(page, 'Retry search')).toBeVisible()
  }
  await search('Winter landscape')
  await expect(page.locator('main .following-video')).toContainText('Winter landscape')
  await search('Creative')
  await expect(page.locator('main .category')).toHaveCount(2)
  await search('at the lake')
  await expect(page.locator('main .streams .tile')).toHaveAttribute('href', '#/live/artroom')
  expect(calls.some(name => name.includes('/Winter landscape') || name.includes('/at the lake'))).toBe(false)
  await search('hidden')
  await expect(page.locator('main .channel-match, main .stream-card')).toHaveCount(0)
  await search('different')
  await expect(page.locator('main .channel-match, main .stream-card')).toHaveCount(0)
  expect(calls.some(name => /TallyBroadcasts\/(hidden|different|notrequested)/.test(name))).toBe(false)
})

test('a public search refusal cannot forward a private search result into a channel or recording request', async ({ page }) => {
  const { calls } = await partialSearch(page, true)
  await page.goto('/#/search?term=Drawing%20classes')
  await expect(page.locator('main .channel-match')).toHaveAttribute('href', '#/channel/privatefixture')
  await expect.poll(() => calls.includes('TallySearch')).toBe(true)
  await expect(page.locator('main .streams .tile')).toHaveAttribute('href', '#/live/privatefixture')
  expect(calls.filter(name => name.includes('/privatefixture'))).toEqual([])
  await expect(page.locator('video')).toHaveCount(0)
})
