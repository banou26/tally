import { expect } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { mountAccount } from '../fixtures/channel-account.mjs'
import { mountStoryView } from '../fixtures/story-view.mjs'
import { allowTwitch } from './sheet.mjs'
import { signIn, viewerPage } from './viewer.mjs'

/** Only a fictional local account is reachable. Exercise the native extension and the sign-in card. */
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
      if (url.pathname === '/fixturelake') return viewerPage(context, route, '<!doctype html><main>Live on the signed-in channel</main>')
      if (url.pathname === '/directory') return viewerPage(context, route,
        '<!doctype html><nav><a href="/directory">Browse</a><button data-a-target="user-menu-toggle"><img alt="Account" width="30" height="30"></button></nav>')
      if (stories && url.pathname === '/directory/following') return viewerPage(context, route,
        '<!doctype html><body><script>(' + mountStoryView.toString() +
          ')(document, "carousel", () => history.pushState(null, "", "/fixturelake/stories"))</script>')
      if (url.pathname !== grid && url.pathname !== card) return route.abort()
      const body = '<!doctype html><meta charset="utf-8"><body><script>window.fixtureLive = { paintings: 620 };(' + mountAccount.toString() +
        ')(document, location.pathname, ' + JSON.stringify(account) +
        ', change => console.log("Changed fixture: " + change), { confirmUnfollow: true, recent: true })</script>'
      return viewerPage(context, route, body)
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
  await signIn(context)
  const button = name => page.getByRole('button', { name, exact: true })
  await page.goto('https://localhost/#/live/fixturelake')
  await button('Sign in').click()
  await allowTwitch(page)
  await expect(button('Notifications: Off')).toBeEnabled({ timeout: 17_000 })
  await expect(page.getByTitle('Bits balance')).toHaveText('2.6K')
  await expect(page.getByRole('log').locator('.chat-text')).toHaveText(['Before joining', 'Earlier chatter', 'Last wave'])
  expect(changes).toEqual([])
  if (stories) {
    await button('Open stories').click()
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
  const watch = page.getByRole('switch', { name: 'Twitch watch time' })
  await button('Settings').click()
  await expect(watch).toHaveAttribute('aria-checked', 'false')
  await watch.click()
  await page.keyboard.press('Escape')
  const twitch = page.locator('iframe[title="Twitch live channel"]')
  await expect(twitch.contentFrame().getByText('Live on the signed-in channel')).toBeVisible({ timeout: 12000 })
  await expect(twitch).toBeInViewport({ ratio: 0.95 })
  await expect(page.locator('video.main-video, aside.chat')).toHaveCount(0)
  expect(context.pages()).toHaveLength(1)
  console.log('One visible Twitch channel used the signed-in session without a second Tally player')
  await button('User menu').click()
  await page.getByRole('link', { name: 'Broadcast timeline' }).click()
  await expect(twitch).toHaveCount(0)
  const titles = page.locator('main .broadcasts .media-title')
  await expect(titles).toHaveText(['Sunset study'], { timeout: 12_000 })
  const calendar = page.getByRole('region', { name: 'Recording calendar' })
  await expect(calendar).toBeVisible()
  await expect(page.getByRole('group', { name: 'Recording view' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Followed Channels' }).getByRole('link', { name: /Paintings.*620/ })).toBeVisible()
  await calendar.getByRole('button', { pressed: false, disabled: false }).click()
  await expect(titles).toHaveText(['Sunrise study'], { timeout: 12_000 })
  await expect(page.locator('main .expand-row')).toHaveCount(0)
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
  expect(changes).toEqual(['fixturelake always', 'unfollow fixturelake', 'follow fixturelake'])
  console.log('One sign-in covered the channel controls and two pages of recent broadcasts')
  await button('User menu').click()
  await button('Drops & Rewards').click()
  const drops = page.getByRole('dialog', { name: 'Drops & Rewards' })
  await expect(drops).toContainText('12 / 30 min', { timeout: 12_000 })
  await button('Claim Poster').click()
  await expect(drops).toContainText('Claimed Poster')
  await expect(button('Claim Poster')).toHaveCount(0)
  await drops.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTitle('Twitch account', { exact: true })).toHaveCount(0)
  await button('User menu').click()
  await button('Drops & Rewards').click()
  await drops.getByRole('link', { name: 'Inventory', exact: true }).click()
  await expect(page.getByRole('main')).toContainText('Sketchbook', { timeout: 12000 })
  await page.getByRole('link', { name: 'All campaigns' }).click()
  await expect(page).toHaveURL('https://localhost/#/drops/campaigns')
  await expect(page.getByRole('list', { name: 'Rewards for Draw along' })).toContainText('Brush')
  await page.getByRole('button', { name: /Draw along/ }).click()
  await expect(drops).toContainText('12 / 30 min')
  await expect(drops.locator('.drop-cover img')).toHaveAttribute('alt', 'Art')
  expect(context.pages()).toHaveLength(1)
  expect(changes).toEqual(['fixturelake always', 'unfollow fixturelake', 'follow fixturelake', 'claimed poster'])
  console.log('The same sign-in showed the fictional inventory and claimed the selected Drop once')
}
