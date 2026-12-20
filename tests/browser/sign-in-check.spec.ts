import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const open = async (page: Page, dir = 'dist') => {
  await serve(page, dir)
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/twitchdev')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await button(page, 'Sign in').click()
  await expect(page.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue')).toBeVisible()
  return button(page, 'Check sign-in')
}

test('a fresh account check completes sign-in even if the original form stays on screen', async ({ page }) => {
  const check = await open(page)
  const player = await page.locator('.main-video').elementHandle()
  const document = await page.getByTitle('Twitch sign-in', { exact: true }).elementHandle()
  await check.click({ timeout: 1700 })
  await expect(page.getByRole('status').filter({ hasText: 'still signed out' })).toBeVisible()
  const retry = page.getByRole('link', { name: 'Log in on Twitch' })
  await expect(retry).toHaveAttribute('href', 'https://www.twitch.tv/login')
  await expect(retry).toHaveAttribute('target', '_blank')
  await expect(retry).toHaveAttribute('rel', 'noopener noreferrer')
  expect(await document?.evaluate(el => el.isConnected)).toBe(true)
  await page.evaluate(() => Reflect.set(window, 'fixtureReturning', true))
  await check.click()
  await expect(button(page, 'Check sign-in')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  await expect(page.getByTitle('Check Twitch session')).toHaveCount(0)
  expect(await player?.evaluate(el => el.isConnected && !(el as HTMLVideoElement).paused)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits').map(([url]: string[]) => new URL(url!).pathname)))
    .toEqual(['/directory', '/login', '/directory', '/directory'])
  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({ 'tally.reconnect': '1' })
})

test('cancelling a pending sign-in recheck discards it and leaves the current player alone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 660 })
  const check = await open(page, 'build')
  await expect(check).toBeInViewport({ ratio: 1, timeout: 1300 })
  await page.evaluate(() => Reflect.set(window, 'fixtureReturning', true))
  await check.click()
  await expect(page.getByTitle('Check Twitch session')).toHaveCount(1)
  await expect(check).toBeDisabled()
  await button(page, 'Close sign-in').click()
  await expect(page.getByTitle('Check Twitch session')).toHaveCount(0)
  await expect(button(page, 'Sign in')).toBeVisible()
  await expect(page.locator('.topbar .following-link')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Tally', exact: true }).getByText('Following')).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.length + localStorage.length)).toBe(0)
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
})

test('declining the recheck leaves the existing login page usable and never signs in a guest', async ({ page }) => {
  const check = await open(page)
  await page.evaluate(() => Reflect.set(window, 'fixtureDenied', true))
  await check.click({ timeout: 1700 })
  await expect(page.getByText('Couldn’t check sign-in.')).toBeVisible()
  await expect(page.getByTitle('Twitch sign-in', { exact: true })).toBeVisible()
  await expect(check).toBeEnabled()
  await expect(page.getByTitle('Check Twitch session')).toHaveCount(0)
  await button(page, 'Close sign-in').click()
  expect(await page.evaluate(() => sessionStorage.length + localStorage.length)).toBe(0)
})

const checks = (page: Page) => page.evaluate(() =>
  (Reflect.get(window, 'twitchVisits') as string[][]).filter(([url]) => new URL(url!).pathname === '/directory').length)

for (const [event, dir] of [['focus', 'build'], ['visibilitychange', 'dist']] as const) {
  test('a stale form completes automatically on ' + event + ' after sign-in in another tab', async ({ page }) => {
    await open(page, dir)
    const player = await page.locator('.main-video').elementHandle()
    await page.evaluate(name => {
      Reflect.set(window, 'fixtureReturning', true)
      const source = name === 'focus' ? window : document
      for (let i = 0; i < 4; i++) source.dispatchEvent(new Event(name))
    }, event)
    await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible({ timeout: 3000 })
    await expect(page.getByTitle('Twitch sign-in', { exact: true })).toHaveCount(0)
    await expect(page.getByTitle('Check Twitch session')).toHaveCount(0)
    expect(await checks(page)).toBe(2)
    expect(await player!.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
    expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({ 'tally.reconnect': '1' })
    await button(page, 'User menu').click()
    await button(page, 'Log Out').click()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(button(page, 'Sign in')).toBeVisible()
    expect(await page.evaluate(() => sessionStorage.length + localStorage.length)).toBe(0)
  })
}

test('a signed-in background tab is detected without a focus event', async ({ page }) => {
  await page.clock.install()
  await open(page)
  await page.evaluate(() => Reflect.set(window, 'fixtureReturning', true))
  await page.clock.fastForward(10_000)
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible({ timeout: 2600 })
  expect(await checks(page)).toBe(2)
  await expect(page.getByTitle('Twitch sign-in', { exact: true })).toHaveCount(0)
})

test('automatic checks leave a guest’s form untouched and never show a manual result', async ({ page }) => {
  const check = await open(page)
  const frame = await page.getByTitle('Twitch sign-in', { exact: true }).elementHandle()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => checks(page), { timeout: 2200 }).toBe(2)
  await expect(page.getByTitle('Check Twitch session')).toHaveCount(0)
  expect(await frame!.evaluate(el => el.isConnected)).toBe(true)
  await expect(page.getByText(/still signed out|Couldn’t check sign-in/)).toHaveCount(0)
  await expect(check).toBeEnabled()
  expect(await page.evaluate(() => sessionStorage.length + localStorage.length)).toBe(0)
})

test('an automatic account check and a manual check share a single request and both stop on close', async ({ page }) => {
  await page.clock.install()
  const check = await open(page)
  await page.evaluate(() => {
    Reflect.set(window, 'holdSessionCheck', true)
    Reflect.set(window, 'fixtureReturning', true)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  await expect(page.getByTitle('Check Twitch session')).toHaveCount(1, { timeout: 1800 })
  await check.click()
  await expect(check).toBeDisabled()
  expect(await checks(page)).toBe(2)
  await button(page, 'Close sign-in').click()
  await page.evaluate(() => {
    Reflect.get(window, 'finishSessionCheck')()
    window.dispatchEvent(new Event('focus'))
  })
  await page.clock.fastForward(65_000)
  await expect(page.getByTitle('Check Twitch session')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toHaveCount(0)
  expect(await checks(page)).toBe(2)
  expect(await page.evaluate(() => sessionStorage.length + localStorage.length)).toBe(0)
})

test('returning during a stale guest check triggers one fresh read after it settles', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    Reflect.set(window, 'holdSessionCheck', true)
    window.dispatchEvent(new Event('focus'))
  })
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishSessionCheck'))).toBe(true)
  await page.evaluate(() => {
    Reflect.set(window, 'fixtureReturning', true)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    Reflect.get(window, 'finishSessionCheck')()
  })
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible({ timeout: 3300 })
  expect(await checks(page)).toBe(3)
  await expect(page.getByTitle('Twitch sign-in', { exact: true })).toHaveCount(0)
  await expect(page.getByTitle('Check Twitch session')).toHaveCount(0)
})

test('no background navigation while hidden, and a refused check needs a deliberate retry', async ({ page }) => {
  await page.clock.install()
  const check = await open(page)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.clock.fastForward(65_000)
  expect(await checks(page)).toBe(1)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    Reflect.set(window, 'fixtureDenied', true)
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.clock.fastForward(1000)
  await expect(page.getByTitle('Check Twitch session')).toHaveCount(0)
  await page.evaluate(() => {
    Reflect.set(window, 'fixtureDenied', false)
    Reflect.set(window, 'fixtureReturning', true)
    window.dispatchEvent(new Event('focus'))
  })
  await page.clock.fastForward(65_000)
  expect(await checks(page)).toBe(1)
  await expect(check).toBeEnabled()
  await check.click()
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  expect(await checks(page)).toBe(2)
})
