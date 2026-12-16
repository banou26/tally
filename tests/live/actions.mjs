import { expect } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { mountAccount } from '../fixtures/channel-account.mjs'
import { mountStoryView } from '../fixtures/story-view.mjs'

const grant = async (page, reason) => {
  let dialog
  await expect.poll(async () => {
    dialog = page.frames().find(frame => frame.url().startsWith('chrome-extension:') && frame.parentFrame())
    return !!dialog && await dialog.getByText('Allow', { exact: true }).last().isVisible().catch(() => false)
  }, { timeout: 15_000 }).toBe(true)
  const label = await dialog.locator('body').innerText()
  expect(label).toContain('www.twitch.tv')
  expect(label).toContain(reason)
  const direct = await dialog.getByText('Not now', { exact: true }).isVisible()
  await dialog.getByText('Session', { exact: true }).click()
  await dialog.getByText('Allow', { exact: true }).last().click()
  if (!direct) await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
}

/** Only a fictional local account is reachable. Exercise the native extension and both consent sheets. */
export const checkActions = async (page, stories = false) => {
  const context = page.context()
  const platform = readdirSync('build/assets').find(file => /^platform-[\w-]+\.js$/.test(file))
  if (!platform) throw Error('Build Tally first')
  const account = { fixturelake: 'off', other: 'always' }
  const changes = []
  const card = '/popout/fixturelake/viewercard/fixturelake'
  const grid = '/directory/following/channels'
  page.on('console', event => {
    if (!event.text().startsWith('Changed fixture: ')) return
    const change = event.text().slice('Changed fixture: '.length)
    changes.push(change)
    if (change === 'unfollow fixturelake') delete account.fixturelake
    if (change === 'follow fixturelake') account.fixturelake = 'personalized'
    if (change === 'fixturelake always') account.fixturelake = 'always'
  })
  await context.routeWebSocket(/.*/, socket => socket.close())
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.protocol === 'chrome-extension:') return route.continue()
    if (url.origin === 'https://www.twitch.tv') {
      if (url.pathname === '/directory') return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><nav><a href="/directory">Browse</a><button data-a-target="user-menu-toggle"><img alt="Account" width="30" height="30"></button></nav>',
      })
      if (stories && url.pathname === '/directory/following') return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body><script>(' + mountStoryView.toString() +
          ')(document, "carousel", () => history.pushState(null, "", "/fixturelake/stories"))</script>',
      })
      if (url.pathname !== grid && url.pathname !== card) return route.abort()
      const body = '<!doctype html><meta charset="utf-8"><body><script>(' + mountAccount.toString() +
        ')(document, location.pathname, ' + JSON.stringify(account) +
        ', change => console.log("Changed fixture: " + change), { confirmUnfollow: true, recent: true })</script>'
      return route.fulfill({ contentType: 'text/html', body })
    }
    if (url.origin !== 'https://localhost') return route.abort()
    if (url.pathname === '/assets/' + platform) return route.fulfill({
      contentType: 'text/javascript', body: `import original from './account-platform.mjs'
        export default { ...original, fetch: async () => new Response(null, { status: 404 }) }`,
    })
    if (url.pathname === '/assets/account-platform.mjs') return route.fulfill({
      contentType: 'text/javascript', body: readFileSync('build/assets/' + platform),
    })
    const file = resolve('build', url.pathname.slice(1) || 'index.html')
    return file.startsWith(resolve('build') + sep) ? route.fulfill({ path: file }) : route.abort()
  })
  const button = name => page.getByRole('button', { name, exact: true })
  await page.goto('https://localhost/#/live/fixturelake')
  await button('Sign in').click()
  await grant(page, 'Show your follow and channel notification settings')
  await expect(button('Notifications: Off')).toBeEnabled({ timeout: 17_000 })
  await grant(page, 'Show your chat identity')
  await expect(page.getByTitle('Bits balance')).toHaveText('2.6K')
  await expect(page.getByRole('log').locator('.chat-text')).toHaveText(['Before joining', 'Earlier chatter', 'Last wave'])
  expect(changes).toEqual([])
  if (stories) {
    await button('Open stories').click()
    await grant(page, 'Open Stories from your Following page')
    const viewer = page.frameLocator('iframe[title="Stories viewer"]')
    await expect(viewer.getByText('Painting day')).toBeVisible({ timeout: 12_000 })
    await viewer.getByRole('button', { name: 'Next story' }).click()
    await expect(viewer.getByText('Lake study')).toBeVisible()
    await button('Close stories').click()
    await expect(page.getByTitle('Stories viewer')).toHaveCount(0)
    await expect(button('Notifications: Off')).toBeVisible()
    expect(changes).toEqual([])
    expect(context.pages()).toHaveLength(1)
    console.log('Opened, advanced and closed the synthetic Stories viewer using native FKN')
    return
  }
  await button('Notifications: Off').click()
  await button('Always').click()
  await grant(page, 'Update notifications for this channel')
  await expect(button('Notifications: Always')).toBeEnabled({ timeout: 12_000 })
  await button('Unfollow').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  expect(changes).toEqual(['fixturelake always'])
  await button('Unfollow').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Unfollow', exact: true }).click()
  await expect(button('Follow')).toBeEnabled({ timeout: 12_000 })
  await button('Follow').click()
  await expect(button('Notifications: Personalized')).toBeEnabled({ timeout: 12_000 })
  expect(changes).toEqual(['fixturelake always', 'unfollow fixturelake', 'follow fixturelake'])
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
  expect(context.pages()).toHaveLength(1)
  console.log('The real extension changed one bell, cancelled once, unfollowed and followed the local account')
}
