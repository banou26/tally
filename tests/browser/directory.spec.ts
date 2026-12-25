import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { choose, expandSidebar, sameStart, serve } from './fixture'

const cdn = 'https://static-cdn.jtvnw.net/'
const game = (name: string, slug: string, tag: string, viewersCount = 400) => ({
  displayName: name, slug, tags: [{ localizedName: tag }], viewersCount, boxArtURL: cdn + 'box/' + slug + '.jpg',
})
const topics = [game('Art', 'art', 'Creative'), game('Music', 'music', 'Music'), game('League of Legends', 'league-of-legends', 'MOBA', 52000),
  game('Just Chatting', 'just-chatting', 'IRL'), game('Garden', 'garden', 'Simulation'), game('Puzzles', 'puzzles', 'Strategy')]
const person = (i: number) => ({
  login: 'studio' + i, displayName: 'Studio' + i, profileImageURL: cdn + 'profile/' + i + '.jpg', primaryColorHex: '0a9e80',
  description: 'Drawing on location', roles: { isPartner: i === 0 },
})
const stream = (i: number) => ({
  broadcaster: person(i), title: 'Lake study ' + i, game: topics[i % topics.length], type: 'live',
  viewersCount: 1234 + i, freeformTags: [{ name: 'Sketch' + i }], createdAt: '2026-10-23T00:00:00Z', isMature: i === 2 || i === 7, language: 'EN',
})
const edges = (n: number) => Array.from({ length: n }, (_, i) => ({ node: stream(i) }))

const directory = async (page: Page, initial = '/', partial = false, failFirst = 0) => {
  await serve(page, 'dist')
  const calls: string[] = []
  const sizes: number[] = []
  let changed = {}
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'channelPage', true)
  })
  await page.route('https://static-cdn.jtvnw.net/**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"></svg>',
  }))
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (failFirst) {
      const status = failFirst
      failFirst = 0
      return route.fulfill({ status, headers, body: 'unavailable' })
    }
    const { query, variables } = JSON.parse(request.postData()!)
    expect(request.headers().cookie).toBeUndefined()
    expect(request.headers().authorization).toBeUndefined()
    const operation = /query (\w+)/.exec(query)?.[1] ?? ''
    expect(operation).toMatch(/^Tally/)
    // Chat asks for its events by itself, a moment after it shows. That is no read of the directory.
    if (operation !== 'TallyRoomEvents') calls.push(operation)
    for (const match of query.matchAll(/first:\s*(\d+)/g)) sizes.push(Number(match[1]))
    const selected = Number(/^studio(\d+)$/.exec(variables.login ?? '')?.[1] ?? 0)
    const data = operation === 'TallyCategory' ? { game: { ...topics.find(g => g.slug === variables.slug), streams: { edges: edges(3) } } }
      : operation === 'TallySearch' ? { searchUsers: { edges: [{ node: { ...person(7), stream: stream(7) } }] },
        searchCategories: { edges: [{ node: topics[0] }] }, searchStreams: { edges: [] }, tagged: { edges: [] } }
      : operation === 'TallyChannel' ? {
        user: { ...person(selected), stream: { ...stream(selected), ...changed } },
        streams: variables.rail ? { edges: edges(6) } : undefined,
        users: variables.rail ? [{ ...person(7), stream: stream(7) }] : undefined,
      }
      : { streams: partial ? null : { edges: edges(12) }, games: { edges: topics.map(node => ({ node })) },
        users: [{ ...person(5), stream: stream(5) }] }
    return route.fulfill({ json: { data, errors: partial ? [{ message: 'Streams unavailable.' }] : undefined }, headers })
  })
  await page.goto(initial)
  return { calls, sizes,
    /** What Twitch says of the channel on the page from now on, when Tally asks again. */
    change: (stream: object) => {
      changed = stream
      return page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')) })
    },
  }
}

test('desktop shelves expand and carry channel details into watch, theater and the correct category', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  // The big picture on Home would look its stream up too, after 0.6 seconds.
  await choose(page, { previews: { autoplay: false } })
  const { sizes, calls } = await directory(page)
  const shelf = page.locator('.channel-section').first()
  await expect(shelf.locator('.tile')).toHaveCount(4)
  await expect(shelf.getByText('1.2K').first()).toBeVisible()
  await expect(page.locator('.featured .verified')).toHaveCount(1)
  expect(Math.max(...sizes)).toBeLessThanOrEqual(30)
  await shelf.getByRole('button', { name: 'Show more' }).click()
  await expect(shelf.locator('.tile')).toHaveCount(11)
  await expect(shelf.locator('.tile[href="#/live/studio0"]')).toHaveCount(0)
  await shelf.getByRole('button', { name: 'Show less' }).click()
  await page.locator('.featured').getByRole('link', { name: 'Watch live', exact: true }).click()
  const info = page.locator('.channel-info')
  await expect(info).toContainText('Lake study 0')
  await expect(info.locator('.viewers')).toHaveText('1.2K')
  await expect(info.locator('time')).toBeVisible()
  await expect(page.locator('.channel-about')).toContainText('Drawing on location')
  await expect.poll(() => calls).toContain('TallyChannel')
  await page.keyboard.press('Alt+t')
  await page.getByRole('button', { name: 'Channel details' }).click()
  await expect(page.locator('.stream-overlay')).toContainText('1,234 viewers')
  await page.keyboard.press('Escape')
  await info.getByRole('link', { name: 'Art', exact: true }).click()
  await expect(page).toHaveURL(/#\/directory\/game\/art$/)
  await expect(page.locator('.game-heading')).toContainText('400 watching')
  await expect(page.locator('.streams .tile')).toHaveCount(3)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['studio0'])
  await page.getByRole('button', { name: 'Close mini player' }).click()
  await expect(page.locator('.main-video')).toHaveCount(0)
})

