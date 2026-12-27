import { expect, test, type Page } from '@playwright/test'
import { choose, saved, serve } from './fixture'
import { pages, side } from '../fixtures/following'

const tab = (page: Page, name: string) => page.getByRole('navigation', { name: 'Following views' }).getByRole('link', { name, exact: true })
const titles = (page: Page) => page.locator('main .media-title')
const cell = (page: Page, day: string) => page.locator('button[data-date="' + day + '"]')
const more = (page: Page) => page.getByRole('button', { name: 'Show more', exact: true })
const reads = (page: Page) => page.evaluate(() => Reflect.get(window, 'broadcastReads') ?? [])
const setup = async (page: Page, { guest = false, cloud = false, mode = '', start = '/#/following/timeline' } = {}) => {
  await serve(page, cloud ? 'build' : 'dist')
  await page.clock.setFixedTime(new Date(2026, 11, 26, 18))
  await page.addInitScript(({ guest, cloud, mode, pages, side }) => {
    if (window !== top) return
    if (!guest) sessionStorage.setItem('tally.reconnect', cloud ? 'cloud' : '1')
    const history: (string | null)[] = []
    const video = (id: number, login: string, title: string, day: number, hour: number) => ({
      id: String(id), title, broadcastType: 'ARCHIVE', status: 'RECORDED', lengthSeconds: 3600, viewCount: 78,
      createdAt: new Date(2026, 11, day, hour, 5).toISOString(), game: { displayName: 'Art', slug: 'art' },
      owner: { login, displayName: login === 'lake' ? 'Laké' : login, roles: { isPartner: login === 'lake' } },
      previewThumbnailURL: 'https://static-cdn.jtvnw.net/' + id + '.jpg',
      self: { viewingHistory: { position: id === 101 ? 900 : 0 } },
      moments: { edges: id === 102 ? [] : [{ node: { positionMilliseconds: 123_000, description: 'Watercolor' } }] },
    })
    Object.assign(window, {
      fixtureReturning: true, extensionMissing: cloud, fixturePages: pages, accountRail: side,
      mediaPage: true, broadcastReads: history, mode, requireChapterFields: true,
      accountOptions: { chat: { handle: async (name: string, { cursor }: { cursor?: string }) => {
        if (name !== 'TallyFollowingBroadcasts') throw Error('Unexpected account operation')
        history.push(cursor ?? null)
        const state = Reflect.get(window, 'mode')
        if (state === 'late' || state === 'hold-next' && cursor) {
          await new Promise(resolve => { Reflect.set(window, 'finishBroadcasts', resolve) })
        }
        if (state === 'failure' && cursor) throw Error('Try again')
        const repeated = video(102, 'river', 'Morning draw', 26, 8)
        if (state === 'month' || state === 'loop') {
          const pages = [
            Array.from({ length: 50 }, (_, i) => video(200 + i, 'lake', 'Stream ' + i, 26 - Math.floor(i / 20), 23 - i % 20)),
            [{ ...repeated, status: 'RECORDING' }],
            [video(249, 'lake', 'Overlap', 24, 14), video(300, 'lake', 'First day', 1, 0)],
            [video(301, 'lake', 'Previous month', 0, 23)],
            [video(302, 'lake', 'Earlier in November', -2, 8)],
          ]
          const index = Number(cursor ?? 0)
          if (history.length > pages.length || !pages[index]) throw Error('Unexpected page')
          const after = state === 'loop' && index === 2 ? '1' : String(index + 1)
          return { currentUser: { id: '42', followedVideos: {
            edges: pages[index]!.map(node => ({ node, cursor: after })), pageInfo: { hasNextPage: index < pages.length - 1 },
          } } }
        }
        if (cursor && cursor !== 'older-page') throw Error('Wrong page')
        const items = state === 'empty' || cursor && state === 'empty-last' ? [] : cursor ? [
          repeated, video(103, 'lake', 'Night draw', 25, 23),
        ] : [
          repeated, video(101, 'lake', 'Evening draw', 26, 17),
          { ...video(104, 'lake', 'Short highlight', 25, 16), broadcastType: 'HIGHLIGHT' },
          video(105, 'hidden', 'Hidden channel', 26, 15),
          ...(['manual', 'expired'].includes(state) ? [video(106, 'lake', 'Last month', 0, 10)] : []),
        ]
        return { currentUser: { id: state === 'changed' && cursor ? '43' : '42', followedVideos: {
          edges: items.map(node => ({ node, cursor: 'older-page' })), pageInfo: { hasNextPage: !cursor && !!items.length },
        } } }
      } } },
    })
  }, { guest, cloud, mode, pages, side })
  await saved(page, { 'hide/hidden': { at: 1, value: true } })
  await page.goto(start)
}

