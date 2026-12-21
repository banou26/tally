import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { cdn, image, side, pages } from '../fixtures/following.ts'

// Only the disposable browser launched by playback.mjs runs this. The app and FKN client are real.
// All Twitch documents and assets come from local fixtures, including the connected account.
export const checkFollowing = async (page, open, mode) => {
  const context = page.context()
  const paths = []
  let connected = mode === 'following'
  let logouts = 0
  const guest = '<!doctype html><button data-a-target="passport-login-button">Local sign-in fixture</button>'
  const avatar = '<button data-a-target="user-menu-toggle" onclick="this.nextElementSibling.hidden = false">' +
    '<img width="30" height="30" src="' + image('me') + '"></button>' +
    '<a data-a-target="dropdown-logout" href="/fixture/logout" hidden>Log Out</a>'
  await context.route('https://www.twitch.tv/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (mode === 'second-tab' && path === '/fixture/complete') {
      return route.fulfill({
        contentType: 'text/html',
        headers: { 'Set-Cookie': 'tally-fixture=present; Domain=twitch.tv; Path=/; Secure; HttpOnly; SameSite=Lax' },
        body: '<!doctype html><p>Signed in on a second page</p>',
      })
    }
    // Routing intercepts before Chromium attaches cookies. Only the extension can copy
    // the second page's marker into the local app's partition in this disposable profile.
    if (mode === 'second-tab' && path === '/directory') {
      const jar = await context.cookies('https://www.twitch.tv/')
      connected = jar.some(cookie => cookie.name === 'tally-fixture' && cookie.partitionKey === 'https://localhost')
    }
    if (connected && path === '/fixture/logout') {
      connected = false
      logouts++
      if (mode === 'second-tab') await context.clearCookies({ name: 'tally-fixture' })
      return route.fulfill({ contentType: 'text/html', body: guest })
    }
    if (!connected && (path === '/login' || path === '/directory')) {
      paths.push(path)
      return route.fulfill({
        contentType: 'text/html',
        body: mode === 'second-tab' && path === '/login'
          ? '<!doctype html><a data-a-target="passport-login-button" target="_blank" rel="noopener" href="/fixture/complete">Complete on a second page</a>'
          : guest,
      })
    }
    if (path !== '/directory' && !Object.hasOwn(pages, path)) return route.abort()
    paths.push(path)
    return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8">' + avatar + side + '<main>' + (pages[path] ?? '<h1>Directory</h1>') + '</main>',
    })
  })
  await context.route(cdn + '/**', r => r.fulfill({ contentType: 'image/svg+xml', body: readFileSync('src/favicon.svg') }))
  await context.route('https://gql.twitch.tv/**', r => r.abort())

  const app = await open(page, 'following/live')
  await app.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (mode === 'second-tab') {
    const form = app.frameLocator('iframe[title="Twitch sign-in"]')
    const complete = form.getByText('Complete on a second page')
    await expect(complete).toBeVisible({ timeout: 12_000 })
    const [other] = await Promise.all([context.waitForEvent('page', { timeout: 8000 }), complete.click()])
    try {
      await expect(other.getByText('Signed in on a second page')).toBeVisible()
      await page.bringToFront()
      await expect(app.getByTitle('Twitch sign-in', { exact: true })).toHaveCount(0, { timeout: 15_000 })
      await expect(app.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
      await expect(app.getByTitle('Check Twitch session')).toHaveCount(0)
      expect(other.isClosed()).toBe(false)
      console.log('The original dialog closed automatically and left the second page open')
    } finally { await other.close() }
  } else if (mode === 'recheck') {
    const form = app.frameLocator('iframe[title="Twitch sign-in"]')
    await expect(form.getByText('Local sign-in fixture')).toBeVisible({ timeout: 12_000 })
    const refresh = app.getByRole('button', { name: 'Check sign-in' })
    await refresh.click()
    await expect(app.getByText(/still signed out/)).toBeVisible()
    await expect(form.getByText('Local sign-in fixture')).toBeVisible()
    connected = true
    await refresh.click()
    await expect(app.getByTitle('Twitch sign-in')).toHaveCount(0)
    await expect(app.getByTitle('Check Twitch session')).toHaveCount(0)
  }
  const allow = async (...reasons) => {
    let prompt
    await expect.poll(async () => {
      prompt = page.frames().find(f => f.url().startsWith('chrome-extension:') && f.parentFrame())
      return !!prompt && await prompt.getByText('Allow', { exact: true }).last().isVisible().catch(() => false)
    }, { timeout: 15_000 }).toBe(true)
    const text = await prompt.locator('body').innerText()
    for (const reason of reasons) expect(text).toContain(reason)
    // Since extension 0.1.66 a single request is answered at once. Earlier sheets confirm with Apply.
    const direct = await prompt.getByText('Not now', { exact: true }).isVisible()
    await prompt.getByText('Session', { exact: true }).click()
    await prompt.getByText('Allow', { exact: true }).last().click()
    if (!direct) await prompt.getByRole('button', { name: 'Apply', exact: true }).click()
  }
  await allow('Read data from www.twitch.tv', 'Show Twitch channels and videos in Tally')

  const tabs = app.getByRole('navigation', { name: 'Following views' })
  const choose = label => tabs.getByRole('link', { name: label, exact: true }).click()
  await expect(app.locator('main .stream-card')).toHaveCount(1, { timeout: 15_000 })
  await expect(app.locator('.profile-menu img')).toHaveAttribute('src', image('me'))
  await choose('Videos')
  await expect(app.locator('.following-video')).toHaveCount(4)
  await expect(app.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
  await app.getByRole('button', { name: 'Hide Continue watching' }).click()
  await app.getByRole('button', { name: 'Timeline view' }).click()
  await expect(app.locator('.recording-shelf[data-day] .following-video')).toHaveCount(4)
  await app.getByLabel('Search recordings').fill('study 102')
  await expect(app.locator('.following-video')).toHaveCount(1)
  await expect(app.locator('.following-video .media-title')).toHaveText('Cloud study 102')
  await app.getByLabel('Search recordings').fill('')
  await app.getByRole('button', { name: 'Grid view' }).click()
  await app.getByRole('button', { name: 'Show Continue watching' }).click()
  await expect(app.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
  await choose('Categories')
  await expect(app.locator('main a.category')).toHaveCount(2)
  await choose('Channels')
  await expect(app.locator('main .person')).toHaveCount(2)
  await expect(app.locator('.quick-follows a')).toHaveCount(0)
  await expect(app.locator('.person[href="#/channel/studio"]')).toBeVisible()
  await choose('Overview')
  await expect(app.locator('main .featured')).toContainText('Studio')
  await expect(app.locator('main .stream-card')).toHaveCount(1)
  await expect(app.locator('main .stream-card')).toContainText('Other')
  await expect(app.locator('main .following-video')).toHaveCount(2)
  const fresh = mode === 'second-tab' ? await context.newPage() : undefined
  try {
    if (fresh) {
      fresh.setDefaultTimeout(10_000)
      const other = await open(fresh, 'following/live')
      await expect(other.locator('main .stream-card')).toHaveCount(1, { timeout: 15_000 })
      await expect(other.locator('.profile-menu img')).toHaveAttribute('src', image('me'))
      await expect(other.locator('iframe[title="Twitch sign-in"]')).toHaveCount(0)
      await page.bringToFront()
    }
    await app.getByRole('button', { name: 'User menu' }).click()
    await app.getByRole('button', { name: 'Log Out' }).click()
    // Tally presses the page's own control only after the extension's interaction sheet is accepted.
    await allow('www.twitch.tv', 'Log out of Twitch')
    if (fresh) {
      await expect(fresh.getByText('Sign in to see followed channels')).toBeVisible({ timeout: 15_000 })
      await expect(fresh.locator('iframe.catalog-source, .quick-follows, .profile-menu img')).toHaveCount(0)
      console.log('A fresh Tally tab rechecked Twitch automatically and honored Log Out in the first tab')
    }
  } finally { await fresh?.close() }
  await expect(app.getByText('Sign in to see followed channels')).toBeVisible({ timeout: 15_000 })
  await expect(app.locator('iframe.catalog-source, .quick-follows, .profile-menu img')).toHaveCount(0)
  const following = '/directory/following'
  const checks = mode === 'second-tab' ? ['/directory', '/login', '/directory']
    : mode === 'recheck' ? ['/directory', '/login', '/directory', '/directory'] : ['/directory']
  expect(paths).toEqual([...checks, ...['/live', '/videos', '/games', '/channels', ''].map(t => following + t),
    ...fresh ? ['/directory', following + '/live'] : [], '/directory'])
  expect(logouts).toBe(1)
  // The session ended at the fixture, so a new sign-in reaches its form instead of reconnecting.
  await app.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(app.frameLocator('iframe[title="Twitch sign-in"]').getByText(/sign-in fixture|second page/)).toBeVisible({ timeout: 12_000 })
  await app.getByRole('button', { name: 'Close sign-in', exact: true }).click()
  console.log('Native FKN read the five local Following views, logged out through the page control and returned to the form')
}
