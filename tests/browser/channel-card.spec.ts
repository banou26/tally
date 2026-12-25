import { expect, test, type Locator, type Page } from '@playwright/test'
import { choose, played, saved, serve } from './fixture'

const cdn = 'https://static-cdn.jtvnw.net/'
const art = { displayName: 'Art', slug: 'art' }
const rows = (nodes: object[]) => ({ edges: nodes.map(node => ({ node })) })
const broadcast = (id: string, title: string) => ({
  id, title, lengthSeconds: 7260, publishedAt: '2026-12-01T12:00:00Z', previewThumbnailURL: cdn + id + '.jpg', game: art, resourceRestriction: null,
})

/** The facts Twitch publishes about three channels: one on air, one offline and one with nothing to tell. */
const people: Record<string, { login: string, displayName: string, videos?: object[], [fact: string]: unknown }> = {
  studio: {
    login: 'studio', displayName: 'Studio', description: 'Painting the lake.', profileImageURL: cdn + 'studio.png', bannerImageURL: cdn + 'banner.png',
    createdAt: '2015-05-02T12:00:00Z', followers: { totalCount: 4_935_107 }, roles: { isPartner: true },
    stream: {
      type: 'live', title: 'Lake study', viewersCount: 39_904, createdAt: '2026-12-23T00:00:00Z', game: art,
      archiveVideo: { id: '901', createdAt: '2026-12-23T00:00:04Z', status: 'RECORDING', broadcastType: 'ARCHIVE', lengthSeconds: 600,
        restriction: null, owner: { login: 'studio' } },
    },
    videos: [broadcast('901', 'Lake study'), broadcast('902', 'Yesterday'), broadcast('903', 'Before that'), broadcast('904', 'Long ago')],
  },
  nightowl: {
    login: 'nightowl', displayName: '夜のフクロウ', createdAt: '2020-02-29T12:00:00Z', followers: { totalCount: 1 }, stream: null,
    videos: [broadcast('905', 'Owls'), broadcast('906', 'Owls again')],
  },
  // Twitch does not give this one's recordings.
  quiet: { login: 'quiet', displayName: 'Quiet', stream: null },
}

const open = async (page: Page, path = '/') => {
  await serve(page, 'dist')
  const asked: string[] = []
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'channelPage', true)
  })
  await page.route(cdn + '**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"/>',
  }))
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = request.postDataJSON()
    const operation = /query (\w+)/.exec(query)![1]!
    if (variables.login) asked.push(operation + ' ' + variables.login)
    const person = people[variables.login]
    const user = person ? { ...person, videos: person.videos && rows(person.videos) } : null
    // The last row belongs to a channel that Twitch no longer has.
    const streams = rows([...Object.values(people), { login: 'gone', displayName: 'Gone' }].map(broadcaster =>
      ({ type: 'live', title: 'Now with ' + broadcaster.displayName, game: art, viewersCount: 5, broadcaster })))
    const video = { ...broadcast('902', 'Yesterday'), owner: people.studio }
    return route.fulfill({ headers, json: { data: operation === 'TallySearch' ? { searchUsers: rows(Object.values(people)) } : { user, streams, video } } })
  })
  await page.goto(path)
  return asked
}

const card = (page: Page) => page.locator('.channel-card')
const name = (page: Page, text: string) => page.locator('.streams .video-owner').getByText(text, { exact: true })
/** A card can cover the next name, so leave the last one first. */
const rest = async (page: Page, link: Locator) => {
  await page.mouse.move(4, 4)
  await expect(card(page)).toHaveCount(0)
  await link.hover()
}

