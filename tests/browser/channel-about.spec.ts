import { expect, test, type Page } from '@playwright/test'
import { choose, serve } from './fixture'

const image = 'https://panels.twitch.tv/panel-345-abcdef34-89ac-1234-9c52-123456789abc'
const extIcon = 'https://extensions-discovery-images.twitch.tv/bttsqjy6dnv05acplp5vy0mflgrh3z/2.1.2/logo1234'
const details = {
  followers: { totalCount: 64_000 },
  channel: {
    socialMedias: [
      { title: 'My videos', url: 'https://youtube.com/c/lake?utm_source=channel' },
      { title: 'My pictures', url: 'https://www.instagram.com/lake/' },
      { title: 'Short YouTube', url: 'https://tinyurl.com/lake' },
    ],
    selfInstalledExtensions: [{
      installation: {
        id: 'bttsqjy6dnv05acplp5vy0mflgrh3z:5.2.6:1',
        activationConfig: { slot: 'extension-panel-1', anchor: 'PANEL' },
        extension: {
          id: 'bttsqjy6dnv05acplp5vy0mflgrh3z:5.2.6',
          version: '5.2.6',
          name: 'Sound Alerts',
          authorName: 'soundalerts.com',
          summary: 'Play stream sound alerts.',
          iconURLs: { square100: extIcon, square24: null },
          views: { panel: { height: 420, viewerURL: 'https://bttsqjy6dnv05acplp5vy0mflgrh3z.ext-twitch.tv/index.html' } },
        },
      },
    }],
  },
  panels: [
    { type: 'DEFAULT', title: 'Equipment', imageURL: image, description: '**Camera**: pocket\n**Light**: daylight' },
    { type: 'DEFAULT', title: 'Clips', imageURL: image + '1', linkURL: 'https://www.tiktok.com/@lake' },
    { type: 'EXTENSION', id: '90', slotID: 'extension-panel-1' },
    { type: 'EXTENSION', id: '91', slotID: 'extension-panel-3' },
    { type: 'DEFAULT', title: 'Schedule', description: 'Wednesday at 4pm' },
    { type: 'DEFAULT', title: 'Shop', imageURL: image + '2', linkURL: 'https://example.test/store', description: '- [Merch](https://example.test/merch)' },
  ],
}
const open = async (page: Page, read: (login: string) => unknown, { description = true } = {}, media?: Promise<void>) => {
  await serve(page, 'dist')
  if (media) await page.route('**/fixture/tiles.m3u8', async route => { await media; await route.fallback() })
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'channelPage', true)
  })
  const calls: string[] = []
  const images: string[] = []
  await page.route('https://panels.twitch.tv/**', route => {
    const request = route.request()
    expect(request.headers().referer).toBeUndefined()
    images.push(request.url())
    return route.fulfill({ contentType: 'image/svg+xml', headers: { 'Access-Control-Allow-Origin': '*' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="74"><rect width="320" height="74" fill="navy"/></svg>' })
  })
  await page.route('https://extensions-discovery-images.twitch.tv/**', route =>
    route.fulfill({ contentType: 'image/svg+xml', headers: { 'Access-Control-Allow-Origin': '*' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="purple"/></svg>' }))
  await page.route('https://gql.twitch.tv/gql', async route => {
    const request = route.request()
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = JSON.parse(request.postData()!)
    const login = variables.login
    if (query.includes('TallyAbout')) {
      calls.push(login)
      expect(variables).toEqual({ login })
      expect(request.headers().cookie).toBeUndefined()
      expect(request.headers().authorization).toBeUndefined()
      const user = await read(login)
      return route.fulfill({ headers, json: { data: { user } } })
    }
    const user = { login, displayName: login, description: description ? 'Hello from ' + login : '', roles: { isPartner: true } }
    return route.fulfill({ headers, json: { data: { user } } })
  })
  await page.goto('/#/live/lake')
  const about = page.locator('.channel-about')
  if (description) await expect(about).toContainText('Hello from lake')
  else await expect(about).toHaveCount(1)
  return { about, calls, images }
}

test('About text stays legible over a bright or dark full-page ambient frame', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 980 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await choose(page, { ambient: { enabled: true, area: 'full-page', fill: 'vivid' } })
  const { about } = await open(page, login => ({ login, ...details }))
  const heading = about.locator('h2')
  const light = page.locator('.ambient-layer[data-lit]')
  await expect(light).toBeVisible()
  await page.locator('.main-video').evaluate((video: HTMLVideoElement) => video.pause())
  for (const theme of ['dark', 'light']) {
    await light.evaluate((canvas: HTMLCanvasElement, theme) => {
      document.documentElement.dataset.theme = theme
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = theme === 'dark' ? 'white' : 'black'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }, theme)
    const box = (await heading.boundingBox())!
    const sample = await page.screenshot({ clip: { x: box.x + box.width - 12, y: box.y + 8, width: 4, height: 4 } })
    const ratio = await heading.evaluate(async (node, png) => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + png
      await image.decode()
      const ctx = document.createElement('canvas').getContext('2d')!
      const luminance = () => Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)).reduce((sum, byte, i) => {
        const c = byte / 255
        return sum + [0.2126, 0.7152, 0.0722][i]! * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
      }, 0)
      ctx.drawImage(image, 0, 0)
      const background = luminance()
      ctx.fillStyle = getComputedStyle(node).color
      ctx.fillRect(0, 0, 1, 1)
      const text = luminance()
      return (Math.max(text, background) + .05) / (Math.min(text, background) + .05)
    }, sample.toString('base64'))
    expect.soft(ratio, theme).toBeGreaterThanOrEqual(4.5)
  }
})

test('About loads when a busy page hands over an old report of its place together with the new one', async ({ page }) => {
  await page.setViewportSize({ width: 1380, height: 580 })
  await page.addInitScript(() => {
    const before = { isIntersecting: false, intersectionRatio: 0 } as IntersectionObserverEntry
    window.IntersectionObserver = class extends IntersectionObserver {
      constructor(report: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super((entries, self) => report([before, ...entries], self), options)
      }
    }
  })
  const { about } = await open(page, login => ({ login, ...details }))
  await about.scrollIntoViewIfNeeded()
  await expect(about).toContainText('64K followers')
})

test('scrolling to About loads complete panels, markdown links and extension cards without upfront iframes', async ({ page }) => {
  await page.setViewportSize({ width: 1380, height: 580 })
  const { about, calls, images } = await open(page, login => ({ login, ...details }))
  const video = page.locator('.main-video')
  await expect(video).toHaveJSProperty('paused', false)
  const mounted = await video.elementHandle()
  expect(calls).toEqual([])
  await about.scrollIntoViewIfNeeded()
  await expect(about).toContainText('64K followers', { timeout: 2500 })
  await expect(about.getByRole('heading', { name: /About lake/ }).getByRole('img', { name: 'Verified' })).toBeVisible()
  const link = about.getByRole('link', { name: 'My videos' })
  await expect(link).toHaveAttribute('href', 'https://www.youtube.com/c/lake')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', /noopener noreferrer/)
  await expect(about.getByRole('link', { name: 'Short YouTube' })).toHaveAttribute('href', 'https://tinyurl.com/lake')
  await expect(about.getByRole('link', { name: 'Shop' })).toHaveAttribute('href', 'https://example.test/store')
  await expect(about.getByRole('link', { name: 'Merch' })).toHaveAttribute('href', 'https://example.test/merch')
  await expect(about.locator('strong').filter({ hasText: 'Camera' })).toBeVisible()
  await expect(about).toContainText('Wednesday at 4pm')
  await expect(about.getByRole('heading', { name: 'Sound Alerts' })).toBeVisible()
  await expect(about.locator('iframe')).toHaveCount(0)
  await about.getByText('Wednesday at 4pm').scrollIntoViewIfNeeded()
  await expect.poll(() => images.slice().sort()).toEqual([image, image + '1', image + '2'])
  for (const img of await about.locator('.creator-panel > img, .creator-panel > a > img').all()) {
    await expect(img).toHaveAttribute('loading', 'lazy')
    await expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
    await expect.poll(() => img.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(320)
  }
  for (const width of [280, 390, 820, 1024, 1440]) {
    await page.setViewportSize({ width, height: 760 })
    await expect.poll(() => about.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  expect(calls).toEqual(['lake'])
  expect(await mounted?.evaluate(el => el.isConnected)).toBe(true)
})

test('About fills columns in creator order, keeps icons small and packs each column independently', async ({ page }) => {
  await page.setViewportSize({ width: 1720, height: 900 })
  const { about } = await open(page, login => ({ login, ...details }))
  await about.scrollIntoViewIfNeeded()
  const cards = about.locator('.creator-panel')
  await expect(cards).toHaveCount(5)
  const icon = about.locator('.extension-panel-icon')
  await expect(icon).toHaveCSS('width', '32px', { timeout: 1200 })
  await expect(icon).toHaveCSS('height', '32px')
  const positions = () => cards.evaluateAll(els => els.map(el => {
    const { x, y, bottom } = el.getBoundingClientRect()
    return { x: Math.round(x), y: Math.round(y), bottom: Math.round(bottom) }
  }))
  await expect.poll(async () => {
    const [a, b, c, d, e] = await positions()
    return a!.x < b!.x && b!.x < c!.x && a!.y === b!.y && b!.y === c!.y &&
      a!.x === d!.x && b!.x === e!.x && Math.abs(d!.y - a!.bottom - 20) < 2 && Math.abs(e!.y - b!.bottom - 20) < 2
  }, { timeout: 1600 }).toBe(true)
  await page.setViewportSize({ width: 390, height: 820 })
  await expect.poll(async () => {
    const boxes = await positions()
    return boxes.every((box, index) => box.x === boxes[0]!.x && (!index || box.y > boxes[index - 1]!.bottom))
  }).toBe(true)
  await expect(about.locator('iframe')).toHaveCount(0)
})

test('loading an extension widget attaches a Twitch frame on demand and cleans it up on close', async ({ page }) => {
  const { about } = await open(page, login => ({ login, ...details }))
  await about.scrollIntoViewIfNeeded()
  await expect(about.getByRole('heading', { name: 'Sound Alerts' })).toBeVisible()
  await expect(about.locator('iframe')).toHaveCount(0)
  await about.getByRole('button', { name: 'Load widget' }).click()
  await expect(about.locator('iframe[title="Twitch extension: Sound Alerts"]')).toBeVisible()
  await expect(about.locator('.extension-panel-frame')).toHaveAttribute('data-ready', 'true')
  await expect(about.frameLocator('iframe').frameLocator('iframe').getByText('Sound list')).toBeVisible()
  const frame = about.locator('.extension-panel-frame')
  await expect(frame).toHaveCSS('width', '320px', { timeout: 1200 })
  await expect(frame).toHaveCSS('height', '420px')
  const original = await frame.elementHandle()
  await page.setViewportSize({ width: 390, height: 820 })
  await expect.poll(() => frame.evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(280)
  expect(await original?.evaluate(el => el.isConnected)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'extVisits'))).toEqual(['https://www.twitch.tv/lake/about?no-mobile-redirect=true'])
  await about.getByRole('button', { name: 'Close Sound Alerts' }).click()
  await expect(about.locator('iframe')).toHaveCount(0)
})

test('a declined widget leaves a usable card and only retries on request', async ({ page }) => {
  const { about } = await open(page, login => ({ ...details, login }))
  await page.evaluate(() => Reflect.set(window, 'extCase', 'denied'))
  await about.scrollIntoViewIfNeeded()
  await about.getByRole('button', { name: 'Load widget' }).click()
  await expect(about.getByRole('status')).toHaveText('Permission declined to load this extension.')
  await expect(about.locator('iframe')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'extVisits'))).toBeUndefined()
  await page.evaluate(() => Reflect.deleteProperty(window, 'extCase'))
  await about.getByRole('button', { name: 'Retry' }).click()
  await expect(about.locator('.extension-panel-frame')).toHaveAttribute('data-ready', 'true')
  await page.evaluate(() => { location.hash = '#/live/river' })
  await expect(page.locator('.extension-panel-frame')).toHaveCount(0)
})

const widgetHosts = 'network www.twitch.tv supervisor.ext-twitch.tv bttsqjy6dnv05acplp5vy0mflgrh3z.ext-twitch.tv'
for (const [name, bridge, asks] of [
  ['asks for the hosts of a guest’s widget and keeps the card usable after a refusal', 'current', [widgetHosts, widgetHosts, 'evaluation www.twitch.tv']],
  ['loads a guest’s widget through FKN’s cloud when its own frames cannot read Twitch', 'older', undefined],
] as const) test('FKN Desktop ' + name, async ({ page }) => {
  const { about } = await open(page, login => ({ ...details, login }))
  await page.evaluate(value => Object.assign(window, { desktopBridge: value, networkCase: 'closed' }), bridge)
  await about.scrollIntoViewIfNeeded()
  await about.getByRole('button', { name: 'Load widget' }).click()
  if (asks) {
    await expect(about.getByRole('status')).toHaveText('Permission declined to load this extension. If FKN Desktop no longer asks, restart it.')
    await expect(about.locator('iframe')).toHaveCount(0)
    expect(await page.evaluate(() => Reflect.get(window, 'extVisits'))).toBeUndefined()
    await page.evaluate(() => Reflect.deleteProperty(window, 'networkCase'))
    await about.getByRole('button', { name: 'Retry' }).click()
  }
  await expect(about.locator('.extension-panel-frame')).toHaveAttribute('data-ready', 'true')
  await expect(about.frameLocator('iframe').frameLocator('iframe').getByText('Sound list')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'questions'))).toEqual(asks)
})