test('a partial home response keeps real categories without adding unrelated channels', async ({ page }) => {
  await directory(page, '/', true)
  await expect(page.locator('.games .category').first()).toBeVisible()
  await expect(page.locator('.streams .tile, .rail-row')).toHaveCount(0, { timeout: 900 })
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
})

const delayCatalog = async (page: Page) => {
  const { promise, resolve } = Promise.withResolvers<void>()
  await page.route('https://gql.twitch.tv/gql', async route => {
    await promise
    await route.fallback()
  })
  return resolve
}

test('a pending Home request reserves the carousel and full shelves without temporary channel links', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 2534, height: 1355 })
  const { calls } = await directory(page, '/#/privacy')
  const release = await delayCatalog(page)
  await page.getByRole('link', { name: 'Tally home' }).click()
  const loading = page.getByRole('status', { name: 'Loading channels' })
  const rail = page.getByRole('navigation', { name: 'Channels' })
  const slots = loading.locator('.loading-shelf')
  const cover = slots.first().locator('.loading-cover').first()
  try {
    await expect(loading).toBeVisible()
    await expect(rail.locator('.rail-row')).toHaveCount(0)
    await expect(rail.locator('.shimmer').first()).toBeVisible()
    await rail.getByRole('button', { name: 'Collapse sidebar' }).click()
    await expect(page.getByRole('button', { name: 'Hide sidebar' })).toBeVisible()
    await expect(page.locator('.loading-carousel svg')).toHaveCount(2)
    await expect(loading.locator('img, video, button, a, iframe, [tabindex]')).toHaveCount(0)
    await expect(slots).toHaveCount(3)
    await expect(slots.first().locator('.loading-cover')).toHaveCount(9)
    await expect(slots.first().locator('.loading-avatar')).toHaveCount(9)
    await expect(slots.first().locator('.loading-lines > *')).toHaveCount(27)
    await expect(slots.nth(1)).toHaveCSS('border-top-width', '1px')
    const picture = (await cover.boundingBox())!
    expect(picture.width / picture.height).toBeCloseTo(16 / 9)
    expect(picture.width).toBeGreaterThanOrEqual(245)
    expect(picture.width).toBeLessThan(270)
    await expect(cover).not.toHaveCSS('animation-name', 'none')
    await page.keyboard.press('/')
    await expect(page.getByRole('combobox')).toBeFocused()
    await page.getByRole('combobox').fill('TwitchDev')
    await expect(page.getByRole('option', { name: /^TwitchDev/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups') ?? [])).toEqual([])
    release()
    const first = page.locator('.streams .tile').first()
    await expect(first).toContainText('Studio1')
    expect(await first.locator('.preview').boundingBox()).toEqual(picture)
    await expect(loading).toHaveCount(0)
    expect(calls).toEqual(['TallyHome'])
  } finally { release() }
})

test('loading respects theme and reduced motion, fits narrow screens and keeps cached rows on refresh', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await directory(page, '/#/privacy')
  const release = await delayCatalog(page)
  await page.getByRole('link', { name: 'Tally home' }).click()
  const cover = page.getByRole('status', { name: 'Loading channels' }).locator('.loading-cover').first()
  try {
    await expect(cover).toHaveCSS('animation-name', 'none')
    const dark = await cover.evaluate(el => getComputedStyle(el).backgroundColor)
    await page.getByRole('button', { name: 'User menu' }).click()
    await page.getByRole('button', { name: 'Dark Theme' }).click()
    await page.keyboard.press('Escape')
    await expect(cover).not.toHaveCSS('background-color', dark)
    for (const width of [820, 390, 280]) {
      await page.setViewportSize({ width, height: 844 })
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await expect(cover).toBeInViewport()
    }
    await expect(page.locator('.loading-shelf').first().locator('.loading-cover')).toHaveCount(3)
    const picture = await cover.boundingBox()
    release()
    await expect(page.locator('.streams .tile').first()).toContainText('Studio1')
    expect(await page.locator('.streams .preview').first().boundingBox()).toEqual(picture)
  } finally { release() }
  const refresh = await delayCatalog(page)
  try {
    await page.getByRole('link', { name: 'Browse' }).click()
    await expect(page.locator('.category').first()).toBeVisible()
    await expect(page.locator('.shimmer')).toHaveCount(0)
  } finally { refresh() }
})

