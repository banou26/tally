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
          body: `<!doctype html><html><head><style>body{color:#15181c;background:#f3f4f6;font-size:15px}</style></head>
            <body><script type="module" src="/${main}"></script></body></html>` })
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

test('the shipped FKN client loads in a browser without starting sign-in', async ({ page }) => {
  await serve(page, 'dist')
  const loaded = page.waitForResponse(/\/assets\/platform-[\w-]+\.js$/, { timeout: 5000 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in' }).focus()
  const url = (await loaded).url()
  expect(await page.evaluate(async entry => typeof (await import(entry)).default.attachFrame, url)).toBe('function')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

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

const fakeTwitch = (page: Page) => page.route('https://tally.test/assets/platform-*.js', r => r.fulfill({
  path: resolve('tests/browser/twitch-frames.mjs'), contentType: 'text/javascript',
}))

const signIn = async (page: Page, name = 'Sign in') => {
  await page.getByRole('button', { name, exact: true }).click()
  await page.frameLocator('iframe[title="Twitch sign-in"]').getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible()
  await expect(page.getByTitle('Twitch sign-in', { exact: true })).toHaveCount(0)
}

const visits = (page: Page) => page.evaluate(() => Reflect.get(window, 'twitchVisits'))

test('sign in reuses a Twitch account already active in the browser without asking to log in again', async ({ page }) => {
  await serve(page)
  await fakeTwitch(page)
  await page.goto('/#/live/twitchdev')
  await page.evaluate(() => Reflect.set(window, 'fixtureReturning', true))
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible()
  expect(await visits(page)).toEqual([['https://www.twitch.tv/directory', 'native']])
  await expect(page.getByTitle('Twitch sign-in', { exact: true })).toHaveCount(0)
  await expect(page.locator('iframe.catalog-source')).toHaveCount(0)
})

test('the framed package opens Twitch inline and keeps its controls legible over shell styles', async ({ page }) => {
  await serve(page, 'dist')
  await fakeTwitch(page)
  await page.route('https://fkn.app/local-test', r => r.fulfill({ contentType: 'text/html',
    body: '<iframe width="940" height="690" sandbox="allow-scripts allow-same-origin allow-forms allow-modals" src="https://tally.test/"></iframe>' }))
  await page.goto('https://fkn.app/local-test')
  const tenant = page.frameLocator('iframe').first()
  const start = tenant.getByRole('button', { name: 'Sign in', exact: true })
  await start.focus()
  await start.click()
  const close = tenant.getByRole('button', { name: 'Close sign-in' })
  await expect(close).toHaveCSS('color', 'rgb(239, 239, 241)')
  await expect(tenant.locator('body')).toHaveCSS('background-color', 'rgb(14, 14, 16)')
  await expect(tenant.locator('header')).toHaveCSS('font-size', '14px')
  await expect(close).toBeInViewport()
  await tenant.frameLocator('iframe[title="Twitch sign-in"]').getByText('Continue').click()
  await expect(tenant.locator('.tiles')).toContainText('TwitchDev')
  await tenant.getByRole('button', { name: 'Disconnect' }).click()
  await expect(start).toBeVisible()
  expect(page.context().pages()).toHaveLength(1)
})

test('sign in, browse follows, search, disconnect and keep watching without an app ID', async ({ page }) => {
  await serve(page)
  await fakeTwitch(page)
  const requests: string[] = []
  page.on('request', req => {
    if (['api.twitch.tv', 'id.twitch.tv'].includes(new URL(req.url()).host) || req.headers().authorization) requests.push(req.method())
  })
  await page.goto('/')
  await signIn(page)
  await expect(page.locator('.tiles')).toContainText('TwitchDev')
  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page.locator('.tiles')).toContainText('Following Dev')
  await page.getByLabel('Find channels').fill('dev')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.getByText('Found', { exact: true }).click()
  await page.getByRole('button', { name: 'Recent broadcasts' }).click()
  await expect(page.getByText('Last broadcast')).toBeVisible()
  expect(await visits(page)).toEqual(['/directory', '/login', '/directory/all', '/directory/following/live', '/search?term=dev&type=channels',
    '/twitchdev/videos?filter=archives&sort=time'].map(path => ['https://www.twitch.tv' + path, 'native']))
  const player = await page.getByTitle('Twitch player').elementHandle()
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByText('Last broadcast')).toHaveCount(0)
  await expect(page.getByText('Following Dev')).toHaveCount(0)
  expect(await player?.evaluate(node => node.isConnected)).toBe(true)
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
  expect(requests).toEqual([])
})

test('cancelling inline sign-in closes the frame, and denial requires a new click', async ({ page }) => {
  await serve(page)
  await fakeTwitch(page)
  await page.goto('/')
  const start = page.getByRole('button', { name: 'Sign in', exact: true })
  await start.click()
  await expect(page.getByTitle('Twitch sign-in', { exact: true })).toBeVisible()
  await expect(page.getByText('Twitch client ID')).toHaveCount(0)
  await page.getByRole('button', { name: 'Close sign-in' }).click()
  await expect(page.getByTitle('Twitch sign-in', { exact: true })).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window, 'fixtureDenied', true))
  await start.click()
  await expect(page.getByRole('alert')).toContainText('Couldn’t open Twitch')
  await expect(start).toBeVisible()
  expect(await visits(page)).toHaveLength(2)
})