test.describe('a month of broadcasts across the local midnight boundary', () => {
  test.use({ timezoneId: 'Asia/Tokyo' })

  test('loads the whole current month, including a partly loaded day and a page after a filtered one', async ({ page }) => {
    await setup(page, { mode: 'month' })
    await expect(cell(page, '2026-12-01')).toBeEnabled()
    await expect(cell(page, '2026-12-24')).toHaveAccessibleName(/10 recordings/)
    await expect.poll(() => reads(page)).toEqual([null, '1', '2', '3'])
    expect((await page.evaluate(() => Reflect.get(window, 'framePaths') as string[]))
      .filter(path => path === '/directory/following/channels')).toHaveLength(1)
    await cell(page, '2026-12-01').click()
    await expect(titles(page)).toHaveText('First day')
    await expect(page.locator('.broadcast-time')).toHaveText('00:05')
    await page.getByRole('button', { name: 'Previous month with recordings' }).click()
    await expect(titles(page)).toHaveText('Previous month')
    await more(page).click()
    await expect(cell(page, '2026-11-28')).toBeEnabled()
    await expect(page.locator('main .expand-row')).toHaveCount(0)
    expect(await reads(page)).toEqual([null, '1', '2', '3', '4'])
  })
})

for (const mode of ['empty-last', 'loop']) test('a terminal broadcast page leaves no footer or extra request: ' + mode, async ({ page }) => {
  await setup(page, { mode })
  await expect.poll(() => reads(page)).toEqual(mode === 'loop' ? [null, '1', '2'] : [null, 'older-page'])
  await expect(page.getByTitle('Twitch account', { exact: true })).toHaveCount(0)
  await expect(page.locator('main .expand-row, main .no-results')).toHaveCount(0)
  await expect(titles(page).first()).toBeVisible()
})

test('leaving while the month loads stops paging and ignores the pending answer', async ({ page }) => {
  await setup(page, { mode: 'hold-next' })
  await expect.poll(() => reads(page)).toEqual([null, 'older-page'])
  await tab(page, 'Videos').click()
  await expect(page.getByRole('heading', { name: 'Latest videos' })).toBeVisible()
  await expect(page.getByTitle('Twitch account', { exact: true })).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'finishBroadcasts')())
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'chatAnswers'))).toBe(2)
  await expect(page.getByRole('region', { name: 'Recording calendar' })).toHaveCount(0)
})