test('extension 0.1.82+ asks a guest only for evaluation on www.twitch.tv when loading a widget', async ({ page }) => {
  const { about } = await open(page, login => ({ ...details, login }))
  await page.evaluate(() => Object.assign(window, { signedOutExtension: true, extCase: 'denied' }))
  await about.scrollIntoViewIfNeeded()
  await about.getByRole('button', { name: 'Load widget' }).click()
  await expect(about.getByRole('status')).toHaveText('Permission declined to load this extension. If FKN Extension no longer asks, clear the refusal in its toolbar popup.')
  await expect(about.locator('iframe')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'extVisits'))).toBeUndefined()
  await page.evaluate(() => Reflect.deleteProperty(window, 'extCase'))
  await about.getByRole('button', { name: 'Retry' }).click()
  await expect(about.locator('.extension-panel-frame')).toHaveAttribute('data-ready', 'true')
  await expect(about.frameLocator('iframe').frameLocator('iframe').getByText('Sound list')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'questions'))).toBeUndefined()
  expect(await page.evaluate(() => Reflect.get(window, 'frameAsks'))).toEqual(['evaluation', 'evaluation'])
})

test('a channel change ignores late panels and a missing profile keeps the original description', async ({ page }) => {
  const old = Promise.withResolvers<unknown>()
  const { about, calls } = await open(page, login => login === 'lake' ? old.promise : null)
  try {
    await about.scrollIntoViewIfNeeded()
    await expect.poll(() => calls.slice()).toEqual(['lake'])
    await page.evaluate(() => { location.hash = '#/live/river' })
    await expect(about).toContainText('Hello from river')
    await about.scrollIntoViewIfNeeded()
    await expect.poll(() => calls.slice()).toEqual(['lake', 'river'])
  } finally { old.resolve({ login: 'lake', ...details }) }
  await expect(about).not.toContainText('Hello from lake')
  await expect(about.getByRole('link')).toHaveCount(0)
  await expect(about).toContainText('Hello from river')
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
})

