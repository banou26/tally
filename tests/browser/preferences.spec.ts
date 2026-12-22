import { expect, test } from '@playwright/test'
import { choose, serve } from './fixture'

test('the choices a test starts with do not come back when the app adds a frame', async ({ page }) => {
  await serve(page)
  await choose(page, { light: true })
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  const added = page.waitForEvent('frameattached')
  await page.evaluate(() => {
    localStorage.removeItem('tally.prefs')
    document.body.append(document.createElement('iframe'))
  })
  // A frame answers only after its own setup scripts ran.
  await (await added).evaluate(() => document.readyState)
  expect(await page.evaluate(() => localStorage.getItem('tally.prefs'))).toBeNull()
})

test('viewer preferences persist across reloads, sync across tabs, and delete when reverted to defaults', async ({ context, page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/twitchdev')
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])

  const tab = await context.newPage()
  await serve(tab, 'dist')
  await tab.goto('/')

  await page.getByRole('button', { name: 'User menu' }).click()
  await page.getByRole('button', { name: 'Dark Theme' }).click()
  await page.getByRole('button', { name: 'Keep playing in Browse' }).click()
  await page.keyboard.press('Escape')

  await expect(tab.locator('html')).toHaveAttribute('data-theme', 'light')

  await page.getByLabel('Volume').fill('0.35')
  await page.getByRole('button', { name: 'Player settings' }).click()
  await page.getByLabel('Ambient mode').check()
  await page.getByLabel('Ambient area').selectOption('full-page')
  await page.getByRole('button', { name: 'Advanced' }).click()
  await page.getByLabel('Low Latency').uncheck()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Chat settings' }).click()
  await page.getByLabel('Show timestamps').uncheck()
  await page.getByLabel('Newest first').check()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Hide chat' }).click()

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('.player video')).toHaveJSProperty('volume', 0.35)
  await expect(page.getByRole('button', { name: 'Show chat', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Show chat', exact: true }).click()

  await page.getByRole('button', { name: 'User menu' }).click()
  await expect(page.getByRole('button', { name: 'Dark Theme' })).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('button', { name: 'Keep playing in Browse' })).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'Dark Theme' }).click()
  await page.getByRole('button', { name: 'Keep playing in Browse' }).click()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Player settings' }).click()
  await expect(page.getByLabel('Ambient mode')).toBeChecked()
  await expect(page.getByLabel('Ambient area')).toHaveValue('full-page')
  await page.getByLabel('Ambient area').selectOption('around')
  await page.getByLabel('Ambient mode').uncheck()
  await page.getByRole('button', { name: 'Advanced' }).click()
  await expect(page.getByLabel('Low Latency')).not.toBeChecked()
  await page.getByLabel('Low Latency').check()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Chat settings' }).click()
  await expect(page.getByLabel('Show timestamps')).not.toBeChecked()
  await expect(page.getByLabel('Newest first')).toBeChecked()
  await page.getByLabel('Show timestamps').check()
  await page.getByLabel('Newest first').uncheck()
  await page.keyboard.press('Escape')

  await page.getByLabel('Volume').fill('1')
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
  await tab.close()
})

test('blocked localStorage still allows changing preferences in memory', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked') } }))
  await page.goto('/')
  await page.getByRole('button', { name: 'User menu' }).click()
  await page.getByRole('button', { name: 'Dark Theme' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('signed-in sidebar follow sort persists across reloads', async ({ page }) => {
  await serve(page, 'build')
  await page.addInitScript(() => {
    if (window === window.top) sessionStorage.setItem('tally.reconnect', '1')
    Reflect.set(window, 'fixtureReturning', true)
  })
  await page.goto('/#/following/live')
  const trigger = page.getByRole('button', { name: 'Sort followed channels' })
  await expect(trigger).toBeVisible()
  await trigger.click()
  await page.getByRole('button', { name: 'Viewers (descending)' }).click()
  await page.reload()
  await expect(trigger).toBeVisible()
  await trigger.click()
  await expect(page.getByRole('button', { name: 'Viewers (descending)' })).toHaveAttribute('aria-pressed', 'true')
})