test('Following has a separate broadcast timeline that keeps its place and filters across pages', async ({ page }) => {
  await setup(page, { start: '/#/following/videos', mode: 'hold-next' })
  await expect(page.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true')
  await tab(page, 'Timeline').click()
  await expect(page).toHaveURL(/#\/following\/timeline$/)
  await expect(tab(page, 'Timeline')).toHaveAttribute('aria-current', 'page')
  await expect(titles(page)).toHaveText(['Evening draw', 'Morning draw'])
  await expect(page.getByRole('region', { name: 'Recording calendar' })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Recording view' })).toHaveCount(0)
  await expect(page.locator('main [data-day] h2')).toHaveText('Today')
  await expect(page.locator('main .broadcast-time')).toHaveText(['17:05', '08:05'])
  await expect(page.getByRole('heading', { name: 'Continue watching' })).toHaveCount(0)
  const first = page.locator('main article').first()
  await expect(first.locator('.tile')).toHaveAttribute('href', '#/video/101?t=900s')
  await expect(first.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25')
  await expect(first.locator('.video-owner')).toHaveAttribute('href', '#/channel/lake')
  await expect(first.getByRole('img', { name: 'Verified' })).toBeVisible()
  const search = page.getByLabel('Search recordings')
  await search.fill('lake art')
  await expect(titles(page)).toHaveText(['Evening draw'])
  await expect.poll(() => reads(page)).toEqual([null, 'older-page'])
  await expect(more(page)).toHaveCount(0)
  await expect(page.getByTitle('Twitch account', { exact: true })).toHaveCount(1)
  await page.evaluate(() => Reflect.get(window, 'finishBroadcasts')())
  await expect(cell(page, '2026-12-25')).toHaveAccessibleName(/1 recording$/)
  await expect(titles(page)).toHaveText(['Evening draw'])
  await expect(more(page)).toHaveCount(0)
  await cell(page, '2026-12-25').click()
  await expect(page.locator('main [data-day] h2')).toHaveText('Yesterday')
  await expect(titles(page)).toHaveText(['Night draw'])
  await search.clear()
  await expect(cell(page, '2026-12-25')).toHaveAttribute('aria-pressed', 'true')
  await cell(page, '2026-12-26').click()
  await page.getByLabel('Sort recordings').selectOption('oldest')
  await expect(titles(page)).toHaveText(['Morning draw', 'Evening draw'])
  await page.getByRole('button', { name: 'Date range' }).click()
  await page.getByLabel('To', { exact: true }).fill('2026-12-25')
  await expect(titles(page)).toHaveText(['Night draw'])
  await search.fill('nowhere')
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(cell(page, '2026-12-26')).toHaveAccessibleName(/2 recordings/)
  await expect(cell(page, '2026-12-25')).toHaveAccessibleName(/1 recording$/)
  expect(await reads(page)).toEqual([null, 'older-page'])
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(/Evening draw|older-page|Night draw|nowhere/)
  await tab(page, 'Videos').click()
  await expect(page.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { name: 'Continue watching' })).toBeVisible()
})

test('Following Timeline always shows the calendar and timed list, even with an old layout saved', async ({ page }) => {
  await choose(page, { feed: { followingTimelineView: 'timeline', followingVideosView: 'grid' } })
  await setup(page)
  const calendar = page.getByRole('region', { name: 'Recording calendar' })
  const switcher = page.getByRole('button', { name: /^(Grid|Timeline|Calendar) view$/ })
  const search = page.getByLabel('Search recordings')
  await expect(calendar).toBeVisible()
  await expect(switcher).toHaveCount(0)
  const today = cell(page, '2026-12-26')
  const yesterday = cell(page, '2026-12-25')
  await expect(today).toHaveAttribute('aria-pressed', 'true')
  await expect(today).toHaveAccessibleName(/2 recordings/)
  await expect(yesterday).toBeEnabled()
  await expect(titles(page)).toHaveText(['Evening draw', 'Morning draw'])
  await yesterday.click()
  await expect(titles(page)).toHaveText(['Night draw'])
  await expect(page.locator('.broadcast-time')).toHaveText('23:05')
  await search.fill('river')
  await expect(today).toHaveAttribute('aria-pressed', 'true')
  await expect(titles(page)).toHaveText(['Morning draw'])
  await search.clear()
  await today.click()
  await expect(page.locator('.broadcasts .tile').first()).toHaveAttribute('href', '#/video/101?t=900s')
  await expect(page.getByRole('button', { name: /^Chapters for/ })).toHaveCount(1)
  for (const width of [1440, 760, 390, 320, 280]) {
    await page.setViewportSize({ width, height: 890 })
    await expect(today).toBeInViewport({ ratio: 1 })
    const picker = (await calendar.boundingBox())!
    const list = (await page.locator('main .broadcasts').boundingBox())!
    if (width === 1440) expect(picker.x + picker.width).toBeLessThanOrEqual(list.x)
    else expect(picker.y + picker.height).toBeLessThanOrEqual(list.y)
    const filter = (await search.boundingBox())!
    const sort = (await page.getByLabel('Sort recordings').boundingBox())!
    if (width <= 390) expect(filter.y + filter.height).toBeLessThanOrEqual(sort.y)
    else expect(filter.y).toBeLessThan(sort.y + sort.height)
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  expect(await reads(page)).toEqual([null, 'older-page'])
  await tab(page, 'Videos').click()
  await expect(page.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true')
  await tab(page, 'Timeline').click()
  await page.reload()
  await expect(calendar).toBeVisible()
  await expect(switcher).toHaveCount(0)
  await expect(today).toBeVisible()
  await expect(search).toHaveValue('')
  expect(await page.evaluate(() => localStorage.getItem('tally.prefs'))).not.toMatch(/river|lake|2026-12|Evening draw|older-page/)
})

test('all Timeline pages include chapter markers, never an empty menu or an extra metadata read', async ({ page }) => {
  const requests: string[] = []
  page.on('request', request => {
    if (request.url() === 'https://gql.twitch.tv/gql' && request.method() === 'POST' &&
      request.postData()?.includes('TallyVideo(')) requests.push(request.url())
  })
  await setup(page)
  await expect(titles(page)).toHaveText(['Evening draw', 'Morning draw'])
  const buttons = page.getByRole('button', { name: /^Chapters for/ })
  await expect(buttons).toHaveCount(1)
  await expect(buttons).toHaveAccessibleName('Chapters for Evening draw')
  await buttons.click()
  await expect(page.getByRole('link', { name: /Watercolor/ })).toHaveAttribute('href', '#/video/101?t=123s')
  await page.keyboard.press('Escape')
  await expect(page.locator('main article .tile').first()).toHaveAttribute('href', '#/video/101?t=900s')
  await page.locator('main article').nth(1).locator('.tile').focus()
  await expect(buttons).toHaveCount(1)
  await cell(page, '2026-12-25').click()
  await expect(buttons).toHaveAccessibleName('Chapters for Night draw')
  await buttons.click()
  await expect(page.getByRole('link', { name: /Watercolor/ })).toHaveAttribute('href', '#/video/103?t=123s')
  expect(requests).toEqual([])
  expect(await reads(page)).toEqual([null, 'older-page'])
})

test('the website keeps the loaded history and the filter when the next request needs a retry', async ({ page }) => {
  await setup(page, { cloud: true, mode: 'failure' })
  await expect(titles(page)).toHaveText(['Evening draw', 'Morning draw'])
  await expect(page.getByRole('navigation', { name: 'Channels', exact: true }).locator('a[href="/studio"]')).toBeVisible()
  await page.getByLabel('Search recordings').fill('river')
  const retry = page.getByRole('button', { name: 'Retry' })
  await expect(retry).toBeVisible()
  await expect(titles(page)).toHaveText(['Morning draw'])
  await page.evaluate(() => Reflect.set(window, 'mode', ''))
  await retry.click()
  await expect(page.locator('main .no-results, main .expand-row')).toHaveCount(0)
  await expect(page.getByLabel('Search recordings')).toHaveValue('river')
  await page.getByLabel('Search recordings').clear()
  await expect(titles(page)).toHaveText(['Evening draw', 'Morning draw'])
  await cell(page, '2026-12-25').click()
  await expect(titles(page)).toHaveText(['Night draw'])
  expect(await reads(page)).toEqual([null, 'older-page', 'older-page'])
  await expect(page.getByRole('navigation', { name: 'Channels', exact: true }).locator('a[href="/studio"]')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'chatOperations').map((op: {cookies: string}) => op.cookies)))
    .toEqual(['persistent', 'persistent', 'persistent'])
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
})

test('guests get a sign-in button and an empty account gets an empty timeline', async ({ page }) => {
  await setup(page, { guest: true, mode: 'empty' })
  const enter = page.getByRole('button', { name: 'Sign in to see followed channels' })
  await expect(enter).toBeVisible()
  expect(await reads(page)).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'signInCards'))).toBeUndefined()
  await enter.click()
  await expect(page.getByText('No recent broadcasts from followed channels.')).toBeVisible()
  await expect(more(page)).toHaveCount(0)
  expect(await reads(page)).toEqual([null])
})

