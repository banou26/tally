import { expect, test } from '@playwright/test'
import { choose, serve } from './fixture'

const cdn = 'https://static-cdn.jtvnw.net/'

test('VOD pages load rich metadata, sync chat replay with seeks, and jump on timestamp click', async ({ page }) => {
  await serve(page, 'dist')
  const offsetQueries: number[] = []
  await choose(page, { chat: { stripes: true, reverse: true }, ambient: { enabled: true, area: 'full-page' } })
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'mediaPage', true)
  })
  await page.route(cdn + '**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36"/>',
  }))
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = request.postDataJSON()
    if (query.includes('query TallyVideo(')) {
      expect(query).not.toContain('isMature')
      return route.fulfill({
        headers,
        json: {
          data: {
            video: {
              id: '123',
              title: 'Watercolor Afternoon',
              lengthSeconds: 24,
              viewCount: 12400,
              publishedAt: '2026-01-10T12:00:00Z',
              game: { displayName: 'Art', slug: 'art' },
              owner: {
                id: '9001',
                login: 'studio',
                displayName: 'Studio',
                profileImageURL: cdn + 'avatar.jpg',
                primaryColorHex: '0a9e80',
                roles: { isPartner: true },
                broadcastBadges: [{ setID: 'subscriber', version: '1', title: 'Studio sub', imageURL: cdn + 'badges/v1/abc/2' }],
              },
            },
            badges: [],
          },
        },
      })
    }
    if (query.includes('query TallyVideoComments')) {
      expect(query).not.toContain('after:')
      offsetQueries.push(variables.offset)
      const edges = variables.offset <= 1 ? [
        {
          node: {
            id: 'm1',
            contentOffsetSeconds: 1,
            commenter: { id: '2', login: 'alice', displayName: 'Alice' },
            message: {
              userColor: '#9147ff',
              userBadges: [{ setID: 'subscriber', version: '1' }],
              fragments: [{ text: 'Opening wave ', emote: null }, { text: 'Kappa', emote: { emoteID: '25' } }],
            },
          },
        },
        {
          node: {
            id: 'm2',
            contentOffsetSeconds: 8,
            commenter: { id: '3', login: 'bob', displayName: 'Bob' },
            message: {
              userColor: '#00a403',
              userBadges: [],
              fragments: [{ text: 'Midway brushstroke', emote: null }],
            },
          },
        },
      ] : []
      return route.fulfill({ headers, json: { data: { video: { comments: { edges } } } } })
    }
    return route.fulfill({ headers, json: { data: {} } })
  })

  await page.goto('/#/video/123')
  const info = page.locator('.channel-info')
  await expect(info).toContainText('Watercolor Afternoon')
  await expect(info).toContainText('12.4K views')
  await expect(info).toContainText('Art')
  await expect(info.getByRole('link', { name: 'Studio', exact: true })).toHaveAttribute('href', '#/channel/studio')

  const video = page.locator('.main-video')
  await expect(video).toHaveJSProperty('paused', false)
  await expect(page.getByRole('button', { name: 'Chapters' })).toHaveCount(0)
  await expect(page.locator('.chapter-break')).toHaveCount(0)

  const replay = page.getByRole('complementary', { name: 'Chat replay' })
  const resize = replay.getByRole('separator', { name: 'Resize chat' })
  const replayWidth = async () => Math.round((await replay.boundingBox())!.width)
  const initialWidth = await replayWidth()
  await resize.press('ArrowLeft')
  await expect.poll(replayWidth).toBe(initialWidth + 10)
  await expect(replay).toContainText('Opening wave')
  await expect(replay).not.toContainText('Midway brushstroke')
  await expect(replay.getByAltText('Kappa')).toBeVisible()
  await expect(replay.getByAltText('Studio sub')).toBeVisible()
  await replay.getByRole('button', { name: 'Recent chatters' }).click()
  const people = replay.getByRole('dialog', { name: 'Recent chatters' })
  await expect(people.getByRole('region', { name: 'Subscribers' }).getByRole('listitem')).toHaveText('Alice')
  await expect(people.getByRole('button', { name: 'Bob' })).toHaveCount(0)
  await people.getByRole('button', { name: 'Close' }).click()
  // Closing the list can leave the pointer over a row and mask its stripe.
  await page.mouse.move(0, 0)
  expect(offsetQueries[0]).toBe(0)
  const opening = replay.locator('.normal').filter({ hasText: 'Opening wave' })
  const initialColor = await opening.evaluate(el => getComputedStyle(el).backgroundColor)

  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 9 })
  await expect(replay).toContainText('Midway brushstroke')
  const latest = replay.locator('.normal').first()
  await expect(latest).toContainText('Midway brushstroke')
  expect(await latest.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(initialColor)
  expect(await opening.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(initialColor)

  const glow = page.locator('.ambient-layer')
  await expect(glow).toBeVisible()
  await glow.evaluate(layer => {
    const observer = new MutationObserver(changes => {
      if (changes.some(change => change.oldValue != null && !layer.hasAttribute('data-lit'))) Reflect.set(window, 'lostLight', true)
    })
    observer.observe(layer, { attributes: true, attributeFilter: ['data-lit'], attributeOldValue: true })
    Reflect.set(window, 'stopLightCheck', () => observer.disconnect())
  })
  await replay.getByRole('button', { name: '0:01' }).click()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.currentTime < 3)).toBe(true)
  await expect(glow).toBeVisible()
  expect(await page.evaluate(() => {
    Reflect.get(window, 'stopLightCheck')()
    return Reflect.has(window, 'lostLight')
  })).toBe(false)
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 9 })
  await expect(replay).toContainText('Midway brushstroke')
  const full = await page.evaluate(() => document.fullscreenEnabled)
  const original = await replay.getByRole('log').elementHandle()
  if (full) {
    await video.hover()
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click()
    await page.getByRole('button', { name: 'Show fullscreen chat' }).click()
    await expect(page.locator('.player').getByRole('complementary', { name: 'Chat replay' })).toContainText('Midway brushstroke')
    await resize.press('ArrowLeft')
    await expect.poll(replayWidth).toBe(initialWidth + 20)
    await expect.poll(() => video.evaluate(node => {
      const picture = node.getBoundingClientRect()
      const chat = document.fullscreenElement!.querySelector('aside.chat')!.getBoundingClientRect()
      return Math.max(Math.abs(picture.left), Math.abs(picture.right - chat.left), Math.abs(chat.right - innerWidth))
    })).toBeLessThan(2)
  }
  await replay.getByRole('button', { name: '0:01' }).click()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(3)
  await expect(replay).not.toContainText('Midway brushstroke')
  if (full) {
    await page.getByRole('button', { name: 'Exit fullscreen' }).click()
    await expect(page.locator('.watch > aside.chat')).toBeVisible()
    expect(await original!.evaluate(item => item.isConnected)).toBe(true)
  }
})