test('panel links to channels, videos, clips and Drops open in Tally', async ({ page }) => {
  const { about } = await open(page, login => ({ login, followers: { totalCount: 1 }, panels: [{
    type: 'DEFAULT', title: 'A friend', imageURL: image, linkURL: 'http://twitch.tv/River?tt_medium=panel',
    description: '[Best clip](https://www.twitch.tv/river/clip/Demo) [Last show](https://www.twitch.tv/videos/400?t=1h) ' +
      '[Campaigns](https://www.twitch.tv/drops/campaigns?dropID=river&dropID=lake) [Inventory](https://www.twitch.tv/drops/inventory) [Subscribe](https://www.twitch.tv/subs/river)',
  }] }))
  await about.scrollIntoViewIfNeeded()
  await expect(about.getByRole('link', { name: 'Best clip' })).toHaveAttribute('href', '#/clip/Demo')
  await expect(about.getByRole('link', { name: 'Last show' })).toHaveAttribute('href', '#/video/400?t=3600s')
  await expect(about.getByRole('link', { name: 'Campaigns' })).toHaveAttribute('href', '#/drops/campaigns')
  await expect(about.getByRole('link', { name: 'Inventory' })).toHaveAttribute('href', '#/drops/inventory')
  await expect(about.getByRole('link', { name: 'Subscribe' })).toHaveAttribute('href', 'https://www.twitch.tv/subs/river')
  await about.getByRole('link', { name: 'A friend' }).click()
  await expect(about).toContainText('Hello from river')
  expect(page.context().pages()).toHaveLength(1)
})