test('a saved refusal stays quiet, and Retry can ask to read the broadcasts', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'skipAccess', ['evaluation']))
  await setup(page, { guest: true })
  await page.getByRole('button', { name: 'Sign in to see followed channels' }).click()
  await expect(page.locator('main')).toContainText('Twitch access declined.')
  expect(await reads(page)).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'frameAsks'))).not.toContain('evaluation')
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(titles(page)).toHaveCount(2)
  await expect.poll(() => reads(page)).toEqual([null, 'older-page'])
})

for (const mode of ['changed', 'expired']) test('a Twitch account that ' + mode + ' between pages clears the timeline', async ({ page }) => {
  await setup(page, { mode })
  if (mode === 'expired') {
    await expect(titles(page)).toHaveCount(2)
    await page.evaluate(() => Reflect.set(window, 'expired', true))
    await more(page).click()
  } else await expect.poll(() => reads(page)).toEqual([null, 'older-page'])
  await expect(page.getByRole('button', { name: 'Sign in to see followed channels' })).toBeVisible()
  await expect(titles(page)).toHaveCount(0)
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
})

test('leaving while broadcasts load removes their page and ignores a late answer', async ({ page }) => {
  await setup(page, { mode: 'late' })
  await expect.poll(() => reads(page)).toEqual([null])
  await expect(page.getByRole('status', { name: 'Loading Following' }).locator('.broadcasts')).toBeVisible()
  await tab(page, 'Videos').click()
  await expect(page.getByRole('heading', { name: 'Latest videos' })).toBeVisible()
  await expect(page.getByTitle('Twitch account', { exact: true })).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'finishBroadcasts')())
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'chatAnswers'))).toBe(1)
  await expect(page.getByText('Evening draw')).toHaveCount(0)
  await expect(tab(page, 'Videos')).toHaveAttribute('aria-current', 'page')
})

