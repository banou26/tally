import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'
import { broken, category, live, loading, nothing, pages, side, video } from '../fixtures/following'

/** A viewer whose Twitch is in another language, and what its pages say. */
const open = async (page: Page, language: string, start: string, contents: Record<string, string>, rail = '') => {
  await serve(page, 'dist')
  await page.addInitScript(state => {
    Object.assign(window, { fixtureReturning: true, channelPage: true }, state)
    if (window === top) sessionStorage.setItem('tally.reconnect', '1')
  }, { fixtureLanguage: language, fixturePages: contents, fixtureRail: rail })
  await page.goto(start)
}
const visit = (page: Page, tab: string) => page.evaluate(hash => { location.hash = hash }, '#/following' + tab)
const opened = (page: Page, tab: string) => expect.poll(() => page.evaluate(() => Reflect.get(window, 'framePaths')?.at(-1)))
  .toBe('/directory/following' + tab)
const retry = (page: Page) => page.locator('main').getByRole('button', { name: 'Retry' })
const sidebar = (page: Page) => page.getByRole('region', { name: 'Followed Channels' })

/** As Twitch writes them: how many watch three channels, the views of a recording with what Tally makes of them, and its day. */
const written = {
  'pt-BR': { counts: ['561', '48\u00a0mil', '1,2\u00a0mil'], viewers: ' espectadores',
    views: ['18,5\u00a0mil visualizações', '18.5K views'], day: '24 de dez. de 2026' },
  'de-DE': { counts: ['561', '48.018', '1.185'], viewers: ' Zuschauer', views: ['18.492 Aufrufe', '18.5K views'], day: '24. Dez. 2026' },
  'ru-RU': { counts: ['561', '48\u00a0018', '1,2\u00a0тыс.'], viewers: ' зрителей', views: ['18\u00a0493 просмотра', '18.5K views'], day: '24 дек. 2026 г.' },
  'ja-JP': { counts: ['561', '4.8万', '1,185'], viewers: '人の視聴者', views: ['1.8万回の視聴数', '18K views'], day: '2026年12月24日' },
  'ar-SA': { counts: ['561', '48\u00a0ألف', '1.2\u00a0ألف'], viewers: ' مشاهدًا', views: ['18.5\u00a0ألف مشاهدة', '18.5K views'], day: '24 ديسمبر 2026' },
}
for (const [language, { counts, viewers, views, day }] of Object.entries(written)) {
  test('counts, their order and days are right while Twitch is in ' + language, async ({ page }) => {
    const rooms = ['moor', 'lake', 'pond']
    await open(page, language, '/#/following/live', {
      '/directory/following/live': rooms.map((login, i) => live(login, login + ' paints', login).replace('1.8K viewers', counts[i] + viewers)).join(''),
      '/directory/following/games': category('art', 'Art').replace('2.5K viewers', counts[1] + viewers),
      '/directory/following/videos': video(100, '').replace('56 views', views[0]!).replace('Dec 19, 2026', day),
    }, [...rooms, 'reed'].map((login, i) => side.replaceAll('studio', login).replace('Studio', login).replace('1.8K', counts[i] ?? 'Offline')).join(''))
    const main = page.locator('main')
    await main.getByLabel('Sort by').selectOption('high')
    await expect(main.locator('.stream-card .card-copy strong')).toHaveText(['lake paints', 'pond paints', 'moor paints'])
    await expect(main.locator('.stream-card').first()).toContainText('48K')
    await expect(main.locator('.stream-card small')).toHaveCount(0)
    await visit(page, '/games')
    await expect(main.locator('.category')).toContainText('48K watching')
    await visit(page, '/videos')
    await expect(main.locator('.following-video')).toContainText(views[1]!)
    await main.getByRole('button', { name: 'Timeline view' }).click()
    await expect(main.locator('[data-day="2026-12-24"] .tile')).toHaveAttribute('href', '#/video/100')
    const rows = sidebar(page).locator('.rail-row strong')
    await expect(rows).toHaveText([...rooms, 'reed'])
    await expect(sidebar(page).locator('.rail-count')).toHaveText(['561', '48K', '1.2K'])
    await sidebar(page).getByRole('button', { name: 'Sort followed channels' }).click()
    await page.getByRole('button', { name: 'Viewers (descending)' }).click()
    await expect(rows).toHaveText(['lake', 'pond', 'moor', 'reed'])
  })
}

