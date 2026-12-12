import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { resolve } from 'node:path'
import origins from '../../src/origins.json' with { type: 'json' }

const serve = async (page: Page, dir = 'build') => {
  const policy = ["default-src 'self' " + Object.values(origins).flat().map(host => 'https://' + host).join(' ') + ' wss://irc-ws.chat.twitch.tv',
    "script-src 'self'", "style-src 'self' 'unsafe-inline'", "object-src 'none'"].join('; ')
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.host === 'tally.test') {
      const file = url.pathname === '/' ? '/index.html' : url.pathname
      return route.fulfill({ path: resolve(dir, '.' + file), headers: dir === 'dist' ? { 'Content-Security-Policy': policy } : {} })
    }
    if (route.request().isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: '<main>Embedded page</main>' })
    return route.fulfill({ json: {} })
  })
  await page.routeWebSocket('wss://irc-ws.chat.twitch.tv/**', ws => {
    ws.onMessage(value => {
      if (String(value).startsWith('NICK')) ws.send(':tmi.twitch.tv 001 guest :ready\r\n')
      if (String(value).startsWith('JOIN')) ws.send('@room-id=1 :tmi.twitch.tv ROOMSTATE #twitchdev\r\n')
    })
  })
}

for (const dir of ['build', 'dist']) {
  test(dir + ' opens Twitch links and keeps the previous target in history', async ({ page }) => {
    await serve(page, dir)
    await page.goto('/')
    const input = page.getByLabel('Channel or Twitch link')
    const player = page.getByTitle('Twitch player')
    await input.fill('twitchdev')
    await page.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(player).toHaveAttribute('src', /parent=tally.test.*channel=twitchdev/)
    await input.fill('twitch.tv/videos/123?t=3m')
    await input.press('Enter')
    await expect(player).toHaveAttribute('src', /video=v123&time=180s/)
    await input.fill('clips.twitch.tv/Abc-123')
    await input.press('Enter')
    await expect(player).toHaveAttribute('src', /^https:\/\/clips.twitch.tv\/embed\?.*clip=Abc-123/)
    await page.goBack()
    await expect(player).toHaveAttribute('src', /video=v123/)
    await page.getByText('Privacy', { exact: true }).click()
    for (const host of Object.values(origins).flat()) await expect(page.locator('dl')).toContainText(host)
  })
}

test('narrow viewports offer the working watch page without an undersized frame', async ({ page }) => {
  await serve(page)
  await page.setViewportSize({ width: 390, height: 810 })
  await page.goto('/#/live/twitchdev')
  await expect(page.getByText('Open on Twitch')).toHaveAttribute('href', 'https://www.twitch.tv/twitchdev')
  await expect(page.getByTitle('Twitch player')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390)
})