test('refusing a later page hides the earlier broadcasts until an explicit retry', async ({ page }) => {
  await setup(page, { mode: 'manual' })
  await expect(titles(page)).toHaveCount(2)
  await page.evaluate(() => Reflect.set(window, 'denyEvaluation', true))
  await more(page).click()
  await expect(page.locator('main')).toContainText('Twitch access declined.')
  await expect(titles(page)).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window, 'denyEvaluation', false))
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(titles(page)).toHaveCount(2)
  expect(await reads(page)).toEqual([null, null])
})

test('the account menu opens the timeline and broadcast actions fit narrow screens', async ({ page }) => {
  await setup(page, { start: '/#/privacy' })
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'User menu' }).click()
  await page.getByRole('link', { name: 'Broadcast timeline' }).click()
  await expect(titles(page)).toHaveCount(2)
  await page.getByRole('button', { name: 'Date range' }).click()
  for (const width of [1440, 900, 730, 570, 420, 390, 320, 280]) {
    await page.setViewportSize({ width, height: 850 })
    await expect(tab(page, 'Timeline')).toBeInViewport({ ratio: 1 })
    await expect(page.locator('main .broadcast-time').first()).toBeInViewport({ ratio: 1 })
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  const card = page.locator('main article').first()
  await card.getByRole('button', { name: 'Save for later' }).click()
  await expect(card.getByRole('button', { name: 'Remove bookmark' })).toBeVisible()
  const menu = card.getByRole('button', { name: 'Options for Evening draw' })
  await menu.click()
  await expect(card.getByRole('link', { name: 'Start from beginning' })).toHaveAttribute('href', '#/video/101')
  await expect(card.getByRole('button', { name: 'Download' })).toBeVisible()
  await page.keyboard.press('Escape')
  await card.locator('.media-title').click()
  await expect(page).toHaveURL(/#\/video\/101\?t=900s$/)
})
