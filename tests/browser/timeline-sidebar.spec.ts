import { expect, test, type Page } from '@playwright/test'
import { serveChannels } from './fixture'
import { pages, side } from '../fixtures/following'

const rail = (page: Page) => page.getByRole('navigation', { name: 'Channels', exact: true })
const followed = (page: Page) => rail(page).getByRole('region', { name: 'Followed Channels' })
const other = (page: Page) => rail(page).getByRole('region', { name: 'Live Channels' })
const paths = (page: Page) => page.evaluate(() => Reflect.get(window, 'framePaths') ?? [])
const earlier = async (page: Page) => {
  const calendar = page.getByRole('region', { name: 'Recording calendar' })
  await calendar.getByRole('button', { pressed: false, disabled: false }).click()
  await expect(page.getByText('Sunrise study', { exact: true })).toBeVisible()
  await expect(page.locator('main .expand-row')).toHaveCount(0)
}

// Twitch has already shown the avatar and answered the account query, while the sidebar is still empty.
// The same viewer sees a populated sidebar in the slower document on Home.
const open = async (page: Page, { dir = 'build', start = '/#/following/timeline', wait, live = { studio: 356, bobross: 824 } }: {
  dir?: string, start?: string, wait?: Promise<void>, live?: Record<string, number> | null,
} = {}) => {
  await page.setViewportSize({ width: 1600, height: 980 })
  await serveChannels(page, dir)
  if (wait) await page.route('https://gql.twitch.tv/gql', async route => {
    if (route.request().method() === 'POST') await wait
    return route.fallback()
  })
  await page.addInitScript(({ pages, side, dir, live }) => {
    if (window !== top) return
    localStorage.setItem('tally.reconnect', dir === 'build' ? '1' : 'cloud')
    Object.assign(window, { fixtureReturning: true, extensionMissing: dir === 'dist', fixturePages: pages, fixtureRail: side,
      fixtureLive: live, accountRail: '' })
  }, { pages, side, dir, live })
  await page.goto(start)
}

test('opening Timeline directly gets both lists before visiting Home', async ({ page }) => {
  await open(page)
  await expect(page.getByText('Sunset study', { exact: true })).toBeVisible()
  await expect(rail(page).getByText('Open stories')).toBeVisible()
  await expect(rail(page).locator('.rail-row').first()).toBeVisible()
  await expect(followed(page).locator('.rail-row')).toHaveCount(2)
  await expect(followed(page).locator('a[href="/studio"]')).toHaveAccessibleName(/356/)
  await expect(followed(page).locator('a[href="/bobross"]')).toHaveAttribute('data-live')
  await expect(other(page).locator('a[href="/twitchdev"]')).toBeVisible()
  await expect(rail(page).locator('a[href="/bobross"]')).toHaveCount(1)
  await earlier(page)
  await expect(followed(page).locator('.rail-row')).toHaveCount(2)
  await expect(other(page).locator('.rail-row')).toHaveCount(2)
  expect(await paths(page)).toEqual(['/directory', '/directory/following/channels'])
})

test('opening Timeline from Home keeps the existing live selection', async ({ page }) => {
  await open(page, { start: '/' })
  await expect(followed(page).locator('a[href="/studio"]')).toBeVisible()
  await expect(other(page).locator('a[href="/openart"]')).toBeVisible()
  await page.evaluate(() => { location.hash = '#/following/timeline' })
  await expect(page.getByText('Sunset study', { exact: true })).toBeVisible()
  await expect(other(page).locator('a[href="/openart"]')).toBeVisible()
})

test('a slow public list never holds up the timeline or drops out while paging', async ({ page }) => {
  const wait = Promise.withResolvers<void>()
  await page.addInitScript(() => Reflect.set(window, 'fixturePastMonth', true))
  const calls: unknown[] = []
  page.on('request', request => {
    if (request.url() === 'https://gql.twitch.tv/gql' && request.method() === 'POST') calls.push(request.postDataJSON())
  })
  await open(page, { dir: 'dist', wait: wait.promise })
  try {
    await expect(followed(page).locator('.rail-row')).toHaveCount(2)
    await page.locator('main').getByRole('button', { name: 'Show more', exact: true }).click()
    await earlier(page)
    await expect(other(page)).toHaveCount(0)
  } finally { wait.resolve() }
  await expect(other(page).locator('.rail-row')).toHaveCount(2)
  expect(calls).toEqual([{ query: expect.stringContaining('query TallyHome'), variables: {} }])
  await page.getByRole('navigation', { name: 'Following views' }).getByRole('link', { name: 'Videos' }).click()
  await expect(page.getByRole('heading', { name: 'Latest videos' })).toBeVisible()
  await expect(other(page).locator('.rail-row')).toHaveCount(2)
})

test('the Live tab supplies followed channels if both the sidebar and the account field are missing', async ({ page }) => {
  await open(page, { live: null })
  await expect(page.getByText('Sunset study', { exact: true })).toBeVisible()
  await expect(followed(page).locator('a[href="/studio"]')).toBeVisible()
  expect(await paths(page)).toContain('/directory/following/live')
})

test('when nobody followed is live the public list stays separate and no second Twitch page opens', async ({ page }) => {
  await open(page, { live: {} })
  await expect(page.getByText('Sunset study', { exact: true })).toBeVisible()
  await expect(other(page).locator('.rail-row')).toHaveCount(3)
  await expect(followed(page).locator('.rail-row')).toHaveCount(0)
  expect(await paths(page)).toEqual(['/directory', '/directory/following/channels'])
})
