import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { openWaiting, sameStart, serve } from './fixture'

const open = async (page: Page) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    sessionStorage.setItem('tally.reconnect', '1')
    Reflect.set(window, 'fixtureReturning', true)
    Reflect.set(window, 'extensionMissing', true)
    Reflect.set(window, 'channelPage', true)
  })
  await openWaiting(page, '/#/live/twitchdev')
}

const expose = async (page: Page) => {
  await page.evaluate(() => {
    Reflect.set(window, 'extensionMissing', false)
    Reflect.get(window, 'extensionEvents').dispatchEvent(new CustomEvent('statuschange', { detail: { enabled: true } }))
  })
  await page.clock.resume()
}

test('a delayed extension restores the connected tab without setup or interrupting live playback', async ({ page }) => {
  await open(page)
  const video = await page.locator('.main-video').elementHandle()
  const same = await sameStart(page)
  await expose(page)
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits'))).toEqual([['https://www.twitch.tv/directory?no-mobile-redirect=true', 'native']])
  await expect(page.getByTitle('Twitch sign-in')).toHaveCount(0)
  expect(await same()).toBe(true)
  await expect.poll(() => video?.evaluate(v => (v as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(5)
})

test('cancelling the extension wait prevents a late account connection', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expose(page)
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits'))).toBeUndefined()
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0)
})

test('a missing extension quietly returns to the guest view', async ({ page }) => {
  await open(page)
  await page.clock.resume()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'twitchVisits'))).toBeUndefined()
  await expect(page.locator('iframe')).toHaveCount(0)
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
})
