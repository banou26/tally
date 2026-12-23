import { expect, test, type Page } from '@playwright/test'
import { coBroadcast } from '../fixtures/co-stream'
import { serve } from './fixture'

const channel = (login: string) => '#/live/' + login

const watch = async (page: Page) => {
  await serve(page, 'dist')
  const reads: string[] = []
  const source = { active: true, available: true }
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'channelPage', true)
  })
  await page.route('https://static-cdn.jtvnw.net/**', r => r.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"></svg>',
  }))
  await page.route('https://gql.twitch.tv/gql', r => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const request = r.request()
    if (request.method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    expect(request.headers().cookie).toBeUndefined()
    expect(request.headers().authorization).toBeUndefined()
    const { query, variables } = request.postDataJSON()
    // The independent About marker is visible in tall windows. It never supplies audience data.
    if (query.includes('query TallyAbout')) {
      expect(query).not.toContain('costreamDetails')
      return r.fulfill({ json: { data: { user: null } }, headers })
    }
    reads.push(query)
    if (!source.available) return r.fulfill({ headers, status: 503 })
    const user = coBroadcast(variables.login)
    if (!source.active || !query.includes('costreamDetails')) Reflect.deleteProperty(user.stream, 'costreamDetails')
    return r.fulfill({ json: { data: { user } }, headers })
  })
  await page.goto(new URL(channel('studio'), 'https://tally.test/').href, { waitUntil: 'domcontentloaded' })
  const button = page.getByRole('button', { name: /co-stream/i })
  const panel = page.getByRole('group', { name: 'Co-stream details' })
  return { button, panel, reads, source }
}

test('one channel read supplies the unique audience and an internal co-stream roster on either channel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { button, panel, reads, source } = await watch(page)
  await expect(button).toHaveText('8,051')
  expect(reads).toHaveLength(1)
  expect(reads[0]).toContain('query TallyChannel')
  expect(reads[0]).toContain('topCostreamers')
  await button.click()
  await expect(panel).toBeInViewport({ ratio: 1 })
  await expect(panel).toContainText('Art')
  await expect(panel).toContainText('Live sketch finals')
  await expect(panel.getByRole('heading', { name: 'Main stream' })).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Co-streamers' })).toBeVisible()
  await expect(panel.getByRole('link')).toHaveCount(6)
  await expect(panel.locator('[aria-current=page]')).toContainText('Studio')
  await expect(panel.locator('.live-dot')).toHaveText(['7K', '413', '334', '260', '62', '22'])
  await expect(panel).toContainText('+ 6 co-streamers')
  await expect(panel.locator('a[target],a[href^="http"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(button).toBeFocused()
  await expect(panel).toHaveCount(0)
  await button.click()
  await panel.getByRole('link', { name: /Painter0/ }).click()
  await expect(page).toHaveURL(new URL(channel('painter0'), 'https://tally.test/').href)
  await expect(button).toHaveText('8,051')
  await button.click()
  await expect(panel.locator('[aria-current=page]')).toContainText('Painter0')
  await expect(panel.getByRole('link', { name: /Studio/ })).toHaveAttribute('href', channel('studio'))
  await expect(panel.getByRole('link', { name: /Studio/ })).toHaveAttribute('data-channel', 'studio')
  source.active = false
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.locator('.host-line [title="Viewers"]')).toHaveText('413')
  await expect(panel).toHaveCount(0)
  expect(page.context().pages()).toHaveLength(1)
})

test('the co-stream list fits a phone and expires after missed refreshes', async ({ page }) => {
  await page.clock.install()
  await page.setViewportSize({ width: 320, height: 720 })
  const { button, panel, source } = await watch(page)
  await button.click()
  await expect(panel).toBeInViewport({ ratio: 1 })
  const player = (await page.locator('.player').boundingBox())!
  expect((await panel.boundingBox())!.y).toBeGreaterThanOrEqual(player.y + player.height)
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  const last = panel.getByRole('link', { name: /Painter4/ })
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport({ ratio: 1 })
  source.available = false
  await page.clock.fastForward(125_000)
  await expect(page.locator('.host-line [title="Viewers"]')).toHaveText('7K')
  await expect(panel).toHaveCount(0)
})