test('replay over-screen messages follow playback, skip history and reappear only on replay', async ({ page, browserName }) => {
  await serve(page, 'dist')
  await choose(page, { overScreen: { enabled: true, textAnimation: 'none' } })
  await page.addInitScript(() => { Object.assign(window, { mediaPage: true, catalogPage: true }) })
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = route.request().postDataJSON()
    if (!query.includes('query TallyVideoComments')) return route.fulfill({ headers, json: { data: {} } })
    const edges = variables.offset === 0 ? [1, 4, 10, 18].map(time => ({ node: {
      id: String(time), contentOffsetSeconds: time, commenter: { displayName: 'Hazel', login: 'hazel' },
      message: { fragments: [{ text: 'At second ' + time }], userBadges: [{ setID: 'vip', version: '1' }] },
    } })) : []
    return route.fulfill({ headers, json: { data: { video: { comments: { edges } } } } })
  })
  await page.goto('/#/video/123')
  const log = page.getByRole('log')
  const video = page.locator('.main-video')
  const lines = page.locator('.player .screen-message')
  await expect(log).toContainText('At second 1')
  await video.evaluate((node: HTMLVideoElement) => { node.currentTime = 12 })
  await expect(log).toContainText('At second 10')
  await expect(log).not.toContainText('At second 18')
  await expect(lines).toHaveCount(0)
  await video.evaluate((node: HTMLVideoElement) => { node.currentTime = 3.25 })
  await expect(lines).toHaveCount(1)
  await expect(lines).toContainText('At second 4')
  await expect(lines.locator('.chat-badge')).toHaveAttribute('aria-label', 'VIP')
  await expect(lines.locator('.avatar')).toHaveCount(0)
  await page.locator('.player').press('i')
  await expect(page.locator('.watch.mini')).toBeVisible()
  await expect(log).toBeHidden()
  await video.evaluate((node: HTMLVideoElement) => { node.currentTime = 2 })
  await expect(lines).toHaveCount(0)
  await expect(lines).toContainText('At second 4')
  await page.getByRole('button', { name: 'Return to video' }).click()
  await expect(log).toBeVisible()
  await expect(lines).toHaveCount(1)
  if (browserName === 'chromium') {
    await video.hover()
    await page.getByRole('button', { name: 'Picture in picture', exact: true }).click()
    await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.className)).toBe('pip-mirror')
    expect(page.context().pages()).toHaveLength(1)
    await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 9.25 })
    await expect(page.locator('.screen-message')).toContainText('At second 10')
    await expect(page.locator('.screen-message')).not.toContainText('At second 18')
    await page.getByRole('button', { name: 'Return video to tab' }).click()
    await expect.poll(() => page.evaluate(() => document.pictureInPictureElement)).toBeNull()
    await expect(video).toHaveJSProperty('paused', false)
  }
})