test('resting on a channel name shows who it is, whether it is live and what it broadcast last', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const asked = await open(page, '/#/directory/all')
  await name(page, 'Studio').hover()
  const studio = page.getByRole('dialog', { name: 'Studio' })
  await expect(studio).toBeInViewport({ ratio: 1 })
  await expect(studio.locator('.head')).toContainText('Studio39.9K watching4.9M followersJoined May 2, 2015')
  await expect(studio.getByRole('img', { name: 'Verified' })).toBeVisible()
  await expect(studio.locator('> img')).toHaveAttribute('src', cdn + 'banner.png')
  await expect(studio.locator('.avatar img')).toHaveAttribute('src', cdn + 'studio.png')
  await expect(studio).toContainText('Painting the lake.')
  // The broadcast on air is a recording too. It is only shown as the live stream.
  await expect(studio.locator('.latest a')).toHaveText(['LIVELake studyArt', '2:01:00YesterdayArt', '2:01:00Before thatArt'])
  await expect(studio.locator('.latest img').nth(1)).toHaveAttribute('src', cdn + '902.jpg')
  expect(await studio.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual(
    ['#/live/studio', '#/channel/studio', '#/live/studio', '#/video/902', '#/video/903'])

  // The way to the card and back leads past other things, and the card stays for as long as the mouse is on it or on the name.
  const { x, y } = (await studio.boundingBox())!
  for (const over of [x - 6, x + 40, x - 6]) await page.mouse.move(over, y + 30)
  await name(page, 'Studio').hover()
  await page.waitForTimeout(400)
  expect(asked).toEqual(['TallyChannel studio', 'TallyBroadcasts studio'])
  await studio.getByRole('button', { name: 'Channel options' }).click()
  await page.waitForTimeout(400)
  expect(await studio.locator('.flyout a').evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual(
    ['#/channel/studio/videos', '#/channel/studio/clips', '#/channel/studio/schedule'])
  await page.keyboard.press('Escape')
  await expect(studio.getByRole('link', { name: 'Clips' })).toHaveCount(0)
  await studio.getByRole('link', { name: 'Yesterday' }).click()
  await expect(page).toHaveURL(/#\/video\/902$/)
  await expect(card(page)).toHaveCount(0)
})

test('a card leaves out what Twitch does not say, and a channel that is gone has none', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const asked = await open(page, '/#/directory/all')
  await name(page, '夜のフクロウ').hover()
  await expect(card(page).locator('.head')).toHaveText('夜夜のフクロウ@nightowl1 followerJoined Feb 29, 2020')
  await expect(card(page).locator('.latest a')).toHaveCount(2)
  await expect(card(page).getByRole('link', { name: 'Watch live' })).toHaveCount(0)
  await rest(page, name(page, 'Quiet'))
  await expect(card(page).locator('.head')).toHaveText('QQuiet')
  await expect(card(page).locator('p, .latest, > img')).toHaveCount(0)
  await rest(page, name(page, 'Gone'))
  await expect.poll(() => asked).toContain('TallyBroadcasts gone')
  await page.waitForTimeout(300)
  await expect(card(page)).toHaveCount(0)
})

test('only a mouse at rest opens a card, and leaving, scrolling, pressing or Escape closes it', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit reports a scroll under a still mouse as a move')
  // Low enough for the page to scroll.
  await page.setViewportSize({ width: 1440, height: 480 })
  const asked = await open(page, '/#/directory/all')
  const studio = name(page, 'Studio')
  const away = () => page.mouse.move(4, 4)
  await studio.hover()
  await away()
  await page.locator('.streams .video-owner').first().focus()
  await studio.dispatchEvent('pointermove', { pointerType: 'touch', bubbles: true })
  await page.waitForTimeout(600)
  await page.mouse.down()
  await studio.hover()
  await page.waitForTimeout(600)
  await away()
  await page.mouse.up()
  // Scrolling brings the name under a mouse that stays where it is.
  const { x, y } = (await studio.boundingBox())!
  await page.mouse.move(x + 5, y - 95)
  expect(await page.evaluate(() => { scrollBy(0, 100); return scrollY })).toBe(100)
  await page.waitForTimeout(600)
  expect(asked).toEqual([])
  await expect(card(page)).toHaveCount(0)

  for (const leave of [
    () => page.evaluate(() => scrollTo(0, 0)),
    () => page.mouse.move(-5, 300),
    away,
    () => page.keyboard.press('Escape'),
    () => studio.click({ button: 'right' }),
  ]) {
    await rest(page, studio)
    await expect(card(page)).toBeVisible()
    await leave()
    await expect(card(page)).toHaveCount(0)
  }
})