test('without an initial bio the creator can still have followers and panels', async ({ page }) => {
  const { about, images } = await open(page, login => ({ login, followers: { totalCount: 1 }, panels: [{
    type: 'DEFAULT', imageURL: image + '?extra=1', title: 'Gallery', linkURL: 'https://www.instagram.com/lake',
  }] }), { description: false })
  await about.scrollIntoViewIfNeeded()
  await expect(about).toContainText('1 follower')
  await expect(about).not.toContainText('1 followers')
  await expect(about.getByRole('link', { name: 'Gallery' })).toHaveAttribute('href', 'https://www.instagram.com/lake')
  expect(images).toEqual([])
})

test('the current broadcast label keeps standalone art and whitespace descriptions', async ({ page }) => {
  const { about } = await open(page, login => ({
    login, stream: { isMature: true }, followers: { totalCount: 1400 },
    panels: [
      { type: 'DEFAULT', description: 'Welcome to the channel!\n\n**Schedule**\nFridays', imageURL: image },
      { type: 'DEFAULT', imageURL: image + '2', description: '\n' },
      { type: 'DEFAULT', imageURL: image + '3', linkURL: 'https://example.org/gear' },
      { type: 'DEFAULT', imageURL: image + '4', linkURL: 'http://www.twitter.com/lake' },
    ],
  }))
  await about.scrollIntoViewIfNeeded()
  await expect(about).toContainText('Welcome to the channel!')
  await expect(about.getByText('Schedule', { exact: true })).toBeVisible()
  await expect(about.locator('img')).toHaveCount(4)
  await expect(about.getByRole('link', { name: 'X', exact: true })).toHaveAttribute('href', 'https://x.com/lake')
  await expect(about.locator('a[href="https://example.org/gear"]')).toHaveCount(1)
})