test('loading categories reserve the new artwork aspect while the filters remain usable', async ({ page }) => {
  await directory(page, '/#/privacy')
  const release = await delayCatalog(page)
  await page.getByRole('link', { name: 'Browse' }).click()
  try {
    const cover = page.getByRole('status', { name: 'Loading categories' }).locator('.loading-cover').first()
    await expect(cover).toBeVisible()
    const art = (await cover.boundingBox())!
    expect(art.width / art.height).toBeCloseTo(1.23)
    await page.getByLabel('Filter categories').fill('Music')
    release()
    await expect(page.locator('.category')).toContainText('Music')
    expect(await page.locator('.box-art').boundingBox()).toEqual(art)
  } finally { release() }
})

const label = (scope: Locator) => scope.getByText('Mature', { exact: true })

test('a channel that Twitch marks as mature shows in the lists and in search with a label, and its page has the title at once', async ({ page }) => {
  const { change } = await directory(page, '/#/directory/all')
  const cards = page.locator('main .stream-card')
  const card = (login: string) => cards.filter({ has: page.locator('[data-channel=' + login + ']') })
  await expect(cards).toHaveCount(12)
  await expect(label(card('studio2'))).toBeVisible()
  await expect(label(cards)).toHaveCount(2)
  await page.evaluate(() => { location.hash = '#/search?term=studio' })
  await expect(label(card('studio7'))).toBeVisible()
  await card('studio7').locator('.media-title').click()
  const info = page.locator('.channel-info.toolbar')
  await expect(info).toContainText('Lake study 7')
  await expect(label(info)).toBeVisible()
  // Twitch's own page is only read for a title that the listing leaves out.
  expect(await page.evaluate(() => Reflect.get(window, 'mediaVisits').some(({ hostname }: { hostname: string }) => hostname === 'www.twitch.tv'))).toBe(false)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(label(info)).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.keyboard.press('Alt+t')
  await page.getByRole('button', { name: 'Channel details' }).click()
  await expect(label(page.locator('.stream-overlay'))).toBeVisible()
  await page.keyboard.press('Escape')
  await change({ isMature: false, title: 'Just talking now' })
  await expect(info).toContainText('Just talking now')
  await expect(label(info)).toHaveCount(0)
})

test('the Mature label is also on the card over a name, in the sidebar’s preview and on the channel’s own page', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await directory(page, '/#/directory/all')
  await page.locator('main .stream-card [data-channel=studio2]').hover()
  await expect(page.getByRole('dialog', { name: 'Studio2' })).toContainText('League of Legends · Mature')
  await page.locator('.rail-row[href="#/live/studio2"]').hover()
  await expect(page.locator('.rail-preview')).toContainText('League of Legends · Mature')
  await page.evaluate(() => { location.hash = '#/channel/studio2' })
  await expect(page.locator('.creator-identity small')).toContainText('Mature')
})

test('the Mature label is whole and beside the bookmark button on the smallest cards', async ({ page }) => {
  await directory(page, '/#/directory/all')
  const card = page.locator('main .stream-card').filter({ has: page.locator('[data-channel=studio2]') })
  await expect(label(card)).toBeVisible()
  const hidden = () => card.evaluate(card => {
    const [label, save, picture] = ['.live-badges > :last-child', '.media-save', '.media-art'].map(part => card.querySelector(part)!.getBoundingClientRect())
    return label!.right > save!.left && label!.top < save!.bottom || label!.right > picture!.right || label!.bottom > picture!.bottom
  })
  for (const [list, width] of [[false, 440], [true, 744], [true, 320]] as const) {
    await page.setViewportSize({ width, height: 800 })
    if (list) await page.getByRole('button', { name: 'List view' }).click()
    expect(await hidden(), (list ? 'list ' : 'grid ') + width).toBe(false)
  }
})

