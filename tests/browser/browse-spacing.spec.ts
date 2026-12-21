import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { serve } from './fixture'

const browse = async (page: Page) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'catalogPage', true))
  const games = Array.from({ length: 12 }, (_, i) => ({ node: {
    displayName: 'Drawing ' + i, slug: 'drawing-' + i, viewersCount: 500,
    boxArtURL: 'https://static-cdn.jtvnw.net/art-' + i + '.jpg', tags: [{ localizedName: 'Art' }, { localizedName: 'Science discussion' }],
  } }))
  const streams = games.map(({ node: game }, i) => ({ node: {
    broadcaster: { login: 'artist' + i, displayName: 'Artist' + i }, game, type: 'live', viewersCount: 21,
    title: 'A study in still life', freeformTags: [{ name: 'Drawing' }, { name: 'English' }],
  } }))
  await page.route('https://gql.twitch.tv/gql', r => r.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID, Content-Type' },
    json: { data: { games: { edges: games }, streams: { edges: streams } } },
  }))
  await page.goto('/#/directory')
  await expect(page.locator('.category')).toHaveCount(games.length)
  await page.evaluate(() => document.fonts.ready.then(() => true))
}

const firstRow = (cards: Locator) => cards.evaluateAll(elements => {
  const tops = elements.map(e => e.getBoundingClientRect().top)
  return tops.filter(top => top === tops[0]).length
})

test('Browse fits six categories and four streams at the measured desktop size', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await browse(page)
  const categories = page.locator('.category')
  expect(await firstRow(categories)).toBe(6)
  const header = (await page.locator('.topbar').boundingBox())!
  const top = header.y + header.height
  expect(header.height).toBe(52)
  const title = (await page.getByRole('heading', { name: 'Browse' }).boundingBox())!
  expect(Math.round(title.x)).toBe(251)
  expect(Math.round(title.y - top)).toBe(27)
  const games = (await page.getByRole('button', { name: 'Games', exact: true }).boundingBox())!
  expect(Math.round(games.height)).toBe(32)
  expect(Math.round(games.y - top)).toBe(85)
  const live = page.getByRole('link', { name: 'Live Channels', exact: true })
  expect(await page.locator('.filter-field').boundingBox()).toMatchObject({ y: top + 26, width: 285, height: 38 })
  expect(await page.getByLabel('Sort by').boundingBox()).toMatchObject({ y: top + 84, height: 33 })
  const cover = (await categories.first().locator('.box-art').boundingBox())!
  expect(Math.round(cover.x)).toBe(251)
  expect(cover.y - top).toBe(137)
  expect(cover.width / cover.height).toBeCloseTo(1.23)
  await expect(page.getByRole('heading', { name: 'Smaller live rooms' })).toBeInViewport()
  await live.click()
  const streams = page.locator('.stream-card')
  await expect(streams).toHaveCount(12)
  expect(await firstRow(streams)).toBe(4)
  const card = streams.first()
  const avatar = (await card.locator('.avatar').boundingBox())!
  expect(avatar.width).toBeCloseTo(33, 3)
  for (const selector of ['.card-copy strong', '.video-owner', '.game-link']) {
    expect((await card.locator(selector).first().boundingBox())!.x).toBeCloseTo(avatar.x + 43, 3)
  }
  await expect(card.locator('.video-owner')).toHaveCSS('font-size', '13px')
  await expect(card.locator('.game-link')).toHaveCSS('font-size', '12.5px')
  await card.getByRole('button', { name: 'More about Artist0' }).click()
  await expect(card.locator('.tags a').first()).toBeVisible()
})

test('compact Browse keeps type shortcuts and filter controls reachable without page overflow', async ({ page }) => {
  await browse(page)
  const sort = page.getByLabel('Sort by')
  await sort.selectOption('high')
  for (const width of [280, 390, 600, 820, 1061]) {
    await page.setViewportSize({ width, height: 812 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await expect(page.getByLabel('Filter categories')).toBeInViewport({ ratio: 1 })
    await expect(sort).toBeInViewport({ ratio: 1 })
    expect((await sort.boundingBox())!.width).toBeGreaterThanOrEqual(74)
    await expect.poll(() => page.locator('.category strong').first().evaluate(el => el.clientWidth >= el.scrollWidth)).toBe(true)
    await expect(page.locator('.category strong').first()).toHaveAttribute('title', /Science discussion/)
  }
  await page.setViewportSize({ width: 280, height: 720 })
  const last = page.getByRole('button', { name: 'Esports' })
  await last.focus()
  await expect(last).toBeInViewport({ ratio: 1 })
  await last.press('Enter')
  await expect(last).toHaveAttribute('aria-pressed', 'true')
})
