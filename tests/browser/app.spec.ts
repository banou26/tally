import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import origins from '../../src/origins.json' with { type: 'json' }

const serve = async (page: Page, dir = 'build') => {
  const policy = ["default-src 'self' data: blob: " + Object.values(origins).flat().map(host => 'https://' + host).join(' ') + ' wss://irc-ws.chat.twitch.tv',
    "script-src 'self'", "style-src 'self' 'unsafe-inline'", "object-src 'none'"].join('; ')
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.host === 'tally.test') {
      // The FKN shell imports package.json's main module into its own document.
      if (dir === 'dist' && url.pathname === '/') {
        const { main } = JSON.parse(readFileSync('dist/package.json', 'utf8'))
        return route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': policy },
          body: `<!doctype html><html><body><script type="module" src="/${main}"></script></body></html>` })
      }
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
    await expect(page.frameLocator('iframe[title="Twitch player"]').getByText('Embedded page')).toBeVisible()
    await page.evaluate(() => history.back())
    await expect(page).toHaveURL(/#\/video\/123\?t=180s$/)
    await expect(player).toHaveAttribute('src', /video=v123/)
    await page.getByRole('link', { name: 'Privacy' }).click()
    for (const host of Object.values(origins).flat()) await expect(page.locator('dl')).toContainText(host)
  })
}

test('browse guest previews and switch between the channel sidebar and chat', async ({ page }) => {
  await serve(page, 'dist')
  await page.route('https://static-cdn.jtvnw.net/previews-ttv/**', r => r.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"/>',
    headers: { 'Access-Control-Allow-Origin': '*' },
  }))
  await page.goto('/')
  await expect(page.locator('.preview img')).toHaveCount(8)
  await expect.poll(() => page.locator('.cover img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(640)
  const rail = page.getByRole('navigation', { name: 'Channels' })
  await rail.getByRole('button', { name: 'Collapse sidebar' }).click()
  await rail.getByRole('button', { name: 'Expand sidebar' }).click()
  await page.getByRole('button', { name: 'Next channel' }).click()
  await expect(page.locator('.feature')).toHaveAttribute('href', '#/live/bobross')
  await page.locator('.feature').click()
  await expect(rail.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
  const player = page.getByTitle('Twitch player')
  await expect(player).toHaveAttribute('src', /channel=bobross/)
  const chat = page.getByRole('complementary', { name: 'Stream chat' })
  await expect(chat).toBeVisible()
  await page.getByRole('button', { name: 'Hide chat' }).click()
  await expect(chat).toBeHidden()
  await page.getByRole('button', { name: 'Show chat' }).click()
  await expect(chat).toBeVisible()
  await expect(player).toBeVisible()
  await page.getByRole('link', { name: 'Tally home' }).click()
  await expect(rail.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
})

test('a delayed preview never changes the channel the viewer selected', async ({ page }) => {
  await serve(page)
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  await page.route('https://static-cdn.jtvnw.net/previews-ttv/**', async r => {
    if (r.request().url().includes('turtlesandchill')) await slow
    return r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      headers: { 'Access-Control-Allow-Origin': '*' } })
  })
  await page.goto('/')
  await expect(page.locator('.preview img')).toHaveCount(7)
  await page.getByRole('button', { name: 'Next channel' }).click()
  const feature = page.locator('.feature')
  const selected = await feature.getAttribute('href')
  release()
  await expect(page.locator('.preview img')).toHaveCount(8)
  await expect(feature).toHaveAttribute('href', selected!)
})

test('narrow viewports offer the working watch page without an undersized frame', async ({ page }) => {
  await serve(page)
  await page.setViewportSize({ width: 390, height: 810 })
  await page.goto('/#/live/twitchdev')
  await expect(page.getByText('Open on Twitch')).toHaveAttribute('href', 'https://www.twitch.tv/twitchdev')
  await expect(page.getByTitle('Twitch player')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390)
})

const signIn = async (page: Page) => {
  await page.route('https://id.twitch.tv/oauth2/*', route => {
    const path = new URL(route.request().url()).pathname
    const data = path.endsWith('/device') ? {
      device_code: 'example', user_code: 'LOCAL', verification_uri: 'https://www.twitch.tv/activate',
      expires_in: 30, interval: 1,
    } : path.endsWith('/validate') ? {
      client_id: 'demo', user_id: '1', login: 'viewer',
      scopes: ['chat:read', 'chat:edit', 'user:read:follows', 'channel:manage:clips'],
    } : { access_token: 'fixture' }
    return route.fulfill({ json: data, headers: { 'Access-Control-Allow-Origin': '*' } })
  })
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Twitch client ID').fill('demo')
  await page.getByLabel('Clip downloads').selectOption('channel:manage:clips')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.locator('output')).toHaveText('LOCAL')
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
}