test('a directly opened live channel links to its category even when no shelf shows it', async ({ page }) => {
  const { calls } = await directory(page, '/#/live/studio6')
  const category = page.locator('.channel-info.toolbar .game-link')
  await expect(category).toHaveText('Art')
  await expect(category).toHaveAttribute('href', '#/directory/game/art')
  await category.click()
  await expect(page).toHaveURL(/#\/directory\/game\/art$/)
  await expect(page.getByRole('heading', { name: 'Art', exact: true })).toBeVisible()
  expect(calls).toContain('TallyCategory')
})

test('a channel opened by its address has its viewer count and uptime, also on a narrow phone', async ({ page }) => {
  await directory(page, '/#/live/studio6')
  const toolbar = page.locator('.channel-info.toolbar')
  await expect(toolbar.locator('.game-link')).toHaveText('Art')
  await expect(toolbar.locator('.viewers')).toHaveText('1.2K')
  await expect(toolbar.locator('time')).toHaveAttribute('datetime', '2026-10-23T00:00:00Z')
  await page.setViewportSize({ width: 360, height: 780 })
  await expect(toolbar.locator('.viewers')).toBeVisible()
  expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('desktop search is centered in the compact header and notifications open beneath the bell', async ({ page }) => {
  await directory(page)
  const header = page.locator('header.topbar')
  const search = header.getByRole('search')
  const bell = header.getByRole('button', { name: 'My notifications' })
  for (const width of [1920, 1440, 1100, 960, 820, 740]) {
    await page.setViewportSize({ width, height: 780 })
    const box = (await search.boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThan(1)
    const nav = (await header.locator('.navigation').boundingBox())!
    expect(nav.x + nav.width).toBeLessThanOrEqual(box.x)
    expect((await header.getByRole('navigation').boundingBox())!.x).toBeGreaterThanOrEqual(box.x + box.width)
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(52)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await bell.click()
  const popup = page.getByRole('dialog', { name: 'Notifications' })
  await expect(popup).toBeVisible()
  // Narrower, a guest's bell is in the user menu.
  for (const width of [1440, 1024, 760, 440]) {
    await page.setViewportSize({ width, height: 690 })
    const target = (await bell.boundingBox())!
    const box = (await popup.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(target.y + target.height)
    expect(box.y - target.y - target.height).toBeLessThan(20)
    expect(box.x).toBeLessThan(target.x)
    expect(box.x + box.width).toBeGreaterThan(target.x + target.width / 2)
    await expect(popup).toBeInViewport({ ratio: .99 })
  }
  await page.keyboard.press('Escape')
  await expect(bell).toBeFocused()
})

/** The handle of FKN's folded bar, as large as it is on a phone. */
const handle = (page: Page) => page.evaluate(() => {
  const handle = document.createElement('div')
  handle.id = 'folded-bar'
  handle.style.cssText = 'position:fixed;top:0;left:50%;transform:translateX(-50%);width:56px;height:var(--fkn-cover-height,0px);z-index:999'
  document.body.append(handle)
})

test.describe('phone search', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 720 } })
  test('no control of the header lies under FKN’s handle, for a guest or signed in', async ({ page }) => {
    await directory(page)
    await page.locator('html').evaluate(el => el.style.setProperty('--fkn-cover-height', '24px'))
    await handle(page)
    const covered = async () => {
      const found: string[] = []
      for (const width of [320, 360, 390, 411, 439, 440, 500, 739]) {
        await page.setViewportSize({ width, height: 720 })
        found.push(...await page.locator('.topbar').evaluate((header, width) => {
          const bar = document.querySelector('#folded-bar')!.getBoundingClientRect()
          return [...header.querySelectorAll('a, button')].filter(node => {
            const { left, right, top, bottom } = node.getBoundingClientRect()
            return node.checkVisibility() && left < bar.right && right > bar.left && top < bar.bottom && bottom > bar.top
          }).map(node => width + ' ' + (node.ariaLabel ?? node.textContent))
        }, width))
      }
      return found
    }
    const signIn = page.getByRole('button', { name: 'Sign in', exact: true })
    await expect(signIn).toBeVisible()
    expect(await covered()).toEqual([])
    // The bell that made room is in the menu.
    await page.setViewportSize({ width: 390, height: 720 })
    await page.getByRole('button', { name: 'User menu' }).click()
    await expect(page.getByRole('button', { name: 'My notifications' })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.evaluate(() => Reflect.set(window, 'fixtureReturning', true))
    await signIn.click()
    await expect(page.locator('.topbar .login')).toHaveCount(0)
    expect(await covered()).toEqual([])
  })

  test('the folded FKN bar adds no header padding while search and the Docked bar stay usable', async ({ page }) => {
    await directory(page)
    await expect(page.locator('.streams .tile').first()).toBeVisible()
    const root = page.locator('html')
    const search = page.getByRole('search')
    const input = search.getByRole('combobox')
    const button = search.getByRole('button', { name: 'Search', exact: true })
    const header = page.locator('.topbar')
    await expect(header).toHaveCSS('height', '48px')
    await handle(page)
    for (const [width, cover] of [[320, 24], [390, 24], [591, 24], [1024, 16], [1440, 18]] as const) {
      await page.setViewportSize({ width, height: 720 })
      await root.evaluate((el, height) => el.style.setProperty('--fkn-cover-height', height + 'px'), cover)
      await expect(header).toHaveCSS('height', width < 740 ? '48px' : '52px')
      await expect(header).toHaveCSS('padding-top', '0px')
      if (width < 740) {
        const hit = await button.evaluate(node => {
          const rect = node.getBoundingClientRect()
          return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
        })
        expect(hit).toBe(true)
        await button.tap()
        await expect(input).toBeFocused()
      }
      const field = (await input.boundingBox())!
      if (width < 740) expect(field.y).toBeGreaterThanOrEqual(cover)
      else {
        const top = (await header.boundingBox())!
        expect(Math.abs(field.y + field.height / 2 - top.y - top.height / 2)).toBeLessThan(1)
        expect(Math.abs(field.x + field.width / 2 - width / 2)).toBeLessThan(1)
        expect(field.y + field.height / 2 - 7).toBeGreaterThanOrEqual(cover)
      }
      await input.tap()
      await expect(input).toBeFocused()
      await input.press('Escape')
    }
    await root.evaluate(el => {
      el.style.removeProperty('--fkn-cover-height')
      el.style.setProperty('--fkn-inset-top', '48px')
      el.style.marginTop = '48px'
    })
    await expect(header).toHaveCSS('height', '52px')
    expect((await header.boundingBox())!.y).toBe(48)
    const rail = page.getByRole('navigation', { name: 'Channels' })
    expect((await rail.boundingBox())!.y).toBe(100)
    await root.evaluate(el => { el.style.removeProperty('--fkn-inset-top'); el.style.removeProperty('margin-top') })
    expect((await header.boundingBox())!.y).toBe(0)
    expect((await rail.boundingBox())!.y).toBe(52)
  })

  test('a visible button opens the field and a second tap can edit the current query', async ({ page }) => {
    await directory(page)
    await expect(page.locator('.streams .tile').first()).toContainText('Studio1')
    const search = page.getByRole('search')
    const trigger = search.getByRole('button', { name: 'Search', exact: true })
    const input = search.getByRole('combobox')
    await expect(trigger).toBeVisible({ timeout: 1500 })
    await expect(input).toBeHidden()
    await trigger.tap()
    await expect(input).toBeFocused()
    await input.fill('Water colors')
    await search.getByRole('button', { name: 'Open' }).tap()
    await expect(page.getByRole('heading', { name: 'Water colors' })).toBeVisible()
    await trigger.tap()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('Water colors')
    await search.getByRole('button', { name: 'Clear search' }).tap()
    await expect(input).toHaveValue('')
    await input.fill('Studio')
    // Channels that Tally knows already stand there until Twitch has answered.
    const suggestion = page.getByRole('option').first()
    await expect(suggestion).toContainText('Studio7')
    await suggestion.tap()
    await expect(page).toHaveURL(/#\/live\/studio7$/)
    await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
    await page.keyboard.press('/')
    await expect(input).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
  })
})

test('the catalog finds a replaced client identifier split across chunks without waiting for the rest of the page', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'holdHomeTail', true))
  const { calls } = await directory(page, '/', false, 400)
  await expect(page.locator('.streams .tile').first()).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'homeReleased'))).toBe(true)
  expect(calls).toEqual(['TallyHome'])
})