test('clip pages display curator and broadcaster metadata', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'mediaPage', true)
  })
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query } = route.request().postDataJSON()
    if (query.includes('query TallyClip')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            clip: {
              slug: 'Example',
              title: 'Perfect brush line',
              viewCount: 540,
              createdAt: '2026-02-14T12:00:00Z',
              durationSeconds: 30,
              game: { displayName: 'Art', slug: 'art' },
              broadcaster: { id: '1', login: 'studio', displayName: 'Studio' },
              curator: { login: 'palettefan', displayName: 'PaletteFan' },
            },
          },
        },
      })
    }
    return route.fulfill({ headers, json: { data: {} } })
  })

  await page.goto('/#/clip/Example')
  const info = page.locator('.channel-info')
  await expect(info).toContainText('Perfect brush line')
  await expect(info).toContainText('540 views')
  await expect(info).toContainText('Clipped by PaletteFan')
  await expect(info.getByRole('link', { name: 'Studio', exact: true })).toHaveAttribute('href', '#/channel/studio')
})

test('offline channels replace the player with a banner, the latest recording and one recent list', async ({ page }) => {
  await serve(page, 'dist')
  let broadcasts = 0
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'channelPage', true)
    Reflect.set(window, 'playlistStatus', 404)
  })
  await page.route(cdn + '**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="72"/>',
  }))
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query } = route.request().postDataJSON()
    if (query.includes('query TallyChannel')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            user: {
              login: 'twitchdev',
              displayName: 'TwitchDev',
              bannerImageURL: cdn + 'channel-banner.jpg',
              offlineImageURL: cdn + 'offline-banner.jpg',
              stream: null,
            },
          },
        },
      })
    }
    if (query.includes('query TallyBroadcasts')) {
      broadcasts++
      return route.fulfill({
        headers,
        json: {
          data: {
            user: {
              login: 'twitchdev',
              videos: {
                edges: [{
                  node: {
                    id: '900',
                    title: 'Yesterday live coding',
                    lengthSeconds: 600,
                    viewCount: 300,
                    publishedAt: '2026-02-01T10:00:00Z',
                    previewThumbnailURL: cdn + 'thumb.jpg',
                    resourceRestriction: null,
                    game: { displayName: 'Software', slug: 'software' },
                  },
                }],
              },
            },
          },
        },
      })
    }
    return route.fulfill({ headers, json: { data: {} } })
  })

  await page.goto('/#/live/twitchdev')
  await expect(page.getByText('Channel is offline')).toBeVisible()
  const hero = page.locator('.offline-hero')
  await expect(hero.locator('img.offline-banner')).toHaveAttribute('src', cdn + 'channel-banner.jpg')
  await expect(page.locator('.player')).toBeHidden()
  await expect(hero).toContainText('Yesterday live coding')
  await expect(hero).toContainText('Software')
  const latest = hero.getByRole('link', { name: /Watch.*Yesterday live coding/ })
  await expect(latest).toHaveAttribute('href', '#/video/900')
  await expect(latest.locator('img')).toHaveAttribute('src', cdn + 'thumb.jpg')
  await expect(page.locator('.library .tile')).toHaveAttribute('href', '#/video/900')
  await expect(page.locator('.library')).toContainText('Yesterday live coding')
  expect(broadcasts).toBe(1)
  const featured = hero.locator('video')
  await expect(featured).toHaveAttribute('data-playing', 'true')
  await expect(featured).toHaveJSProperty('muted', true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev', '900'])
  await page.locator('.library .tile').hover()
  await expect(page.locator('.library .tile video')).toHaveAttribute('data-playing', 'true')
  await expect(featured).toHaveCount(0)
  await page.locator('.topbar').hover()
  await expect(featured).toHaveAttribute('data-playing', 'true')
  await hero.getByRole('button', { name: 'Pause preview' }).click()
  await expect(featured).toHaveCount(0)
  for (const width of [1440, 920, 740, 390, 320]) {
    await page.setViewportSize({ width, height: width < 500 ? 720 : 800 })
    await expect(hero.getByRole('button', { name: 'Retry', exact: true })).toBeInViewport({ ratio: 1 })
    expect(await hero.evaluate(node => node.scrollWidth <= node.clientWidth && document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await latest.click()
  await expect(page).toHaveURL(/#\/video\/900$/)
  await expect(page.locator('.offline-hero')).toHaveCount(0)
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
})

test('a missing channel banner falls back to the offline image and no archive leaves the schedule and chat usable', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Object.assign(window, { channelPage: true, catalogPage: true, playlistStatus: 404 }))
  await page.route(cdn + '**', route => route.request().url().endsWith('missing.jpg') ? route.abort() : route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="480"/>',
  }))
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query } = req.postDataJSON()
    const user = query.includes('TallyBroadcasts') ? { login: 'studio', videos: { edges: [] } }
      : { login: 'studio', stream: null, bannerImageURL: cdn + 'missing.jpg', offlineImageURL: cdn + 'offline.jpg' }
    return route.fulfill({ headers, json: { data: { user } } })
  })
  await page.goto('/#/live/studio')
  await expect(page.locator('.offline-hero .offline-banner')).toHaveAttribute('src', cdn + 'offline.jpg')
  await expect(page.locator('.offline-hero a[href="#/channel/studio/schedule"]')).toBeVisible()
  await expect(page.locator('.library')).toContainText('No broadcasts.')
  await expect(page.locator('.offline-preview')).toHaveCount(0)
  await expect(page.locator('.player')).toBeHidden()
  const draft = page.getByLabel('Chat draft')
  await draft.fill('Waiting for the show')
  await page.evaluate(() => Reflect.set(window, 'playlistStatus', 0))
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await expect(draft).toHaveValue('Waiting for the show')
  await expect(page.locator('.offline-hero')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['studio', 'studio'])
})

test('a confirmed offline channel can come back online without changing its chat or polling the player', async ({ page }) => {
  await serve(page, 'dist')
  await page.clock.install()
  await page.addInitScript(() => Object.assign(window, { channelPage: true, catalogPage: true, playlistStatus: 404 }))
  let user: object = { login: 'lake', displayName: 'Lake', stream: null, videos: { edges: [] } }
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    return route.fulfill({ headers, json: { data: { user } } })
  })
  await page.goto('/#/live/lake')
  // The time to the next check begins with the answer to the last one, so wait for the name in each answer.
  await expect(page.locator('.offline-hero')).toContainText('Lake')
  const log = (await page.getByRole('log').elementHandle())!
  user = { ...user, displayName: 'Lakeside' }
  await page.clock.fastForward(91_000)
  await expect(page.locator('.offline-hero')).toContainText('Lakeside')
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['lake'])
  user = { ...user, stream: { type: 'live', title: 'Sunrise' } }
  await page.evaluate(() => Reflect.set(window, 'playlistStatus', 0))
  await page.clock.fastForward(91_000)
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await expect(page.locator('.offline-hero')).toHaveCount(0)
  expect(await log.evaluate(el => el.isConnected)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['lake', 'lake'])
})