test('no card flashes up when the mouse leaves before Twitch has answered', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '/#/directory/all')
  await page.route('https://gql.twitch.tv/gql', async route => {
    if (route.request().postData()?.includes('TallyBroadcasts')) {
      await page.waitForTimeout(300)
      await page.mouse.move(4, 4)
    }
    return route.fallback()
  })
  await page.evaluate(() => new MutationObserver(() => {
    if (document.querySelector('.channel-card')) document.title = 'A card'
  }).observe(document.body, { childList: true, subtree: true }))
  await name(page, 'Studio').hover()
  await page.waitForTimeout(900)
  await expect(page).not.toHaveTitle('A card')
})

test('a hand that is not quite still does not hold the card back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '/#/directory/all')
  const { x, y } = (await name(page, 'Studio').boundingBox())!
  for (let i = 0; i < 20; i++) {
    await page.mouse.move(x + 5 + i, y + 5)
    await page.waitForTimeout(50)
  }
  expect(await card(page).count()).toBe(1)
})

test('the card stays whole in the window, beside the name or else under or above it, and below the FKN bar', async ({ page }) => {
  await open(page, '/#/directory/all')
  // The name below is the test's own. Tally only notices the mouse on it once it has started.
  await expect(name(page, 'Studio')).toBeVisible()
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--fkn-inset-top', '48px')
    document.body.insertAdjacentHTML('beforeend', '<b id="name" data-channel="studio" style="position: fixed; z-index: 99; width: 50px; height: 16px"></b>')
  })
  const link = page.locator('#name')
  for (const [width, height, left, top, side] of [
    [1440, 900, 100, 300, 'right'], [1440, 900, 1300, 300, 'left'], [1440, 900, 100, 50, 'right'], [1440, 900, 100, 880, 'right'],
    [640, 900, 260, 450, 'under'], [640, 600, 260, 224, 'under'], [640, 900, 260, 800, 'above'], [390, 480, 300, 240, 'over'],
  ] as const) {
    await page.setViewportSize({ width, height })
    await link.evaluate((node, [left, top]) => {
      node.style.left = left + 'px'
      node.style.top = top + 'px'
      scrollTo(0, 60)
    }, [left, top] as const)
    await rest(page, link)
    await expect(card(page)).toBeVisible()
    const { x, y, width: wide, height: tall } = (await card(page).boundingBox())!
    const where = JSON.stringify({ width, height, left, top, side, x, y, wide, tall })
    expect(x, where).toBeGreaterThanOrEqual(8)
    expect(x + wide, where).toBeLessThanOrEqual(width - 8)
    expect(y, where).toBeGreaterThanOrEqual(56)
    expect(y + tall, where).toBeLessThanOrEqual(height - 8)
    const level = y <= Math.max(top, 56) && y + tall >= top
    expect({ right: level && x >= left + 50, left: level && x + wide <= left, under: y >= top + 16, above: y + tall <= top, over: true }[side], where).toBe(true)
  }
  // The last window has no room beside, under or above the name. The card over it stays open all the same.
  await page.waitForTimeout(400)
  await expect(card(page)).toBeVisible()
})

test('the watch page offers no way back to itself, and a channel’s own page has no card for it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await choose(page, { feed: { hideCounts: true } })
  await open(page, '/#/live/studio')
  await page.locator('.toolbar .channel-heading a').hover()
  await expect(card(page).locator('.head')).toContainText('StudioLive4.9M followers')
  await expect(card(page).locator('.latest a')).toHaveText(['2:01:00YesterdayArt', '2:01:00Before thatArt', '2:01:00Long agoArt'])
  await expect(card(page).getByRole('link', { name: 'Watch live' })).toHaveCount(0)
  await card(page).getByRole('link', { name: 'View channel' }).click()
  await expect(page).toHaveURL(/#\/channel\/studio$/)
  await expect(card(page)).toHaveCount(0)
  await page.locator('.creator-shelf .video-owner').first().getByText('Studio').hover()
  await page.waitForTimeout(700)
  await expect(card(page)).toHaveCount(0)

  // Neither does a recording's page.
  await page.goto('/#/video/902')
  await rest(page, page.locator('.toolbar .channel-heading a'))
  await expect(card(page).locator('.latest strong')).toHaveText(['Lake study', 'Before that', 'Long ago'])
})

