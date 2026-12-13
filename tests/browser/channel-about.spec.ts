import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const image = 'https://panels.twitch.tv/panel-345-abcdef34-89ac-1234-9c52-123456789abc'
const details = {
  followers: { totalCount: 64_000 },
  channel: { socialMedias: [
    { title: 'My videos', url: 'https://youtube.com/c/lake?utm_source=channel' },
    { title: 'My pictures', url: 'https://www.instagram.com/lake/' },
    { title: 'Not a profile', url: 'https://www.twitch.tv/lake' },
  ] },
  panels: [
    { type: 'DEFAULT', title: 'Equipment', imageURL: image, description: '**Camera**: pocket\n**Light**: daylight' },
    { type: 'DEFAULT', title: 'Clips', imageURL: image + '1', linkURL: 'https://www.tiktok.com/@lake' },
    { type: 'DEFAULT', title: 'Schedule', description: 'Wednesday at 4pm' },
    { type: 'DEFAULT', title: 'Private offer', imageURL: image + '2', linkURL: 'https://example.test/store' },
  ],
}
const open = async (page: Page, read: (login: string) => unknown, { framed = false, description = true } = {}) => {
  await serve(page, 'dist')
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
  if (framed) {
    await page.route('https://fkn.app/about-test', route => route.fulfill({
      contentType: 'text/html', body: '<iframe width="900" height="560" sandbox="allow-same-origin allow-scripts allow-forms" src="https://tally.test/#/live/lake"></iframe>',
    }))
    await page.goto('https://fkn.app/about-test')
  } else await page.goto('/#/live/lake')
  const root = framed ? page.frameLocator('iframe').first() : page
  const about = root.locator('.channel-about')
  if (description) await expect(about).toContainText('Hello from lake')
  else await expect(about).toHaveCount(1)
  return { about, calls, images }
}

test('scrolling to About loads public followers, profile links and creator cards once, without moving playback', async ({ page }) => {
  await page.setViewportSize({ width: 1380, height: 580 })
  const { about, calls, images } = await open(page, login => ({ login, ...details }))
  const video = page.locator('.player video')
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
  await expect(about.getByRole('link')).toHaveCount(3)
  await expect(about.getByRole('link', { name: 'Clips' })).toHaveAttribute('href', 'https://www.tiktok.com/@lake')
  await expect(about.locator('strong').filter({ hasText: 'Camera' })).toBeVisible()
  await expect(about).toContainText('Wednesday at 4pm')
  await expect(about).not.toContainText('Private offer')
  await about.getByText('Wednesday at 4pm').scrollIntoViewIfNeeded()
  await expect.poll(() => images.slice().sort()).toEqual([image, image + '1'])
  for (const img of await about.locator('img').all()) {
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
  await expect(page.locator('.player video')).toHaveJSProperty('paused', false)
})

test('the framed app offers a selectable profile URL when popups and clipboard are unavailable', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  const { about } = await open(page, login => ({ login, ...details }), { framed: true })
  await about.scrollIntoViewIfNeeded()
  await about.getByRole('button', { name: 'Copy My videos link' }).click()
  await expect(about.getByLabel('Share link')).toHaveValue('https://www.youtube.com/c/lake')
  await expect(about.locator('a[target="_blank"]')).toHaveCount(0)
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

test('the current broadcast label does not erase public About cards, standalone art or the widget destination', async ({ page }) => {
  const { about } = await open(page, login => ({
    login, stream: { isMature: true }, followers: { totalCount: 1400 },
    panels: [
      { type: 'DEFAULT', description: 'Welcome to the channel!\n\n**Schedule**\nFridays', imageURL: image },
      { type: 'DEFAULT', imageURL: image + '2' },
      { type: 'DEFAULT', imageURL: image + '3', linkURL: 'https://example.org/gear' },
      { type: 'EXTENSION' },
      { type: 'DEFAULT', imageURL: image + '4', linkURL: 'http://www.twitter.com/lake' },
    ],
  }))
  await about.scrollIntoViewIfNeeded()
  await expect(about).toContainText('Welcome to the channel!')
  await expect(about.getByText('Schedule', { exact: true })).toBeVisible()
  await expect(about.locator('img')).toHaveCount(4)
  await expect(about.getByRole('link', { name: 'X', exact: true })).toHaveAttribute('href', 'https://x.com/lake')
  await expect(about.locator('a[href*="example.org"]')).toHaveCount(0)
  await expect(about.getByRole('link', { name: 'Interactive panels on Twitch' })).toHaveAttribute('href', 'https://www.twitch.tv/lake/about')
  await expect(about.locator('iframe, script')).toHaveCount(0)
})
