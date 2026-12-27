import { expect, test, type Page } from '@playwright/test'
import { choose, serve } from './fixture'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const option = (page: Page) => page.getByRole('switch', { name: 'Twitch watch time' })
const frame = (page: Page) => page.locator('iframe[title="Twitch live channel"]')
const visits = (page: Page) => page.evaluate(() => Reflect.get(window, 'livePages') ?? [])
const open = async (page: Page, { cloud = false, guest = false, path = '/#/live/lake' } = {}) => {
  await serve(page, cloud ? 'dist' : 'build')
  await page.addInitScript(({ guest, cloud }) => {
    if (window !== top) return
    Object.assign(window, { channelPage: true, mediaPage: true, extensionMissing: cloud, fixtureReturning: !guest })
    if (!guest) sessionStorage.setItem('tally.reconnect', cloud ? 'cloud' : '1')
  }, { guest, cloud })
  await page.goto(path)
  if (!guest) await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
}
const enable = async (page: Page) => {
  await button(page, 'Settings').click()
  await expect(option(page)).toHaveAttribute('aria-checked', 'false')
  await option(page).click()
  await expect(option(page)).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
}
const visible = async (page: Page, login: string) => {
  await expect(frame(page)).toBeInViewport({ ratio: 0.95 })
  await expect(frame(page).contentFrame().locator('body')).toHaveText('Twitch live /' + login)
  await expect(page.locator('.main-video, .break-preview, aside.chat, .watch.mini')).toHaveCount(0)
}

for (const cloud of [false, true]) test('live viewing uses only the selected Twitch page on ' + (cloud ? 'cloud' : 'native'), async ({ page }) => {
  await open(page, { cloud })
  const video = page.locator('.main-video')
  await expect(video).toHaveJSProperty('paused', false)
  const original = (await video.elementHandle())!
  expect(await visits(page)).toEqual([])
  await enable(page)
  await visible(page, 'lake')
  expect(await original.evaluate(node => node.isConnected)).toBe(false)
  const first = (await frame(page).elementHandle())!
  await page.evaluate(() => { location.hash = '#/live/studio' })
  await visible(page, 'studio')
  expect(await first.evaluate(node => node.isConnected)).toBe(false)
  await page.evaluate(() => { location.hash = '#/video/401' })
  await expect(video).toHaveCount(1)
  await expect(frame(page)).toHaveCount(0)
  await page.evaluate(() => { location.hash = '#/live/lake' })
  await visible(page, 'lake')
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  await expect(frame(page)).toHaveCount(0)
  await expect(page.locator('.watch.mini')).toHaveCount(0)
  expect(await visits(page)).toEqual(['/lake', '/studio', '/lake'].map(pathname => ({ pathname, cookies: cloud ? 'persistent' : 'native' })))
  await page.reload()
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  await button(page, 'Settings').click()
  await expect(option(page)).toBeEnabled()
  await expect(option(page)).toHaveAttribute('aria-checked', 'false')
})

test('guests never open an account channel', async ({ page }) => {
  await open(page, { guest: true })
  await button(page, 'Settings').click()
  await expect(option(page)).toBeDisabled()
  expect(await visits(page)).toEqual([])
})

test('anonymous chat keeps Twitch watch time off for a signed-in viewer', async ({ page }) => {
  await choose(page, { chat: { anonymous: true } })
  await open(page)
  await button(page, 'Settings').click()
  await expect(option(page)).toBeDisabled()
  await expect(option(page)).toContainText('Turn off Anonymous chat first.')
  expect(await visits(page)).toEqual([])
})

test('blocked tab coordination disables only the switch', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { get() { throw new DOMException('Storage unavailable', 'SecurityError') } })
  })
  await open(page)
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await button(page, 'Settings').click()
  await expect(option(page)).toBeDisabled()
  expect(await visits(page)).toEqual([])
})

test('a hidden tab does not load the channel even when the preference is on', async ({ page }) => {
  await open(page, { path: '/#/following/timeline' })
  await enable(page)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    location.hash = '#/live/studio'
  })
  await expect(button(page, 'Resume watching')).toBeVisible()
  await expect(frame(page)).toHaveCount(0)
  expect(await visits(page)).toEqual([])
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await button(page, 'Resume watching').click()
  await visible(page, 'studio')
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await expect(frame(page)).toHaveCount(0)
})

test('unavailable Twitch playback waits for a press and never opens a second player', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'denyLivePage', true))
  await open(page)
  await enable(page)
  await expect(page.getByText('Couldn’t open Twitch.')).toBeVisible()
  await expect(frame(page)).toHaveCount(0)
  await expect(page.locator('.main-video')).toHaveCount(0)
  expect(await visits(page)).toHaveLength(1)
  await page.evaluate(() => Reflect.set(window, 'denyLivePage', false))
  await button(page, 'Retry').click()
  await visible(page, 'lake')
  expect(await visits(page)).toHaveLength(2)
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await expect(button(page, 'Sign in')).toBeVisible()
  await expect(frame(page)).toHaveCount(0)
  await button(page, 'Settings').click()
  await expect(option(page)).toHaveAttribute('aria-checked', 'false')
  await expect(option(page)).toBeDisabled()
})

test('leaving during a slow attachment prevents late Twitch navigation', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'delayLivePage', true))
  await open(page)
  await enable(page)
  await expect.poll(() => page.evaluate(() => typeof Reflect.get(window, 'finishLivePage'))).toBe('function')
  await button(page, 'Use Tally player').click()
  await expect(frame(page)).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'finishLivePage')())
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  expect(await visits(page)).toEqual([])
  await expect.poll(() => page.evaluate(async () =>
    (await navigator.locks.query()).held?.filter(lock => lock.name === 'tally.twitch-watch').length)).toBe(0)
})

test('a failed sign-out does not restart a paused Twitch page', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'failLogout', true))
  await open(page)
  await enable(page)
  await visible(page, 'lake')
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await expect(frame(page)).toHaveCount(0)
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await expect(page.getByRole('alert')).toContainText('Couldn’t log out of Twitch.')
  await expect(button(page, 'Resume watching')).toBeVisible()
  expect(await visits(page)).toHaveLength(1)
  await expect(frame(page)).toHaveCount(0)
})

for (const cloud of [false, true]) test('reselecting the same live channel restores its original page on ' + (cloud ? 'cloud' : 'native'), async ({ page }) => {
  await open(page, { cloud })
  await enable(page)
  await visible(page, 'lake')
  await frame(page).contentFrame().locator('body').evaluate(body => { body.textContent = 'Different channel' })
  await page.locator('a.rail-row[aria-current="page"]').click()
  await visible(page, 'lake')
  expect(await visits(page)).toHaveLength(2)
})

test('only one tab can use Twitch for live viewing, and hiding it releases the channel', async ({ page, context }) => {
  await open(page)
  await enable(page)
  await visible(page, 'lake')
  const second = await context.newPage()
  try {
    await open(second)
    await enable(second)
    await expect(second.getByText('Watching in another tab.')).toBeVisible()
    await expect(second.locator('.main-video, iframe[title="Twitch live channel"]')).toHaveCount(0)
    expect(await visits(second)).toEqual([])
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(frame(page)).toHaveCount(0)
    await button(second, 'Retry').click()
    await visible(second, 'lake')
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(button(page, 'Resume watching')).toBeVisible()
    expect(await visits(page)).toHaveLength(1)
    await button(second, 'Settings').click()
    await option(second).click()
    await expect(frame(second)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await button(page, 'Resume watching').click()
    await visible(page, 'lake')
    expect(await visits(page)).toHaveLength(2)
  } finally { await second.close() }
})