// Holds Twitch's answer about the account until the test releases it.
const returning = async (page: Page, signedIn: boolean, initial?: string) => {
  await page.addInitScript(signedIn => {
    sessionStorage.setItem('tally.reconnect', '1')
    Object.assign(window, { holdSessionCheck: true, fixtureReturning: signedIn })
    const titles = new Set<string>()
    Reflect.set(window, 'titles', titles)
    new MutationObserver(() => {
      for (const title of document.querySelectorAll('main .media-title, main .feature-caption h2')) titles.add(title.textContent!)
    }).observe(document, { childList: true, subtree: true })
  }, signedIn)
  const catalog = page.waitForResponse('https://gql.twitch.tv/gql')
  const { calls } = await directory(page, initial)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishSessionCheck'))).toBe(true)
  await (await catalog).finished()
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)))
  return { calls, titles: () => page.evaluate(() => [...Reflect.get(window, 'titles') as Set<string>]) }
}

for (const initial of ['/', '/#/directory/all']) {
  test('a returning viewer sees no public channels before their own at ' + initial, async ({ page }) => {
    const { calls, titles } = await returning(page, true, initial)
    await expect(page.getByRole('status', { name: 'Loading channels' })).toBeVisible()
    await page.evaluate(() => Reflect.get(window, 'finishSessionCheck')())
    await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
    await expect(page.locator('main .stream-card .media-title').first()).toHaveText('Studio')
    await expect(page.locator('.catalog-source')).toHaveCount(0)
    expect((await titles()).filter(title => title.startsWith('Lake study'))).toEqual([])
    expect(calls).toEqual(['TallyHome'])
  })
}

test('with a language chosen, too, a returning viewer sees no public channels before their own', async ({ page }) => {
  await choose(page, { feed: { languages: ['EN'] } })
  const { calls, titles } = await returning(page, true)
  await expect.poll(() => calls).toContain('TallyLiveLanguages')
  await page.waitForTimeout(300)
  await expect(page.getByRole('status', { name: 'Loading channels' })).toBeVisible()
  expect(await titles()).toEqual([])
  await page.evaluate(() => Reflect.get(window, 'finishSessionCheck')())
  await expect(page.locator('main .stream-card .media-title').first()).toHaveText('Lake study 1')
})

test('a viewer Twitch has signed out meanwhile gets the public Home from the read that is already there', async ({ page }) => {
  const { calls, titles } = await returning(page, false)
  expect(await titles()).toEqual([])
  await page.evaluate(() => Reflect.get(window, 'finishSessionCheck')())
  await expect(page.locator('.streams .tile').first()).toContainText('Studio1')
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  expect(calls).toEqual(['TallyHome'])
})

