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

test('Browse fits seven categories and four streams at the measured desktop size', async ({ page }) => {
  await page.setViewportSize({ width: 1574, height: 1253 })
  await browse(page)
  const categories = page.locator('.category')
  expect(await firstRow(categories)).toBe(7)
  expect(await page.getByRole('heading', { name: 'Browse' }).boundingBox()).toMatchObject({ x: 264, y: 74, height: 60 })
  expect(await page.getByRole('button', { name: 'Games', exact: true }).boundingBox()).toMatchObject({ x: 268, y: 162, height: 45 })
  const live = page.getByRole('link', { name: 'Live Channels', exact: true })
  expect(await live.boundingBox()).toMatchObject({ y: 239, height: 32 })
  expect(await page.getByLabel('Filter categories').boundingBox()).toMatchObject({ x: 264, y: 295, width: 268, height: 32 })
  expect(await page.getByLabel('Sort by').boundingBox()).toMatchObject({ y: 295, width: 197, height: 32 })
  const cover = (await categories.first().locator('.box-art').boundingBox())!
  expect(cover).toMatchObject({ x: 264, y: 347 })
  expect(cover.width / cover.height).toBeCloseTo(3 / 4)
  await live.click()
  const streams = page.locator('.stream-card')
  await expect(streams).toHaveCount(12)
  expect(await firstRow(streams)).toBe(4)
  const card = streams.first()
  const avatar = (await card.locator('.avatar').boundingBox())!
  expect(avatar.width).toBe(40)
  for (const selector of ['.card-copy strong', '.card-copy span', '.game-link', '.tags a']) {
    expect((await card.locator(selector).first().boundingBox())!.x).toBe(avatar.x + 48)
  }
  await expect(card.locator('.card-copy span')).toHaveCSS('font-size', '14px')
  await expect(card.locator('.game-link')).toHaveCSS('font-size', '14px')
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
    expect((await sort.boundingBox())!.width).toBeGreaterThanOrEqual(150)
    await expect.poll(() => page.locator('.category .tags > span').first().evaluate(el => el.clientWidth >= el.scrollWidth)).toBe(true)
  }
  await page.setViewportSize({ width: 280, height: 720 })
  const last = page.getByRole('button', { name: 'Esports' })
  await last.focus()
  await expect(last).toBeInViewport({ ratio: 1 })
  await last.press('Enter')
  await expect(last).toHaveAttribute('aria-pressed', 'true')
})