test('missing extension offers FKN setup on demand, without opening a cloud document', async ({ page }) => {
  await serve(page)
  await fakeTwitch(page)
  await page.goto('/')
  await page.evaluate(() => Reflect.set(window, 'extensionMissing', true))
  expect(await page.evaluate(() => Reflect.get(window, 'installRequested'))).toBeUndefined()
  const start = page.getByRole('button', { name: 'Sign in', exact: true })
  await start.click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'installRequested'))).toBe(true)
  await expect(start).toBeVisible()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await visits(page)).toBeUndefined()
  await page.evaluate(() => Reflect.set(window, 'extensionMissing', false))
  await signIn(page)
  await expect(page.locator('.tiles')).toContainText('TwitchDev')
})

test('a reload rechecks Twitch before resuming and disconnect forgets that choice', async ({ page }) => {
  await serve(page)
  await fakeTwitch(page)
  await page.goto('/#/live/twitchdev')
  await signIn(page)
  expect(await page.evaluate(() => [Object.keys(localStorage), { ...sessionStorage }])).toEqual([[], { 'tally.reconnect': '1' }])
  await page.addInitScript(() => Reflect.set(window, 'fixtureReturning', true))
  await page.reload()
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible()
  expect(await visits(page)).toEqual([['https://www.twitch.tv/directory', 'native']])
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await expect(page.getByTitle('Twitch player')).toBeVisible()
  expect(await visits(page)).toBeUndefined()
})

test('a stale reconnect flag cannot sign in a guest or open a login dialog on load', async ({ page }) => {
  await serve(page)
  await fakeTwitch(page)
  await page.goto('/')
  await page.evaluate(() => sessionStorage.setItem('tally.reconnect', '1'))
  await page.reload()
  await expect.poll(() => page.evaluate(() => sessionStorage.length)).toBe(0)
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await visits(page)).toEqual([['https://www.twitch.tv/directory', 'native']])
})

test('native sign-in keeps all pages on that session, then expires on a Twitch login screen', async ({ page }) => {
  await serve(page, 'dist')
  await fakeTwitch(page)
  await page.goto('/')
  await signIn(page)
  await expect(page.locator('.tiles')).toContainText('TwitchDev')
  await page.evaluate(() => Reflect.set(window, 'expired', true))
  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await expect(page.getByTitle('Twitch directory')).toHaveCount(0)
  expect((await visits(page)).map((row: string[]) => row[1])).toEqual(['native', 'native', 'native', 'native'])
})

