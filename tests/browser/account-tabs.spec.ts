import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const ready = (page: Page) => page.getByRole('link', { name: 'Following', exact: true })
const login = (page: Page) => page.getByRole('button', { name: 'Sign in', exact: true })
const memory = (page: Page) => page.evaluate(() => ({ local: { ...localStorage }, tab: { ...sessionStorage } }))
const visits = (page: Page) => page.evaluate(() => (Reflect.get(window, 'twitchVisits') ?? [])
  .map(([url]: string[]) => new URL(url!).pathname))

const watch = async (page: Page, returning = true, mode = 'build') => {
  await serve(page, mode)
  await page.addInitScript(active => Object.assign(window, { channelPage: true, fixtureReturning: active }), returning)
  await page.goto('/#/live/lake')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
}

const connect = async (page: Page, mode?: string) => {
  await watch(page, true, mode)
  await login(page).click()
  await expect(ready(page)).toBeVisible()
}

for (const mode of ['build', 'dist']) {
  test(mode + ' rechecks Twitch in a new tab and respects Log Out across tabs', async ({ page, context }) => {
    await connect(page, mode)
    const other = await context.newPage()
    try {
      await watch(other, true, mode)
      const player = await other.locator('.main-video').elementHandle()
      await expect(ready(other)).toBeVisible({ timeout: 3300 })
      expect(await visits(other)).toEqual(['/directory'])
      expect(await memory(other)).toEqual({ local: { 'tally.reconnect': '1' }, tab: {} })
      await expect(other.locator('.twitch-auth[open],iframe[title="Twitch sign-in"]')).toHaveCount(0)
      await page.getByRole('button', { name: 'User menu' }).click()
      await page.getByRole('button', { name: 'Log Out' }).click()
      await expect(login(other)).toBeVisible()
      await expect(other.locator('.chat-balances, iframe.catalog-source')).toHaveCount(0)
      // Only the tab the viewer used presses Twitch's control.
      expect(await Promise.all([page, other].map(tab => tab.evaluate(() => Reflect.get(window, 'twitchLogouts'))))).toEqual([1, undefined])
      expect(await player!.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
      await other.reload()
      await expect(login(other)).toBeVisible()
      expect(await memory(other)).toEqual({ local: {}, tab: {} })
      expect(await visits(other)).toEqual([])
    } finally { await other.close() }
  })
}

test('an expired Twitch sign-in clears the shared choice without showing a form', async ({ page, context }) => {
  await connect(page)
  const other = await context.newPage()
  try {
    await watch(other, false)
    await expect.poll(() => visits(other)).toEqual(['/directory'])
    await expect(login(other)).toBeVisible()
    await expect(login(page)).toBeVisible()
    await expect(other.locator('dialog[open]')).toHaveCount(0)
    expect(await memory(page)).toEqual({ local: {}, tab: {} })
    expect(await other.evaluate(() => Reflect.has(window, 'installRequested'))).toBe(false)
  } finally { await other.close() }
})

test('another open Tally tab checks Twitch after sign-in, ignoring tab-only events from its frames', async ({ page, context }) => {
  await watch(page)
  const fresh = await context.newPage()
  try {
    await watch(fresh)
    await login(page).click()
    await expect(ready(page)).toBeVisible()
    await expect(ready(fresh)).toBeVisible()
    await fresh.evaluate(() => {
      const child = document.createElement('iframe')
      document.body.append(child)
      child.contentWindow!.sessionStorage.setItem('tally.reconnect', '1')
      child.contentWindow!.sessionStorage.removeItem('tally.reconnect')
      child.remove()
    })
    await expect(fresh.getByTitle('Bits balance')).toBeVisible()
    await expect(ready(fresh)).toBeVisible()
    expect(await visits(fresh)).toEqual(['/directory'])
  } finally { await fresh.close() }
})

test('cancelling a reconnect in another tab cannot sign the viewer back in on a late reply', async ({ page, context }) => {
  await connect(page)
  const other = await context.newPage()
  try {
    await other.addInitScript(() => Reflect.set(window, 'holdSessionCheck', true))
    await watch(other)
    await expect.poll(() => other.evaluate(() => Reflect.has(window, 'finishSessionCheck'))).toBe(true)
    await page.getByRole('button', { name: 'User menu' }).click()
    await page.getByRole('button', { name: 'Log Out' }).click()
    await expect(login(other)).toBeVisible()
    await other.evaluate(() => Reflect.get(window, 'finishSessionCheck')())
    await expect(ready(other)).toHaveCount(0)
    expect(await memory(other)).toEqual({ local: {}, tab: {} })
  } finally { await other.close() }
})

test('a first visit stays public, and blocked local storage keeps tab-only reconnection', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked') } }))
  await watch(page)
  await expect(login(page)).toBeVisible()
  expect(await visits(page)).toEqual([])
  await login(page).click()
  await expect(ready(page)).toBeVisible()
  expect(await page.evaluate(() => ({ ...sessionStorage }))).toEqual({ 'tally.reconnect': '1' })
  await page.reload()
  await expect(ready(page)).toBeVisible()
  expect(await visits(page)).toEqual(['/directory'])
})

for (const [route, label] of [['following/live', 'Loading Following'], ['clips/created', 'Loading clips']] as const) {
  test('a restoring ' + route + ' tab keeps its loading state without a guest prompt', async ({ page }) => {
    await serve(page)
    await page.addInitScript(() => {
      if (window !== window.top) return
      localStorage.setItem('tally.reconnect', '1')
      Object.assign(window, { fixtureReturning: true, holdSessionCheck: true })
    })
    await page.goto('/#/' + route)
    await expect(page.getByRole('status', { name: label })).toBeVisible()
    await expect(page.getByText(/Sign in to see/)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'User menu' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByText(/Sign in to see/)).toBeVisible()
    expect(await visits(page)).toEqual(['/directory'])
  })
}