test('Browse is the same for everybody and stays on the screen when the account is confirmed', async ({ page }) => {
  const { calls } = await returning(page, true, '/#/directory')
  const category = page.locator('.category').first()
  await expect(category).toBeVisible()
  await category.evaluate(node => { node.setAttribute('data-kept', '') })
  await page.evaluate(() => Reflect.get(window, 'finishSessionCheck')())
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  await expect(category).toHaveAttribute('data-kept', '')
  expect(calls).toEqual(['TallyHome'])
})

for (const [trouble, listing] of [['is empty', ''], ['does not load', 0]] as const) {
  test('Home shows a signed-in viewer the public channels when Twitch’s page ' + trouble, async ({ page }) => {
    await page.addInitScript(listing => {
      sessionStorage.setItem('tally.reconnect', '1')
      Object.assign(window, { fixtureReturning: true, fixturePages: { '/directory/all': listing } })
    }, listing)
    const { calls } = await directory(page)
    await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
    await expect(page.locator('.streams .tile').first()).toContainText('Studio1', { timeout: 15_000 })
    await expect(page.locator('.no-results')).toHaveCount(0)
    await expect(page.locator('.category').first()).toBeVisible()
    expect(calls).toEqual(['TallyHome'])
  })
}

test('Home says that access was declined, and shows no public channels instead', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('tally.reconnect', '1')
    Object.assign(window, { fixtureReturning: true, denyDirectory: true })
  })
  await directory(page)
  await expect(page.getByText('Twitch access declined.')).toBeVisible()
  await expect(page.locator('main .tile')).toHaveCount(0)
})

test('Home, Browse and Live share a recent public response but refresh after it expires', async ({ page }) => {
  await page.clock.install()
  const { calls } = await directory(page)
  const homes = () => calls.filter(name => name === 'TallyHome').length
  await expect(page.locator('.streams .tile').first()).toBeVisible()
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect(page.locator('.category').first()).toBeVisible()
  await page.getByRole('link', { name: 'Live Channels', exact: true }).click()
  await expect(page.getByLabel('Filter channels')).toBeVisible()
  await page.getByRole('link', { name: 'Tally home' }).click()
  await expect(page.locator('.featured')).toBeVisible()
  await page.clock.fastForward(250)
  expect(homes()).toBe(1)
  await page.clock.fastForward(31_000)
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect.poll(homes).toBe(2)
})

test('a failed Home refresh cannot keep stale live markers on cached cards or the sidebar', async ({ page }) => {
  await directory(page)
  await expect(page.locator('.streams .tile').first()).toContainText('Studio1')
  await page.getByRole('button', { name: 'User menu' }).click()
  await page.getByRole('link', { name: 'Privacy' }).click()
  await expect(page.getByRole('heading', { name: 'Privacy' })).toBeVisible()
  await page.route('https://gql.twitch.tv/gql', r => r.fulfill({ status: 503, body: '' }))
  await page.route(cdn + 'previews-ttv/**', r => r.fulfill({
    status: r.request().url().includes('bobross') ? 200 : 404, headers: { 'Access-Control-Allow-Origin': '*' },
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="18"/>',
  }))
  await page.getByRole('link', { name: 'Tally home' }).click()
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  await expect(page.locator('.streams .tile, .rail-row, .feature')).toHaveCount(0, { timeout: 900 })
})

test('card menus in a package offer an internal channel and a copyable Tally address', async ({ page }) => {
  await directory(page)
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await page.route('https://fkn.app/card-test', r => r.fulfill({
    contentType: 'text/html', body: '<iframe width="1000" height="720" sandbox="allow-same-origin allow-scripts allow-forms allow-modals" src="https://tally.test/"></iframe>',
  }))
  await page.goto('https://fkn.app/card-test')
  const frame = page.frameLocator('iframe').first()
  await frame.getByRole('button', { name: 'More about Studio1', exact: true }).click()
  const menu = frame.getByRole('group', { name: 'More about Studio1' })
  await expect(menu.locator('a[target="_blank"]')).toHaveCount(0)
  await expect(menu.getByRole('link', { name: 'View channel' })).toHaveAttribute('href', '#/channel/studio1', { timeout: 1200 })
  await menu.getByRole('button', { name: 'Copy Tally link' }).click()
  await expect(menu.getByLabel('Share link')).toHaveValue('https://tally.fkn.app/studio1')
  expect(page.context().pages()).toHaveLength(1)
})

test('a stream menu opens the selected channel in Tally without a popup or redirect', async ({ page }) => {
  await directory(page)
  await page.getByRole('button', { name: 'More about Studio1', exact: true }).click()
  const menu = page.getByRole('group', { name: 'More about Studio1' })
  await expect(menu.locator('a[target="_blank"],a[href^="http"]')).toHaveCount(0, { timeout: 1200 })
  await menu.getByRole('link', { name: 'Watch live' }).click()
  await expect(page).toHaveURL('https://tally.test/#/live/studio1')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  expect(page.context().pages()).toHaveLength(1)
})

