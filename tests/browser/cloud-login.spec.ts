import { expect, test } from '@playwright/test'
import { serve } from './fixture'

test('an older Desktop keeps sign-in and Following in one persistent session, since its own frames cannot read Twitch', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Object.assign(window, {
    desktopBridge: 'older', fixtureReturning: localStorage.getItem('tally.reconnect') === 'cloud',
  }))
  await page.goto('/#/privacy')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Sign in').click()
  const form = page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue')
  await expect(form).toBeVisible()
  await page.evaluate(() => Reflect.get(window, 'extensionEvents').dispatchEvent(new Event('statuschange')))
  await form.click()
  const following = page.getByRole('link', { name: 'Following', exact: true })
  await following.click()
  const live = page.locator('main .tile[href="#/live/studio"]')
  await expect(live).toBeVisible()
  await expect(page.getByText('Twitch access declined.')).toHaveCount(0)
  // What an extension announces does not start the sign-in over.
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits').filter(([url]: string[]) => url!.endsWith('/login')))).toHaveLength(1)
  await page.reload()
  await expect(live).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('tally.reconnect'))).toBe('cloud')
  expect(await page.evaluate(() => [...new Set(Reflect.get(window, 'twitchVisits').map(([, jar]: string[]) => jar))])).toEqual(['persistent'])
  await button('User menu').click()
  await button('Log Out').click()
  await expect(button('Sign in')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'cookieClears'))).toBe(1)
})

test('an older Desktop waits for a new login instead of opening a different account on native restore', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => {
    localStorage.setItem('tally.reconnect', '1')
    Object.assign(window, { desktopBridge: 'older', fixtureReturning: true })
  })
  await page.goto('/#/privacy')
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.has(window, 'twitchVisits'))).toBe(false)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue')).toBeVisible()
  await expect(page.locator('.twitch-auth')).not.toContainText('allow it on all sites')
})

test('a refusal in the cloud session of an older Desktop never tries the native account or reads Following', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => {
    localStorage.setItem('tally.reconnect', 'cloud')
    Object.assign(window, { desktopBridge: 'older', fixtureReturning: true, denyDirectory: true })
  })
  await page.goto('/#/following')
  await expect(page.getByText('Twitch access declined.', { exact: false })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits'))).toEqual([
    ['https://www.twitch.tv/directory?no-mobile-redirect=true', 'persistent'],
  ])
})

test('without an extension, cloud sign-in uses a single backend for login, Following and restore', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => {
    Reflect.set(window, 'extensionMissing', true)
    if (localStorage.getItem('tally.reconnect') === 'cloud') {
      Object.assign(window, { fixtureReturning: true, extensionMissing: false })
    }
  })
  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const following = page.getByRole('link', { name: 'Following', exact: true })
  await button('Sign in').click()
  await page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue').click({ timeout: 5200 })
  await expect(following).toBeVisible()
  // Twitch's new cookies are committed to FKN's jar while the sign-in frame is still in the page.
  const flushes = () => page.evaluate(() => [Reflect.get(window, 'cookieFlushes'), Reflect.get(window, 'strayFlushes')])
  expect(await flushes()).toEqual([1, undefined])
  await following.click()
  await expect.poll(() => page.evaluate(() => (Reflect.get(window, 'twitchVisits') as string[][])
    .some(([url]) => url?.includes('/directory/following')))).toBe(true)
  const verify = async () => {
    expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({ 'tally.reconnect': 'cloud' })
    expect(await page.evaluate(() => [...new Set((Reflect.get(window, 'twitchVisits') as string[][])
      .map(([, cookies]) => cookies))])).toEqual(['persistent'])
  }
  await verify()
  await page.reload()
  await expect(following).toBeVisible()
  await verify()
  // A restore signs nobody in, so it has nothing to commit.
  expect(await flushes()).toEqual([undefined, undefined])
  await button('User menu').click()
  await button('Log Out').click()
  await expect(button('Sign in')).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('tally.reconnect'))).toBeNull()
  // FKN's jar is cleared without loading Twitch again, so the next sign-in starts at the form.
  expect(await page.evaluate(() => [Reflect.get(window, 'cookieClears'), Reflect.get(window, 'twitchLogouts')])).toEqual([1, undefined])
  // The reload above made the extension available. Without it again, the next sign-in is a cloud one.
  const pages = await page.evaluate(() => {
    Reflect.set(window, 'extensionMissing', true)
    return (Reflect.get(window, 'twitchVisits') as string[][]).length
  })
  await button('Sign in').click()
  await expect(page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue')).toBeVisible({ timeout: 5200 })
  expect(await page.evaluate(() => (Reflect.get(window, 'twitchVisits') as string[][]).slice(-1)))
    .toEqual([['https://www.twitch.tv/login', 'persistent']])
  expect(await page.evaluate(() => (Reflect.get(window, 'twitchVisits') as string[][]).length)).toBe(pages + 1)
})

