import { expect, test } from '@playwright/test'
import { serve } from './fixture'

test('without an extension, the cloud trial uses a single backend for login, Following and restore', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => {
    Object.assign(window, { cloudTrial: true, extensionMissing: true })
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
  await following.click()
  await expect.poll(() => page.evaluate(() => (Reflect.get(window, 'twitchVisits') as string[][])
    .some(([url]) => url?.includes('/directory/following')))).toBe(true)
  const verify = async () => {
    expect(await page.evaluate(() => Reflect.has(window, 'installRequested'))).toBe(false)
    expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({ 'tally.reconnect': 'cloud' })
    expect(await page.evaluate(() => [...new Set((Reflect.get(window, 'twitchVisits') as string[][])
      .map(([, cookies]) => cookies))])).toEqual(['persistent'])
  }
  await verify()
  await page.reload()
  await expect(following).toBeVisible()
  await verify()
  await button('User menu').click()
  await button('Disconnect').click()
  await expect(button('Sign in')).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('tally.reconnect'))).toBeNull()
})

test('the cloud trial does not switch an existing native connection to another account', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => {
    localStorage.setItem('tally.reconnect', '1')
    Object.assign(window, { cloudTrial: true, extensionMissing: true, fixtureReturning: true })
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.has(window, 'twitchVisits'))).toBe(false)
  expect(await page.evaluate(() => Reflect.has(window, 'installRequested'))).toBe(false)
})