test('direct channel links fill the sidebar from the same read as the current profile', async ({ page }) => {
  const { calls } = await directory(page, '/#/live/studio0')
  await expect(page.locator('.channel-about')).toContainText('Drawing on location')
  const rail = page.getByRole('navigation', { name: 'Channels' })
  await expect(rail.locator('a[href="#/live/studio2"] img')).toHaveAttribute('src', cdn + 'profile/2.jpg')
  await expect(rail.locator('.rail-row')).toHaveCount(6)
  await expect(rail.locator('a[href="#/live/studio7"]')).toHaveCount(0)
  expect(calls).toEqual(['TallyChannel'])
  await expect(page.locator('.toolbar .stream-title')).toContainText('Lake study 0')
})

test('a signed-in direct channel uses its own profile outside the loaded lists', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.addInitScript(() => {
    Reflect.set(window, 'fixtureReturning', true)
    sessionStorage.setItem('tally.reconnect', '1')
  })
  await directory(page, '/#/live/studio20')
  const rail = page.getByRole('navigation', { name: 'Channels' })
  await expect(rail).toHaveAttribute('data-connected', 'true')
  const active = rail.locator('.rail-row[aria-current]')
  await expect(active).toHaveCount(1)
  await expect(active).toHaveAccessibleName(/Studio20.*League of Legends.*1254 viewers/)
  await expect(active.locator('img')).toHaveAttribute('src', cdn + 'profile/20.jpg')
  await expect(rail.getByRole('region', { name: 'Followed Channels' }).locator('.rail-row[aria-current]')).toHaveCount(0)
  await expect(rail.locator('a[href="#/live/studio20"]')).toHaveCount(1)
  await expect(active).toHaveAttribute('data-live', 'true')
})

test('the collapsed rail identifies a channel on focus and hover without another media request', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1024, height: 650 })
  // A pointer that rests on a channel plays its preview, after 0.4 seconds.
  await choose(page, { previews: { enabled: false } })
  const { calls } = await directory(page, '/#/live/studio0')
  const rail = page.getByRole('navigation', { name: 'Channels' })
  const row = rail.locator('a[href="#/live/studio2"]')
  await row.hover()
  const tip = page.getByRole('tooltip')
  await expect(tip).toBeInViewport({ ratio: 1, timeout: 1500 })
  await expect(tip).toContainText('Studio2')
  await expect(tip).toContainText('Lake study 2')
  await expect(tip).toContainText('League of Legends')
  expect((await tip.boundingBox())!.x).toBeGreaterThan((await rail.boundingBox())!.width)
  await page.keyboard.press('Escape')
  await expect(tip).toHaveCount(0)
  await page.mouse.move(400, 50)
  await row.focus()
  await expect(tip).toBeVisible()
  // Option + Tab includes anchors in macOS WebKit's default keyboard navigation.
  await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab')
  await expect(rail.locator('a[href="#/live/studio3"]')).toBeFocused()
  await expect(tip).toContainText('Studio3')
  await expandSidebar(page)
  await expect(tip).toHaveCount(0)
  expect(calls).toEqual(['TallyChannel'])
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['studio0'])
})

test('Browse categories, genre shortcuts, live channel sorting and filters update the actual cards', async ({ page }) => {
  await directory(page, '/#/directory')
  await expect(page.getByRole('heading', { name: 'Browse' })).toBeVisible()
  for (const [name, result] of [['Creative', 'Art'], ['IRL', 'Just Chatting'], ['Music', 'Music'], ['Esports', 'League of Legends']] as const) {
    await page.getByRole('button', { name, exact: true }).click()
    await expect(page.locator('.category')).toHaveCount(1)
    await expect(page.locator('.category')).toContainText(result)
  }
  await page.getByRole('button', { name: 'Games', exact: true }).click()
  await page.getByLabel('Filter categories').fill('Simulation')
  await expect(page.locator('.category')).toHaveCount(1)
  await expect(page.locator('.category')).toContainText('Garden')
  await page.getByRole('link', { name: 'Live Channels', exact: true }).click()
  await expect(page.getByLabel('Filter channels')).toBeVisible()
  await page.getByLabel('Sort by').selectOption('high')
  await expect(page.getByLabel('Sort by')).toHaveValue('high')
  await expect(page.locator('.tile').first()).toContainText('Studio11')
  await page.getByLabel('Filter channels').fill('sketch4')
  await expect(page.locator('.tile')).toHaveCount(1)
  await expect(page.locator('.tile')).toContainText('Studio4')
})