test('two close counts of a German page keep their order in the list and in the sidebar', async ({ page }) => {
  const rooms = Object.entries({ pond: '48.018', lake: '48.049' })
  await open(page, 'de-DE', '/#/following/live', {
    '/directory/following/live': rooms.map(([login, count]) => live(login, login + ' paints', login).replace('1.8K viewers', count + ' Zuschauer')).join(''),
    '/directory/following/games': category('art', 'Art').replace('2.5K viewers', '48.018 Zuschauer'),
  }, rooms.map(([login, count]) => side.replaceAll('studio', login).replace('Studio', login).replace('1.8K', count)).join(''))
  await page.locator('main').getByLabel('Sort by').selectOption('high')
  await expect(page.locator('main .stream-card .card-copy strong')).toHaveText(['lake paints', 'pond paints'])
  await sidebar(page).getByRole('button', { name: 'Sort followed channels' }).click()
  await page.getByRole('button', { name: 'Viewers (descending)' }).click()
  await expect(sidebar(page).locator('.rail-row strong')).toHaveText(['lake', 'pond'])
  await visit(page, '/games')
  await expect(page.locator('main .category').getByTitle('48018 viewers')).toHaveText('48K watching')
})

test.describe('in a Spanish browser', () => {
  test.use({ locale: 'es-ES' })
  test('a million on a Czech page is no thousand', async ({ page }) => {
    await open(page, 'cs-CZ', '/#/following/videos', { '/directory/following/videos': video(100, '').replace('56 views', '1,2 mil. zhlédnutí') })
    await expect(page.locator('main .following-video')).toContainText('1.2M views')
  })
})

test.describe('in an Egyptian browser', () => {
  test.use({ locale: 'ar-EG' })
  test('a day has the digits 0 to 9, and does not mix with the count beside it', async ({ page }) => {
    await open(page, 'en-US', '/#/following/videos', { '/directory/following/videos': video(100, '') })
    await page.getByRole('button', { name: 'Timeline view' }).click()
    await expect(page.locator('main [data-day="2026-12-19"] h2 bdi')).toHaveText(/19.*12.*2026/)
    const line = page.locator('main .following-video small')
    await expect(line).toHaveText(/^19 .* 2026 · 56 views$/)
    await expect(line.locator('bdi')).toHaveText([/2026$/, '56 views'])
  })
})

test('a tab without anything to list says so on a German page', async ({ page }) => {
  await page.clock.install()
  await open(page, 'de-DE', '/#/following/live', {
    // A followed category can be live while no channel is.
    '/directory/following': nothing.live + nothing.videos + '<div class="tw-tower">' + category('art', 'Art') + '</div>',
    '/directory/following/live': nothing.live, '/directory/following/videos': nothing.videos,
    '/directory/following/games': nothing.games, '/directory/following/channels': nothing.channels,
  })
  for (const [tab, words] of [
    ['/live', 'No followed channels are live.'], ['/videos', 'No videos from followed channels.'],
    ['/games', 'No followed categories.'], ['/channels', 'No followed channels.'], ['', 'No updates from followed channels.'],
  ] as const) {
    await visit(page, tab)
    await opened(page, tab)
    // Continue watching can come later on these two.
    if (!tab || tab === '/videos') await page.clock.runFor(6000)
    await expect(page.locator('main')).toContainText(words)
    await expect(retry(page)).toHaveCount(0)
  }
})

test('a list that Twitch could not load can be tried again at once, and the sidebar still fills', async ({ page }) => {
  const paths = Object.keys(pages).filter(path => path.startsWith('/directory/following'))
  await open(page, 'de-DE', '/#/following', Object.fromEntries(paths.map(path => [path, broken])), side)
  for (const path of paths) {
    const tab = path.replace('/directory/following', '')
    await visit(page, tab)
    await opened(page, tab)
    await expect(page.locator('main')).toContainText('Couldn’t load this list.')
    await expect(page.locator('.following-empty')).toHaveCount(0)
    await expect(sidebar(page).locator('.rail-count')).toHaveText('1.8K')
  }
  await visit(page, '/live')
  await expect(retry(page)).toBeVisible()
  await page.evaluate(contents => Reflect.set(window, 'fixturePages', contents), pages)
  await retry(page).click()
  await expect(page.locator('main .stream-card')).toContainText('Plein air')
  await expect(retry(page)).toHaveCount(0)
})

for (const [name, tab, contents] of [
  ['a Live tab', '/live', loading],
  // It says from the start that there are no videos and no categories.
  ['an Overview', '', loading + nothing.videos + nothing.games],
] as const) test(name + ' that never finishes loading does not count as empty, and the sidebar still fills', async ({ page }) => {
  await page.clock.install()
  await open(page, 'de-DE', '/#/following' + tab, { ['/directory/following' + tab]: contents }, side)
  await opened(page, tab)
  await page.clock.runFor(14_000)
  await expect(page.locator('main')).toContainText('Couldn’t load this list.')
  await expect(retry(page)).toBeVisible()
  await expect(page.locator('.following-empty')).toHaveCount(0)
  await expect(sidebar(page).locator('.rail-count')).toHaveText('1.8K')
})