test('sign in, follow, find and open a channel, then clear the session', async ({ page }) => {
  await serve(page)
  await page.route('https://api.twitch.tv/helix/**', route => {
    const path = new URL(route.request().url()).pathname
    const common = { id: '42', user_id: '1', user_login: 'twitchdev', user_name: 'TwitchDev' }
    const row = path.endsWith('/search/channels') ? { display_name: 'Found', broadcaster_login: 'twitchdev' }
      : path.endsWith('/followed') ? { ...common, user_name: 'Following Dev' }
      : path.endsWith('/users') ? { id: '1', login: 'twitchdev' }
      : path.endsWith('/videos') ? { id: '100', title: 'Last broadcast' } : common
    return route.fulfill({ json: { data: [row] }, headers: { 'Access-Control-Allow-Origin': '*' } })
  })
  await page.goto('/')
  await signIn(page)
  await expect(page.locator('.tiles')).toContainText('TwitchDev')
  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page.locator('.tiles')).toContainText('Following Dev')
  await page.getByLabel('Find channels').fill('dev')
  await page.getByRole('button', { name: 'Search' }).click()
  await page.getByText('Found', { exact: true }).click()
  await expect(page.getByText('Last broadcast')).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByText('Last broadcast')).toHaveCount(0)
  await expect(page.getByTitle('Twitch player')).toBeVisible()
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
})

test('chat renders emotes, honors moderation, and switches to anonymous mode', async ({ page }) => {
  await serve(page)
  await page.route('https://api.betterttv.net/**', r => r.fulfill({
    json: [{ id: '42', code: 'Friendly' }], headers: { 'Access-Control-Allow-Origin': '*' },
  }))
  let push: ((text: string) => void) | undefined
  const sent: string[] = []
  await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, ws => {
    push = line => ws.send(line + '\r\n')
    ws.onMessage(value => {
      const line = String(value)
      if (line.startsWith('NICK')) ws.send(':tmi.twitch.tv 001 guest :ready\r\n')
      if (line.startsWith('JOIN')) ws.send('@room-id=1 :tmi.twitch.tv ROOMSTATE #twitchdev\r\n')
      if (line.startsWith('PRIVMSG')) sent.push(line)
    })
  })
  await page.goto('/#/live/twitchdev')
  await expect(page.getByText('Sign in to chat')).toBeVisible()
  const message = (id: string, body: string) => push!(`@id=${id};display-name=Rain;first-msg=1 :rain!r@r PRIVMSG #twitchdev :${body}`)
  message('one', 'Friendly')
  await expect(page.getByRole('log').getByAltText('Friendly')).toHaveAttribute('src', /cdn.betterttv.net\/emote\/42/)
  push!('@target-msg-id=one :tmi.twitch.tv CLEARMSG #twitchdev :Friendly')
  await expect(page.getByRole('log')).toContainText('Removed')
  await expect(page.getByRole('log').locator('img')).toHaveCount(0)
  const settings = page.getByRole('button', { name: 'Chat settings' })
  await settings.click()
  await page.getByLabel('Show removed messages').check()
  await page.getByLabel('Highlight words').fill('bird')
  await page.getByLabel('Blocked words').fill('spoiler')
  await page.getByLabel('Pin latest highlight').check()
  await page.getByRole('button', { name: 'Done' }).click()
  message('two', 'songbird')
  message('three', 'bird spoiler')
  await expect(page.locator('.pin')).toContainText('songbird')
  await expect(page.getByRole('log')).not.toContainText('spoiler')
  push!('@target-msg-id=two :tmi.twitch.tv CLEARMSG #twitchdev :songbird')
  await expect(page.locator('.pin')).toHaveCount(0)
  await expect(page.getByRole('log')).toContainText('Removed songbird')
  await signIn(page)
  const input = page.getByLabel('Message', { exact: true })
  await page.getByRole('button', { name: 'Choose emote' }).click()
  await expect(page.getByLabel('Search emotes')).toBeFocused()
  await page.getByRole('button', { name: 'Friendly' }).click()
  await expect(input).toHaveValue('Friendly ')
  await input.fill('Fri')
  push!(':tmi.twitch.tv RECONNECT')
  await expect(page.getByText('Connecting…')).toBeVisible()
  const send = page.getByRole('button', { name: 'Send', exact: true })
  await expect(send).toBeDisabled()
  await expect(input).toBeFocused()
  await expect(send).toBeEnabled()
  await expect(input).toHaveValue('Fri')
  await input.press('Tab')
  await expect(input).toHaveValue('Friendly ')
  await send.click()
  await expect.poll(() => sent).toEqual(['PRIVMSG #twitchdev :Friendly \r\n'])
  await settings.click()
  await page.getByLabel('Anonymous chat').check()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(input).toHaveCount(0)
  await expect(page.locator('aside > p')).toHaveText('Anonymous chat')
})