test('a cloud jar that refuses the removal keeps the viewer connected until they choose', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Object.assign(window, { extensionMissing: true, failLogout: true }))
  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Sign in').click()
  await page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue').click({ timeout: 5200 })
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  await button('User menu').click()
  await button('Log Out').click()
  await expect(page.getByRole('alert')).toContainText('Couldn’t log out of Twitch.')
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('tally.reconnect'))).toBe('cloud')
  await page.getByRole('alert').getByRole('button', { name: 'Disconnect' }).click()
  await expect(button('Sign in')).toBeVisible()
  expect(await page.evaluate(() => [localStorage.length, Reflect.get(window, 'cookieClears')])).toEqual([0, undefined])
})

test('a missing extension does not switch an existing native connection to the cloud jar', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => {
    localStorage.setItem('tally.reconnect', '1')
    Object.assign(window, { extensionMissing: true, fixtureReturning: true })
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.has(window, 'twitchVisits'))).toBe(false)
})

test('the cloud form opens without a directory preload or periodic copies of Twitch', async ({ page }) => {
  await serve(page)
  await page.clock.install()
  await page.addInitScript(() => Reflect.set(window, 'extensionMissing', true))
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const form = page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue')
  await expect(form).toBeVisible({ timeout: 5200 })
  const visits = () => page.evaluate(() => Reflect.get(window, 'twitchVisits'))
  const first = [['https://www.twitch.tv/login', 'persistent']]
  expect(await visits()).toEqual(first)
  await page.clock.fastForward(10_000)
  await expect(form).toBeVisible()
  expect(await visits()).toEqual(first)
  await page.getByRole('button', { name: 'Check sign-in' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'still signed out' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Log in on Twitch' })).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window, 'fixtureReturning', true))
  await page.getByRole('button', { name: 'Check sign-in' }).click()
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  // The connected Home view can already be reading /directory/all.
  const checks = (await visits() as string[][]).filter(([url]) => url === 'https://www.twitch.tv/directory?no-mobile-redirect=true')
  expect(checks).toEqual(Array(2).fill(['https://www.twitch.tv/directory?no-mobile-redirect=true', 'persistent']))
})

test('a fresh page waits for the extension first, and a page open for two seconds opens the cloud form at once', async ({ page }) => {
  await serve(page)
  await page.clock.install()
  await page.addInitScript(() => Reflect.set(window, 'extensionMissing', true))
  await page.goto('/')
  const start = page.getByRole('button', { name: 'Sign in', exact: true })
  const form = page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue')
  // With the page clock stopped, only a wait that needs no timer can complete.
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 100)
  await start.click()
  await page.waitForTimeout(700)
  expect(await page.evaluate(() => Reflect.has(window, 'twitchVisits'))).toBe(false)
  await page.clock.runFor(2000)
  await expect(form).toBeVisible()
  await page.getByRole('button', { name: 'Close sign-in', exact: true }).click()
  await expect(start).toBeVisible()
  await start.click()
  await expect(form).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits'))).toEqual(
    Array(2).fill(['https://www.twitch.tv/login', 'persistent']))
})

test('exposing the FKN extension during cloud sign-in promotes straight to the native session', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'extensionMissing', true))
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Sign in to Twitch' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.auth-mode')).toContainText('allow it on all sites')
  await expect(page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue')).toBeVisible({ timeout: 5200 })

  await page.evaluate(() => {
    Reflect.set(window, 'extensionMissing', false)
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.get(window, 'extensionEvents').dispatchEvent(new CustomEvent('statuschange', { detail: { enabled: true } }))
  })

  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('tally.reconnect'))).toBe('1')
})