test('a channel’s recordings open where the viewer left them, on its card, in its lists, in search and while it is offline', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const bookmark = { 'later/video/902': { at: 2000, value: { title: 'Yesterday' } } }
  await saved(page, { ...played(902, 'Yesterday', 3000, 41), ...played(905, 'Owls', 60, 1), ...bookmark })
  await open(page, '/#/live/studio')
  const left = '#/video/902?t=3000s'
  await page.locator('.toolbar .channel-heading a').hover()
  await expect(card(page).locator('.latest a').first()).toHaveAttribute('href', left)
  await page.getByRole('button', { name: 'Recent broadcasts' }).click()
  await expect(page.locator('.library .tile[href="' + left + '"]')).toHaveCount(1)
  await page.goto('/#/channel/studio')
  await expect(page.locator('main .media-card .tile[href="' + left + '"]').first()).toBeVisible()
  await page.getByRole('combobox', { name: 'Channel or Twitch link' }).fill('yesterd')
  // From here on it plays, and its place moves.
  await page.getByRole('option', { name: /Yesterday/ }).click()
  await expect(page).toHaveURL(/#\/video\/902\?t=3000s$/)
  await page.evaluate(() => {
    Reflect.set(window, 'playlistStatus', 404)
    location.hash = '#/live/nightowl'
  })
  await expect(page.locator('.offline-preview')).toHaveAttribute('href', '#/video/905?t=60s')
})

test('Escape closes a card before theater and the mini player, and T opens theater under a card', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '/#/live/studio')
  const theater = page.locator('.watch.theater')
  const heading = page.locator('.toolbar .channel-heading a')
  await heading.hover()
  await expect(card(page)).toBeVisible()
  await page.keyboard.press('t')
  await expect(theater).toBeVisible()
  await rest(page, heading)
  await expect(card(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
  await expect(theater).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(theater).toHaveCount(0)

  await page.goto('/#/directory/all')
  const mini = page.getByRole('complementary', { name: 'Mini player' })
  await expect(mini).toBeVisible()
  await rest(page, name(page, 'Studio'))
  await expect(card(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
  await expect(mini).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(mini).toHaveCount(0)
})

test('search has cards too', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '/#/search?term=studio')
  await page.locator('.channel-match').getByText('Studio').hover()
  await expect(page.getByRole('dialog', { name: 'Studio' })).toBeVisible()
})

test('the featured channel’s card goes when the arrow keys bring the next channel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await page.getByRole('button', { name: 'Next channel' }).focus()
  const featured = page.locator('.featured-name [data-channel]')
  await expect(featured).toHaveText('Studio')
  await featured.hover()
  await expect(page.getByRole('dialog', { name: 'Studio' })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(featured).toHaveText('夜のフクロウ')
  await expect(page.getByRole('dialog', { name: 'Studio' })).toHaveCount(0)
})

test('pictures that do not load leave no gap and no broken image', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '/#/directory/all')
  await page.route(cdn + '**', route => route.abort())
  await name(page, 'Studio').hover()
  await expect(card(page)).toBeVisible()
  await expect(card(page).locator('> img:visible, .latest img:visible')).toHaveCount(0)
  await expect(card(page).locator('.latest svg')).toHaveCount(3)
})

test.describe('with a touch screen', () => {
  test.use({ hasTouch: true })
  test('a finger can open the menu of a card that the mouse brought up', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, '/#/directory/all')
    await name(page, 'Studio').hover()
    await card(page).getByRole('button', { name: 'Channel options' }).tap()
    await page.waitForTimeout(400)
    await expect(card(page).getByRole('link', { name: 'Clips' })).toBeVisible()
  })
})