test('rewind keeps live chat and eligible clips download without account headers', async ({ page }) => {
  await serve(page)
  const cdn = 'https://production.assets.clips.twitchcdn.net/local.mp4'
  await page.route('https://api.twitch.tv/helix/**', route => {
    const path = new URL(route.request().url()).pathname
    const row = path.endsWith('/users') ? { id: '1' }
      : path.endsWith('/streams') ? { id: '45', started_at: new Date(Date.now() - 120_000).toISOString() }
      : path.endsWith('/videos') ? { id: '400', stream_id: '45' }
      : path.endsWith('/downloads') ? { clip_id: 'Demo', landscape_download_url: cdn }
      : { id: 'Demo', broadcaster_id: '1' }
    return route.fulfill({ json: { data: [row] }, headers: { 'Access-Control-Allow-Origin': '*' } })
  })
  await page.route(cdn, r => {
    expect(r.request().headers().authorization).toBeUndefined()
    return r.fulfill({ body: 'fixture', contentType: 'video/mp4', headers: { 'Access-Control-Allow-Origin': '*' } })
  })
  await page.goto('/#/live/twitchdev')
  await signIn(page)
  await page.getByText('Rewind 30 seconds').click()
  await expect(page.getByTitle('Twitch player')).toHaveAttribute('src', /video=v400&time=9\ds/)
  await expect(page.getByRole('log')).toBeVisible()
  await page.getByText('Return to live').click()
  await expect(page.getByTitle('Twitch player')).toHaveAttribute('src', /channel=twitchdev/)
  await page.locator('a[href="#/clip/Demo"]').click()
  const file = page.waitForEvent('download', { timeout: 6_000 })
  await page.getByText('Download clip').click()
  const download = await file
  expect(download.suggestedFilename()).toBe('Demo.mp4')
  expect(await download.failure()).toBeNull()
})

test('Watch Together is opt-in, rejects a malformed invite and keeps the current player', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.name))
  await serve(page, 'dist')
  await page.goto('/#/video/123')
  await expect(page.getByTitle('Twitch player')).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(1)
  await page.getByRole('button', { name: 'Watch together' }).click()
  await page.getByLabel('Invite code').fill('not-an-invite')
  await page.getByText('Join party').click()
  await expect(page.getByRole('alert')).toHaveText('Check the invite code.')
  await expect(page.getByText('Show this on Social')).toBeVisible()
  await page.getByText('Close', { exact: true }).click()
  await expect(page.getByTitle('Twitch player')).toHaveAttribute('src', /video=v123/)
  expect(errors).toEqual([])
})

test('a framed package includes the outer parent and offers a usable link without popups', async ({ page }) => {
  await serve(page, 'dist')
  await page.route('https://fkn.app/local-test', r => r.fulfill({ contentType: 'text/html',
    body: '<iframe width="920" height="680" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads" src="https://tally.test/#/video/123"></iframe>' }))
  await page.goto('https://fkn.app/local-test')
  const tenant = page.frameLocator('iframe').first()
  await expect(tenant.locator('header')).toHaveCSS('display', 'grid')
  await expect(tenant.getByTitle('Twitch player')).toHaveAttribute('src', /parent=tally.test&parent=fkn.app/)
  await tenant.getByRole('button', { name: 'Twitch link' }).click()
  await expect(tenant.getByLabel('Watch URL')).toHaveValue('https://www.twitch.tv/videos/123')
})
