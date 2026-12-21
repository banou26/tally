import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const following = (page: Page) => page.getByRole('link', { name: 'Following', exact: true })
const form = (page: Page) => page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue')
const state = (page: Page) => page.evaluate(() => ({
  logouts: Reflect.get(window, 'twitchLogouts'), flag: localStorage.getItem('tally.reconnect'),
}))

// The browser already holds a Twitch session, so Log In connects without showing a form.
const connected = async (page: Page, flags: Record<string, boolean> = {}) => {
  await serve(page)
  await page.addInitScript(extra => Object.assign(window, { channelPage: true, fixtureReturning: true, ...extra }), flags)
  await page.goto('/#/live/lake')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await button(page, 'Sign in').click()
  await expect(following(page)).toBeVisible()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
}

const logOut = async (page: Page) => {
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
}

test('Log Out ends the Twitch session, so the next sign-in shows Twitch’s form and keeps the player', async ({ page }) => {
  await connected(page)
  const player = await page.locator('.main-video').elementHandle()
  await logOut(page)
  await expect(button(page, 'Sign in')).toBeVisible()
  expect(await state(page)).toEqual({ logouts: 1, flag: null })
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
  await button(page, 'Sign in').click()
  await expect(form(page)).toBeVisible()
  await expect(following(page)).toHaveCount(0)
  expect(await player!.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
})

test('Log Out empties History, and closing the player afterwards keeps it empty', async ({ page }) => {
  await connected(page)
  await page.evaluate(() => { location.hash = '#/library/history' })
  await expect(page.locator('main .media-card .tile')).toHaveAttribute('href', '/lake')
  await logOut(page)
  await expect(button(page, 'Sign in')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'No recent plays' })).toBeVisible()
  await button(page, 'Close mini player').click()
  await expect(page.locator('.player video')).toHaveCount(0)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  await expect(page.locator('main .media-card')).toHaveCount(0)
})

test('declining the permission presses nothing and keeps the viewer connected', async ({ page }) => {
  await connected(page, { denyLogout: true })
  await logOut(page)
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'logoutConsent'))).toBe(false)
  await expect(page.getByTitle('Twitch sign-out')).toHaveCount(0)
  await expect(following(page)).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await state(page)).toEqual({ logouts: undefined, flag: '1' })
  // The control is available again after the refusal.
  await page.evaluate(() => Reflect.set(window, 'denyLogout', false))
  await logOut(page)
  await expect(button(page, 'Sign in')).toBeVisible()
  expect(await state(page)).toEqual({ logouts: 1, flag: null })
})

test('a log out that fails keeps the viewer connected, and another try completes it', async ({ page }) => {
  await connected(page, { failLogout: true })
  await logOut(page)
  const notice = page.getByRole('alert')
  await expect(notice).toContainText('Couldn’t log out of Twitch.')
  await expect(following(page)).toBeVisible()
  await expect(page.getByTitle('Twitch sign-out')).toHaveCount(0)
  expect(await state(page)).toEqual({ logouts: undefined, flag: '1' })
  await page.evaluate(() => Reflect.set(window, 'failLogout', false))
  await notice.getByRole('button', { name: 'Try again' }).click()
  await expect(button(page, 'Sign in')).toBeVisible()
  await expect(notice).toHaveCount(0)
  expect(await state(page)).toEqual({ logouts: 1, flag: null })
})

test('Disconnect on the failure notice clears Tally only, so the next sign-in reconnects', async ({ page }) => {
  await connected(page, { failLogout: true })
  await logOut(page)
  await page.getByRole('alert').getByRole('button', { name: 'Disconnect' }).click()
  await expect(button(page, 'Sign in')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await state(page)).toEqual({ logouts: undefined, flag: null })
  await button(page, 'Sign in').click()
  await expect(following(page)).toBeVisible()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
})

test('a session another tab ends while Twitch logs out leaves no failure notice', async ({ page, context }) => {
  await connected(page)
  await page.evaluate(() => Reflect.set(window, 'holdLogout', true))
  await logOut(page)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'answerLogout'))).toBe(true)
  const other = await context.newPage()
  try {
    await serve(other)
    await other.goto('/')
    await other.evaluate(() => localStorage.clear())
    await expect(button(page, 'Sign in')).toBeVisible()
    await page.evaluate(() => Reflect.get(window, 'answerLogout')())
    await expect(page.getByTitle('Twitch sign-out')).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(await state(page)).toEqual({ logouts: undefined, flag: null })
  } finally { await other.close() }
})

test('the menu shows progress and ignores a second press while Twitch logs out', async ({ page }) => {
  await connected(page)
  await page.evaluate(() => Reflect.set(window, 'denyLogout', true))
  await page.evaluate(() => Reflect.set(window, 'holdLogout', true))
  await logOut(page)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'answerLogout'))).toBe(true)
  await expect(page.locator('.profile-menu .loading-avatar')).toBeVisible()
  await button(page, 'User menu').click()
  await expect(button(page, 'Log Out')).toBeDisabled()
  await expect(page.getByTitle('Twitch sign-out')).toHaveCount(1)
  await page.evaluate(() => Reflect.get(window, 'answerLogout')())
  await expect(page.getByTitle('Twitch sign-out')).toHaveCount(0)
  await expect(button(page, 'Log Out')).toBeEnabled()
})
