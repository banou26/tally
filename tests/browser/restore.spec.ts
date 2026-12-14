import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { serve } from './fixture'

const open = async (page: Page) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    sessionStorage.setItem('tally.reconnect', '1')
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'extensionMissing', true)
    Reflect.set(window, 'channelPage', true)
  })
  await page.goto('/#/live/twitchdev')
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'checkedExtension'))).toBe(true)
}

const expose = (page: Page) => page.evaluate(() => {
  Reflect.set(window, 'extensionMissing', false)
  Reflect.get(window, 'extensionEvents').dispatchEvent(new CustomEvent('statuschange', { detail: { enabled: true } }))
})

test('a delayed extension restores the connected tab without setup or interrupting live playback', async ({ page }) => {
  await open(page)
  const video = await page.locator('.player video').elementHandle()
  await expose(page)
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible({ timeout: 3200 })
  expect(await page.evaluate(() => Reflect.get(window, 'installRequested'))).toBeUndefined()
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits'))).toEqual([['https://www.twitch.tv/directory?no-mobile-redirect=true', 'native']])
  await expect(page.getByTitle('Twitch sign-in')).toHaveCount(0)
  expect(await video?.evaluate(v => v.isConnected)).toBe(true)
  await expect.poll(() => video?.evaluate(v => (v as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(5)
})

test('cancelling the extension wait prevents a late account connection', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 1000 })
  await expose(page)
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits'))).toBeUndefined()
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0)
})

test('a missing extension quietly returns to the guest view', async ({ page }) => {
  await open(page)
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'installRequested'))).toBeUndefined()
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits'))).toBeUndefined()
  await expect(page.locator('iframe')).toHaveCount(0)
  await expect(page.locator('.player video')).toHaveJSProperty('paused', false)
})