test('search supports local keyboard suggestions, public results and a direct channel click', async ({ page }) => {
  const { calls } = await directory(page)
  await expect(page.locator('.streams .tile').first()).toBeVisible()
  const field = page.getByLabel('Channel or Twitch link')
  await page.keyboard.press('/')
  await expect(field).toBeFocused()
  await field.fill('Studio')
  await field.press('ArrowDown')
  await expect(page.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')
  await field.press('Escape')
  await expect(page.getByRole('listbox')).toHaveCount(0)
  expect(calls).toEqual(['TallyHome'])
  const submit = page.getByRole('button', { name: 'Open', exact: true })
  await field.fill('studio7')
  await expect(submit).toHaveAttribute('title', 'Search')
  await field.press('Enter')
  await expect(page.getByRole('heading', { name: 'studio7' })).toBeVisible()
  await expect(page.locator('.streams .tile')).toHaveCount(1)
  await page.getByRole('button', { name: 'Categories', exact: true }).click()
  await expect(page.locator('.category')).toHaveCount(1)
  await expect(page.locator('.streams .tile')).toHaveCount(0)
  await page.getByRole('button', { name: 'Channels', exact: true }).click()
  await expect(page.locator('.channel-match')).toHaveAttribute('href', '#/channel/studio7')
  await page.getByRole('link', { name: 'Watch Studio7', exact: true }).click()
  await expect(page).toHaveURL(/#\/live\/studio7$/)
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  expect(calls).toContain('TallySearch')
  await field.fill('@studio3')
  await expect(submit).toHaveAttribute('title', 'Open channel or link')
  await field.press('Enter')
  await expect(page).toHaveURL(/#\/live\/studio3$/)
})

test('search offers loaded categories and brings keyboard choices into view without sending keystrokes', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 330 })
  // The big picture on Home would look its stream up, after 0.6 seconds.
  await choose(page, { previews: { autoplay: false } })
  const { calls } = await directory(page)
  await expect(page.locator('.category').first()).toBeVisible()
  const input = page.getByRole('combobox', { name: 'Channel or Twitch link' })
  await input.fill('Studio')
  await input.press('ArrowUp')
  await expect(page.getByRole('option', { selected: true })).toBeInViewport({ ratio: 1, timeout: 1200 })
  await input.fill('Art')
  await input.press('ArrowDown')
  await expect(page.getByRole('option', { selected: true })).toHaveText('ArtCategory', { timeout: 1200 })
  expect(calls).toEqual(['TallyHome'])
  await input.press('Enter')
  await expect(page).toHaveURL(/#\/directory\/game\/art$/)
  await expect(page.locator('.game-heading h1')).toHaveText('Art')
  expect(calls).toEqual(['TallyHome', 'TallyCategory'])
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups') ?? [])).toEqual([])
})

test('theme changes persist cleanly, support narrow screens and preserve video while toggling the rail', async ({ page }) => {
  await directory(page)
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
  await page.getByRole('button', { name: 'User menu' }).click()
  await page.getByRole('button', { name: 'Dark Theme' }).click()
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(247, 247, 249)')
  await page.keyboard.press('Escape')
  await page.locator('.streams .tile').first().click()
  const same = await sameStart(page)
  await expandSidebar(page)
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  for (const width of [280, 320, 390, 580, 820, 821, 1061, 1320]) {
    await page.setViewportSize({ width, height: 850 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  expect(await same()).toBe(true)
  expect(await page.evaluate(() => [JSON.parse(localStorage.getItem('tally.prefs')!), sessionStorage.length])).toEqual([{ light: true }, 0])
  await page.reload()
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(247, 247, 249)')
})

test('phone shows chat before About and keeps the same player in view while reading the profile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await directory(page, '/#/live/studio0')
  const about = page.locator('.channel-about')
  await expect(about).toContainText('Drawing on location')
  const chat = page.getByRole('complementary', { name: 'Stream chat' })
  const player = page.locator('.player')
  const video = await player.locator('.main-video').elementHandle()
  const same = await sameStart(page)
  expect((await chat.boundingBox())!.y).toBeLessThan((await about.boundingBox())!.y)
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect(player).toBeInViewport({ ratio: 0.99 })
  await expect(about).toBeInViewport()
  expect(await video?.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  expect(await same()).toBe(true)
})

test('following without an attached session never presents the public list as follows', async ({ page }) => {
  const { calls } = await directory(page, '/#/following')
  await expect(page.getByRole('heading', { name: 'Following' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in to see followed channels' })).toBeVisible()
  await expect(page.locator('.streams .tile')).toHaveCount(0)
  expect(calls).toEqual([])
})

test('theater still allows joining Twitch chat through the native form', async ({ page }) => {
  await directory(page, '/#/live/studio0')
  await page.getByRole('button', { name: 'Theater mode', exact: true }).click()
  await page.getByRole('button', { name: 'Sign in to chat' }).click()
  const login = page.getByRole('dialog', { name: 'Sign in to Twitch' })
  await expect(login).toBeVisible()
  await page.getByRole('button', { name: 'Close sign-in' }).click()
  await expect(login).toBeHidden()
  await expect(page.locator('.watch.theater')).toBeVisible()
})

test('mobile views receive Twitch desktop pages and guest home offers retry when the directory fails', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => Reflect.set(window, 'mobileRedirect', true))
  await directory(page, '/', false, 503)
  await expect(page.locator('.rail-row, .streams .tile')).toHaveCount(0)
  const retry = page.getByRole('button', { name: 'Retry' })
  await expect(retry).toBeVisible()
  await retry.click()
  await expect(page.getByRole('link', { name: 'Live on Twitch' })).toBeVisible()
  await expect(page.locator('.streams .tile').first()).toContainText('Studio1')
})