test('an empty About result cannot move Recent broadcasts out from under a press', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  const answer = Promise.withResolvers<null>()
  const { about, calls } = await open(page, () => answer.promise, { description: false })
  await expect(page.locator('.stream-index')).toBeVisible()
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
  await expect.poll(() => calls.length).toBe(1)
  const control = page.getByRole('button', { name: 'Recent broadcasts', exact: true })
  const before = (await control.boundingBox())!
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
  await page.mouse.down()
  answer.resolve(null)
  await expect(about).toHaveCount(0)
  const after = (await control.boundingBox())!
  await page.mouse.up()
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1)
  await expect(control).toHaveAttribute('aria-pressed', 'true')
})

test('the first decoded frame does not push the shelf and About marker down', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  const wait = Promise.withResolvers<void>()
  const { about } = await open(page, login => ({ login, followers: { totalCount: 1 } }), { description: false }, wait.promise)
  const control = page.getByRole('button', { name: 'Recent broadcasts', exact: true })
  await expect(control).toBeVisible()
  const position = () => control.evaluate(node => Math.round(node.getBoundingClientRect().top + scrollY))
  await page.evaluate(() => document.fonts.ready.then(() => true))
  const before = await position()
  await expect(page.locator('.save-moment')).toHaveCount(0)
  wait.resolve()
  await expect(page.getByRole('button', { name: 'Save this moment', exact: true })).toBeVisible()
  expect(Math.abs(await position() - before)).toBeLessThanOrEqual(1)
  await about.scrollIntoViewIfNeeded()
  await expect(about).toContainText('1 follower')
})
