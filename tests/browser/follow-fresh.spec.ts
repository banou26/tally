import { expect, test, type Page } from '@playwright/test'
import { button, open } from './chat-fixture'
import { serve } from './fixture'
import { live, pages, side } from '../fixtures/following'

/** Followed channels with their viewers, 0 for one that is offline. */
type Followed = Record<string, number>
const rail = (rows: Followed) => Object.entries(rows).map(([login, viewers]) =>
  side.replaceAll('studio', login).replace('Studio', login).replace('1.8K', viewers ? String(viewers) : 'Offline')).join('')
/** What Twitch's pages and its answers say from now on. */
const twitch = (rows: Followed) => {
  const on = Object.entries(rows).filter(([, viewers]) => viewers)
  return {
    fixtureRail: rail(rows), accountRail: rail(rows), fixtureLive: Object.fromEntries(on),
    fixturePages: { ...pages, '/directory/following/live': on.map(([login, viewers]) =>
      live(login, login + ' paints', login).replace('1.8K', String(viewers))).join('') || '<p data-test-selector="no-results">Nobody</p>' },
  }
}
const later = (page: Page, rows: Followed) => page.evaluate(state => { Object.assign(window, state) }, twitch(rows))
const home = async (page: Page, rows: Followed, options = {}) => {
  await page.clock.install()
  await serve(page, 'dist')
  await page.addInitScript(state => {
    Object.assign(window, { fixtureReturning: true, channelPage: true }, state)
    if (window === top) sessionStorage.setItem('tally.reconnect', '1')
  }, { ...twitch(rows), ...options })
  await page.goto('/')
}
const row = (page: Page, login: string) => page.locator('.rail-row[href="#/live/' + login + '"]')
const bell = (page: Page) => button(page, 'My notifications')
/** Twitch pages that Tally has opened so far. */
const opened = (page: Page): Promise<string[]> => page.evaluate(() => Reflect.get(window, 'framePaths') ?? [])
const leave = (page: Page, back = true) => page.evaluate(back => {
  for (const hidden of back ? [true, false] : [true]) {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  }
}, back)

test('while a stream plays the sidebar and the bell keep up, in the Twitch page that chat has open', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(state => { Object.assign(window, state) }, twitch({ studio: 1800, pond: 0 }))
  await open(page)
  await expect(row(page, 'studio')).toHaveAttribute('data-live')
  await expect(row(page, 'pond')).not.toHaveAttribute('data-live')
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  const before = await opened(page)
  const asked = (operation: string) => page.evaluate(operation => Reflect.get(window, 'chatOperations')
    .filter(({ name }: { name: string }) => name === operation).length, operation)
  await later(page, { pond: 950, reed: 12 })
  await page.clock.fastForward(31_000)
  await expect(row(page, 'pond')).toHaveAccessibleName(/950/)
  await expect(row(page, 'reed')).toHaveAccessibleName(/12/)
  await expect(row(page, 'studio')).not.toHaveAttribute('data-live')
  await expect(bell(page)).toHaveAttribute('data-unread', 'true')
  await bell(page).click()
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toContainText('Reed')
  await page.keyboard.press('Escape')
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  await later(page, { pond: 700 })
  for (const checks of [2, 3, 4, 5]) {
    await page.clock.fastForward(31_000)
    await expect.poll(() => asked('TallyBonus')).toBe(checks)
  }
  expect(await asked('TallyFollowedLive')).toBe(1)
  await page.clock.fastForward(31_000)
  await expect(row(page, 'pond')).toHaveAccessibleName(/700/)
  await expect(row(page, 'reed')).not.toHaveAttribute('data-live')
  // Somebody who stops is no news.
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  // Chat's own page, for the bonus.
  expect(await opened(page)).toEqual([...before, '/directory/following/channels'])
})

test('coming back to the tab and opening the bell look who is live, and time alone never opens a page of Twitch', async ({ page }) => {
  await home(page, { studio: 1800, pond: 0 })
  await expect(row(page, 'studio')).toHaveAttribute('data-live')
  const before = await opened(page)
  await later(page, { studio: 0, pond: 950 })
  await page.clock.runFor(600_000)
  await leave(page, false)
  await page.clock.runFor(600_000)
  expect(await opened(page)).toEqual(before)
  await leave(page)
  await page.clock.runFor(1000)
  await expect(row(page, 'pond')).toHaveAttribute('data-live')
  await expect(row(page, 'studio')).not.toHaveAttribute('data-live')
  await expect(bell(page)).toHaveAttribute('data-unread', 'true')
  await leave(page)
  await page.clock.runFor(1000)
  expect(await opened(page)).toEqual([...before, '/directory/following/live'])
  await later(page, { studio: 0, pond: 0 })
  await page.clock.runFor(151_000)
  await bell(page).click()
  await page.clock.runFor(1000)
  await expect(row(page, 'pond')).not.toHaveAttribute('data-live')
  expect(await opened(page)).toEqual([...before, '/directory/following/live', '/directory/following/live'])
})

test('with twelve live channels in Twitch’s sidebar the others are looked up on its Live page', async ({ page }) => {
  const names = Array.from({ length: 14 }, (_, i) => ['lake' + i, 100 - i] as const)
  await home(page, Object.fromEntries(names), { fixtureRail: rail(Object.fromEntries(names.slice(0, 12))) })
  const followed = page.getByRole('region', { name: 'Followed Channels' })
  await expect(followed.locator('.rail-row')).toHaveCount(12)
  await page.clock.runFor(1000)
  await followed.getByRole('button', { name: 'Show More' }).click()
  await expect(followed.locator('.rail-row[data-live]')).toHaveCount(14)
  await expect(bell(page)).not.toHaveAttribute('data-unread')
  expect((await opened(page)).filter(path => path === '/directory/following/live')).toHaveLength(1)
})

test('after a no to Twitch’s lists coming back to the tab does not ask again', async ({ page }) => {
  await home(page, { studio: 1800 }, { denyDirectory: true })
  const asks = () => page.evaluate(() => Reflect.get(window, 'directoryAsks'))
  await expect.poll(asks).toBe(1)
  await page.clock.runFor(600_000)
  await leave(page)
  await bell(page).click()
  await page.clock.runFor(1000)
  expect(await asks()).toBe(1)
})
