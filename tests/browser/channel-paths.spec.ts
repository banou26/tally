import { expect, test, type Page } from '@playwright/test'
import { serveChannels } from './fixture'

const setup = async (page: Page) => {
  await serveChannels(page)
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
}
const lookups = (page: Page) => page.evaluate(() => Reflect.get(window, 'playbackLookups') ?? [])
const field = (page: Page) => page.getByRole('combobox', { name: 'Channel or Twitch link' })

for (const entry of ['/Drunge_/', '/#/live/drunge_', '/drunge_#/live/drunge_', '/drunge_?tracking=example']) {
  test('a direct site visit starts exactly one channel at a clean path from ' + entry, async ({ page }) => {
    await setup(page)
    await page.goto(entry)
    await expect(page).toHaveURL('https://tally.test/drunge_', { timeout: 1000 })
    await expect(page.getByRole('heading', { name: 'drunge_', exact: true })).toBeVisible()
    await expect(page.locator('.player .main-video')).toHaveJSProperty('paused', false)
    expect(await lookups(page)).toEqual(['drunge_'])
    expect(await page.evaluate(() => history.state)).toBeNull()
    await page.reload()
    await expect.poll(() => lookups(page)).toEqual(['drunge_'])
    await expect(page.getByRole('log')).toBeVisible()
    await expect(page).toHaveURL('https://tally.test/drunge_')
  })
}

test('site links, channel search, Browse and history reuse the app and preserve the mini player', async ({ page }) => {
  await setup(page)
  const documents: string[] = []
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url())
  })
  await page.goto('/drunge_')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  const link = page.getByRole('navigation', { name: 'Channels' }).locator('a[href="/bobross"]')
  await link.click()
  await expect(page).toHaveURL('https://tally.test/bobross')
  await expect.poll(() => lookups(page)).toEqual(['drunge_', 'bobross'])
  await page.goBack()
  await expect(page).toHaveURL('https://tally.test/drunge_')
  await expect.poll(() => lookups(page)).toEqual(['drunge_', 'bobross', 'drunge_'])
  await page.goForward()
  await expect(page).toHaveURL('https://tally.test/bobross')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  const video = await page.locator('.main-video').elementHandle()
  await page.getByRole('link', { name: 'Browse', exact: true }).click()
  await expect(page).toHaveURL('https://tally.test/#/directory')
  await page.getByRole('button', { name: 'Return to channel' }).click()
  await expect(page).toHaveURL('https://tally.test/bobross')
  expect(await video?.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  await field(page).fill('https://tally.fkn.app/TwitchDev')
  await field(page).press('Enter')
  await expect(page).toHaveURL('https://tally.test/twitchdev')
  await expect(page.getByRole('heading', { name: 'twitchdev', exact: true })).toBeVisible()
  expect(documents).toHaveLength(1)
})

test('a link shared from a phone opens at its own address, and Back does not lead to the shared one', async ({ page }) => {
  await setup(page)
  await page.goto('/#/directory')
  await expect(page.getByRole('heading', { name: 'Browse' })).toBeVisible()
  await page.goto('/share?url=' + encodeURIComponent('https://www.twitch.tv/Drunge_?sr=a'))
  await expect(page).toHaveURL('https://tally.test/drunge_')
  await expect(page.locator('.player .main-video')).toHaveJSProperty('paused', false)
  expect(await lookups(page)).toEqual(['drunge_'])
  await page.goBack()
  await expect(page).toHaveURL('https://tally.test/#/directory')
  await page.goto('/share?url=&text=' + encodeURIComponent('Look: https://www.twitch.tv/videos/123?t=2m!'))
  await expect(page).toHaveURL('https://tally.test/#/video/123?t=120s')
  // Without a link that Tally can play, the start.
  await page.goto('/share?text=hello')
  await expect(page).toHaveURL('https://tally.test/')
  await expect(page.getByRole('heading', { name: 'Link unavailable' })).toHaveCount(0)
  expect(await lookups(page)).toEqual([])
})

test('invalid paths do not request an unrelated stream or send a private URL', async ({ page }) => {
  await setup(page)
  for (const path of ['/two/parts', '/not%2Fa%2Flogin', '/assets', '/settings', '/bad-name', '/videos']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: 'Link unavailable' })).toBeVisible()
    await expect(page.locator('.main-video')).toHaveCount(0)
    expect(await lookups(page)).toEqual([])
  }
})