test('declining card access leaves the directory unopened until the viewer retries', async ({ page }) => {
  await serve(page)
  await fakeTwitch(page)
  await page.goto('/')
  await page.evaluate(() => Reflect.set(window, 'denyDirectory', true))
  await signIn(page)
  await expect(page.getByText('Twitch access declined.', { exact: false })).toBeVisible()
  await expect(page.getByTitle('Twitch directory')).toHaveCount(0)
  expect(await visits(page)).toHaveLength(2)
  await page.evaluate(() => Reflect.set(window, 'denyDirectory', false))
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.locator('.tiles')).toContainText('TwitchDev')
  expect(await visits(page)).toHaveLength(3)
})

test('disconnect discards a pending directory request', async ({ page }) => {
  await serve(page)
  await fakeTwitch(page)
  await page.goto('/')
  await page.evaluate(() => Reflect.set(window, 'stalled', true))
  await signIn(page)
  await expect(page.getByTitle('Twitch directory')).toHaveCount(1)
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByTitle('Twitch directory')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Channels to explore' })).toBeVisible()
})

test('chat renders emotes, honors moderation, and switches to anonymous mode', async ({ page }) => {
  await serve(page)
  await fakeTwitch(page)
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async (draft: string) => Reflect.set(window, 'copied', draft) },
  }))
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
      if (/^(PRIVMSG|PASS)/.test(line)) sent.push(line)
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
  await signIn(page, 'Sign in to chat')
  const input = page.getByLabel('Message', { exact: true })
  await page.getByRole('button', { name: 'Choose emote' }).click()
  await expect(page.getByLabel('Search emotes')).toBeFocused()
  await page.getByRole('button', { name: 'Friendly' }).click()
  await expect(input).toHaveValue('Friendly ')
  await input.fill('Fri')
  push!(':tmi.twitch.tv RECONNECT')
  await expect(page.getByText('Connecting…')).toBeVisible()
  await expect(input).toBeFocused()
  await expect(page.getByText('Connecting…')).toHaveCount(0)
  await expect(input).toHaveValue('Fri')
  await input.press('Tab')
  await expect(input).toHaveValue('Friendly ')
  await page.getByRole('button', { name: 'Copy and open Twitch chat' }).click()
  expect(await page.evaluate(() => Reflect.get(window, 'copied'))).toBe('Friendly ')
  const twitch = page.frameLocator('iframe[title="Twitch chat"]')
  await expect(twitch.getByLabel('Chat on Twitch')).toBeVisible()
  expect((await visits(page)).at(-1)).toEqual(['https://www.twitch.tv/popout/twitchdev/chat?popout=', 'native'])
  expect(sent).toEqual([])
  await page.getByRole('button', { name: 'Tally', exact: true }).click()
  await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
  await expect(input).toHaveValue('Friendly ')
  await settings.click()
  await page.getByLabel('Anonymous chat').check()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(input).toHaveCount(0)
  await expect(page.locator('aside .guest')).toHaveText('Anonymous chat')
})

test('open a selected recording with live chat and use Twitch clip controls in the same session', async ({ page }) => {
  await serve(page)
  await fakeTwitch(page)
  await page.goto('/#/live/twitchdev')
  await signIn(page)
  await page.getByRole('button', { name: 'Recent broadcasts' }).click()
  await page.getByText('Watch with live chat').click()
  await expect(page.getByTitle('Twitch player')).toHaveAttribute('src', /video=v400/)
  await page.getByText('Last 30 seconds').click()
  await expect(page.getByTitle('Twitch player')).toHaveAttribute('src', /video=v400&time=6095s/)
  await expect(page.getByRole('log')).toBeVisible()
  await page.getByText('Return to live').click()
  await expect(page.getByTitle('Twitch player')).toHaveAttribute('src', /channel=twitchdev/)
  await page.getByRole('button', { name: 'Clips' }).click()
  await page.getByText('A moment').click()
  await page.getByRole('button', { name: 'Clip options' }).click()
  await expect(page.frameLocator('iframe[title="Twitch clip"]').getByText('Share clip')).toBeVisible()
  expect((await visits(page)).at(-1)).toEqual(['https://clips.twitch.tv/Demo', 'native'])
  await page.getByRole('button', { name: 'Close clip options' }).click()
  await expect(page.getByTitle('Twitch clip')).toHaveCount(0)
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
