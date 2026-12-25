import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { serve, serveChannels } from './fixture'

const media = readFileSync('tests/fixtures/media/tiles.m3u8', 'utf8')
const [header, ...segments] = media.replace('#EXT-X-ENDLIST', '').split(/(?=#EXTINF:)/)
const playlist = (first: number) => header!.replace('SEQUENCE:0', 'SEQUENCE:' + first) + segments.slice(first, first + 6).join('')

const video = (page: Page) => page.locator('.player video.main-video')
const plays = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.paused && v.currentTime > 0)
const lookups = (page: Page) => page.evaluate(() => Reflect.get(window, 'playbackLookups') as string[])
const connection = (page: Page, there: boolean) => page.evaluate(there => {
  Reflect.set(window, 'noConnection', !there)
  if (there) window.dispatchEvent(new Event('online'))
}, there)
const hide = (page: Page, hidden = true) => page.evaluate(hidden => {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
}, hidden)
/** A live channel. Its playlist moves on by itself while nobody is connected. */
const live = async (page: Page) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  let first = 0
  await page.route('**/fixture/tiles.m3u8', route => route.fulfill({ body: playlist(first) }))
  await page.goto('/#/live/twitchdev')
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  return {
    moveOn: () => { first = 6 },
    /** Twitch forgets a playlist that nobody asked for, as after an hour of sleep. A new lookup finds the stream. */
    forget: (gone: boolean) => page.evaluate(gone => { Reflect.set(window, 'playlistGone', gone) }, gone),
  }
}
const breakOff = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => { v.dispatchEvent(new Event('error')) })
const message = (page: Page) => page.locator('.player-message')
const reconnecting = (page: Page) => page.getByRole('status').filter({ hasText: 'Reconnecting' })

test('a live stream goes on after a few seconds without a connection', async ({ page }) => {
  const { moveOn } = await live(page)
  // Its reserve ends with the first playlist, at 12 seconds.
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.buffered.end(v.buffered.length - 1))).toBeGreaterThan(11.9)
  await connection(page, false)
  await video(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 11.5 })
  // The jump itself can show the ring for a moment. On a busy machine Chromium sometimes stops right there, not at the end.
  await expect.poll(() => video(page).evaluate(async (v: HTMLVideoElement) => {
    const at = v.currentTime
    await new Promise(done => setTimeout(done, 600))
    return !v.seeking && v.currentTime === at
  })).toBe(true)
  await expect(page.locator('.player .buffering')).toBeVisible()
  // The ring alone says enough at first.
  await expect(reconnecting(page)).toHaveCount(0)
  await page.evaluate(() => document.getAnimations().find(a => (a as CSSAnimation).animationName === 'late')!.finish())
  await expect(reconnecting(page)).toBeVisible()
  await page.waitForTimeout(2500)
  await expect(message(page)).toHaveCount(0)
  moveOn()
  await connection(page, true)
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 12_000 }).toBeGreaterThan(12.2)
  await expect(reconnecting(page)).toHaveCount(0)
  expect(await lookups(page)).toEqual(['twitchdev'])
})

test('a first picture that takes long is no lost connection', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  const picture = Promise.withResolvers<void>()
  await page.route('**/fixture/tiles.mp4', async route => { await picture.promise; return route.fallback() })
  await page.goto('/#/live/twitchdev')
  await expect(page.getByRole('status', { name: 'Buffering' })).toBeVisible({ timeout: 15_000 })
  await page.evaluate(() => { for (const a of document.getAnimations()) if ((a as CSSAnimation).animationName === 'late') a.finish() })
  await expect(reconnecting(page)).toHaveCount(0)
  picture.resolve()
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
})

test('a live stream that broke off comes back by itself, with its last picture until then', async ({ page }) => {
  const { moveOn, forget } = await live(page)
  const chat = await page.getByRole('log').elementHandle()
  await page.getByRole('button', { name: 'Clip a moment', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Clip a moment' })).toBeVisible()
  await forget(true)
  await expect(reconnecting(page)).toBeVisible({ timeout: 9000 })
  await expect(page.locator('.player .handoff-frame')).toBeVisible()
  await expect(page.locator('.player .speed-boost-pill')).toHaveText('Reconnecting')
  await expect(message(page)).toHaveCount(0)
  await expect.poll(async () => (await lookups(page)).length).toBeGreaterThan(1)
  await page.waitForTimeout(1500)
  await expect(reconnecting(page)).toBeVisible()
  moveOn()
  await forget(false)
  await connection(page, true)
  await expect.poll(() => plays(page)).toBe(true)
  await expect(page.locator('.player .handoff-frame, .player .speed-boost-pill, .player .buffering, .player-message')).toHaveCount(1)
  await expect(page.locator('.player .handoff-frame')).toBeHidden()
  expect(await chat?.evaluate(node => node.isConnected)).toBe(true)
  // A panel for the seconds that are lost does not open again by itself.
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('in the mini player of a phone the last picture stays where the stream was', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { forget } = await live(page)
  await page.evaluate(() => { location.hash = '#/library' })
  await expect(page.getByRole('complementary', { name: 'Mini player' })).toBeVisible()
  const place = await video(page).boundingBox()
  await forget(true)
  await expect(reconnecting(page)).toBeVisible({ timeout: 9000 })
  expect(await page.locator('.player .handoff-frame').boundingBox()).toEqual(place)
  // No room for words beside a picture this small. Screen readers still hear them.
  await expect(page.locator('.player .speed-boost-pill')).toHaveCSS('clip-path', 'inset(50%)')
})

test('in fullscreen the last picture stays beside the chat', async ({ page }) => {
  await live(page)
  test.skip(!await page.evaluate(() => document.fullscreenEnabled), 'Fullscreen API unavailable')
  await page.locator('section.player').hover()
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click()
  await page.getByRole('button', { name: 'Show fullscreen chat', exact: true }).click()
  await expect(page.locator('section.player aside.chat')).toBeVisible()
  const place = await video(page).boundingBox()
  await connection(page, false)
  await breakOff(page)
  await expect(reconnecting(page)).toBeVisible()
  expect(await page.locator('.player .handoff-frame').boundingBox()).toEqual(place)
  // The words are below the ring in the middle of the picture, not over the title.
  const ring = (await page.locator('.player .buffering').boundingBox())!
  const words = (await reconnecting(page).boundingBox())!
  expect(Math.abs(words.x + words.width / 2 - place!.x - place!.width / 2)).toBeLessThan(2)
  expect(words.y).toBeGreaterThan(ring.y + ring.height)
})

test('in theater the header stays away while the stream comes back', async ({ page }) => {
  await live(page)
  await page.keyboard.press('Alt+t')
  await expect(page.locator('.watch.theater')).toBeVisible()
  await expect(page.locator('.stream-overlay')).toHaveCount(0)
  await connection(page, false)
  await breakOff(page)
  await expect(reconnecting(page)).toBeVisible()
  await expect(page.locator('.stream-overlay')).toHaveCount(0)
})

test('a line that is back for a moment only does not end the wait', async ({ page }) => {
  await page.clock.install()
  const { moveOn } = await live(page)
  let files = true
  await page.route('**/fixture/tiles.mp4', route => files ? route.fallback() : route.abort())
  await connection(page, false)
  await breakOff(page)
  await expect(reconnecting(page)).toBeVisible()
  // The lookup and the playlists get through, the first file does not.
  files = false
  await connection(page, true)
  await expect.poll(async () => (await lookups(page)).length).toBe(2)
  await expect(reconnecting(page)).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window, 'noConnection', true))
  await page.clock.runFor(60_000)
  await expect(reconnecting(page)).toBeVisible()
  files = true
  moveOn()
  await connection(page, true)
  await expect.poll(() => plays(page)).toBe(true)
})

test('a stream whose files never come ends with Retry, although its playlists do', async ({ page }) => {
  await page.clock.install()
  await live(page)
  await page.route('**/fixture/tiles.mp4', route => route.fulfill({ status: 404 }))
  await breakOff(page)
  await expect(reconnecting(page)).toBeVisible()
  await expect.poll(async () => {
    await page.clock.runFor(10_000)
    return page.getByRole('button', { name: 'Retry', exact: true }).count()
  }, { timeout: 30_000 }).toBe(1)
  expect((await lookups(page)).length).toBeLessThan(7)
})

test('a part of the page that only a preview needs does not keep the stream from coming back', async ({ page }) => {
  await serveChannels(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  const asked = page.waitForRequest(/\/assets\/thumbnail-hls-[\w-]+\.js$/)
  await page.route(/\/assets\/thumbnail-hls-[\w-]+\.js$/, route => route.fulfill({ status: 404, body: '' }))
  await page.goto('/#/live/twitchdev')
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  await page.getByRole('navigation', { name: 'Channels', exact: true }).locator('[href="#/live/bobross"]').hover()
  await asked
  await video(page).hover()
  await breakOff(page)
  await expect(reconnecting(page)).toBeVisible()
  await expect.poll(() => plays(page)).toBe(true)
})

test('a viewer who paused is still paused when the stream is back', async ({ page }) => {
  const { moveOn, forget } = await live(page)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await forget(true)
  await expect(reconnecting(page)).toBeVisible({ timeout: 9000 })
  moveOn()
  await forget(false)
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await expect(video(page)).toHaveJSProperty('paused', true)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => plays(page)).toBe(true)
})

test('a recording comes back at the same place', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await page.goto('/#/video/100')
  await expect.poll(() => plays(page)).toBe(true)
  await video(page).evaluate((v: HTMLVideoElement) => {
    v.pause()
    v.currentTime = 9
  })
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await breakOff(page)
  await expect(reconnecting(page)).toBeVisible()
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState >= 2 && Math.round(v.currentTime))).toBe(9)
  await expect(video(page)).toHaveJSProperty('paused', true)
})

test('a stream that breaks off soon after every start ends with Retry', async ({ page }) => {
  await page.clock.install()
  await live(page)
  for (let i = 0; i < 5; i++) {
    await expect.poll(() => plays(page)).toBe(true)
    await page.clock.fastForward(20_000)
    await breakOff(page)
    await page.clock.fastForward(1000)
  }
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
  await expect(message(page)).toContainText('Stream unavailable')
  expect(await lookups(page)).toHaveLength(5)
})

test('without a connection the player tries less and less often, seldom in a hidden tab, at once when the network is back, and no more once it is left', async ({ page }) => {
  await page.clock.install()
  await live(page)
  const tries = async (ms: number) => {
    const lost = () => page.evaluate(() => Reflect.get(window, 'lostLookups') ?? 0)
    const before = await lost()
    await page.clock.runFor(ms)
    return await lost() - before
  }
  await connection(page, false)
  await breakOff(page)
  await expect(reconnecting(page)).toBeVisible()
  const seen = await tries(60_000)
  expect(seen).toBeGreaterThan(4)
  expect(seen).toBeLessThan(12)
  await hide(page)
  expect(await tries(180_000)).toBeLessThan(5)
  await connection(page, true)
  await expect.poll(() => plays(page), { timeout: 3000 }).toBe(true)
  await connection(page, false)
  await breakOff(page)
  await expect(reconnecting(page)).toBeVisible()
  await page.evaluate(() => { location.hash = '#/library' })
  await expect(page.locator('.player')).toHaveCount(0)
  expect(await tries(180_000)).toBe(0)
})

test('a stream that breaks off now and then comes back each time, and live', async ({ page }) => {
  await page.clock.install()
  await live(page)
  for (let i = 0; i < 6; i++) {
    await page.clock.fastForward(31_000)
    await video(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 1 })
    await breakOff(page)
    await expect(reconnecting(page)).toBeVisible()
    await page.clock.fastForward(1000)
    await expect.poll(() => plays(page), { timeout: 3000 }).toBe(true)
    expect(await video(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(3)
  }
})

for (const [name, state, text] of [
  ['went offline', { playlistStatus: 404 }, 'Channel is offline'],
  ['shows this viewer nothing any more', { forbidden: true }, 'Stream unavailable'],
] as const) test('a channel that ' + name + ' in the meantime says so', async ({ page }) => {
  const { forget } = await live(page)
  await page.evaluate(state => { Object.assign(window, state) }, state)
  await forget(true)
  await expect(page.getByText(text)).toBeVisible({ timeout: 12_000 })
  await expect(reconnecting(page)).toHaveCount(0)
  // That was the end of it. The next start is one like any other, which says when it fails.
  await connection(page, false)
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'lostLookups'))).toBe(1)
  await expect(message(page)).toContainText('Stream unavailable')
})

for (const [name, open, state] of [
  ['a channel that is gone', '#/live/twitchdev', { missing: true }],
  ['a recording whose address knows nothing of it', '#/video/100', { recordingStatus: 404 }],
  ['a pasted playlist that is refused', 'https://media.test/master.m3u8', { refuseVideo: true }],
  ['a pasted file that is refused', 'https://media.test/tiles.mp4', { refuseVideo: true }],
] as const) test('the wait ends at once with ' + name, async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Object.assign(window, { channelPage: true, mediaPage: true }))
  await page.goto(open.startsWith('#') ? '/' + open : '/')
  if (!open.startsWith('#')) {
    const field = page.getByRole('combobox', { name: 'Channel or Twitch link' })
    await field.fill(open)
    await field.press('Enter')
  }
  await expect.poll(() => plays(page), { timeout: 15_000 }).toBe(true)
  await page.evaluate(state => { Object.assign(window, state) }, state)
  await breakOff(page)
  await expect(reconnecting(page)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
  await expect(reconnecting(page)).toHaveCount(0)
})

test('a part of the player that does not load offers Reload, since no browser asks for it again', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  const missing = (url: URL) => /^\/assets\/hls-[\w-]+\.js$/.test(url.pathname)
  await page.route(missing, route => route.fulfill({ status: 404, body: '' }))
  await page.goto('/#/live/twitchdev')
  const reload = page.getByRole('button', { name: 'Reload', exact: true })
  await expect(reload).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
  await page.unroute(missing)
  await reload.click()
  await expect.poll(() => plays(page)).toBe(true)
})

test('an update of FKN that somebody took waits for a stream, its mini player, a chat window and a moment that would be lost', async ({ page }) => {
  await page.clock.install()
  await live(page)
  // A setting without an account is in the browser at once. It holds nothing back.
  await page.locator('.player').press('m')
  await page.evaluate(() => {
    Reflect.set(window, 'before', true)
    Reflect.get(window, 'takeUpdate')()
  })
  const stays = async () => {
    await page.clock.runFor(3000)
    expect(await page.evaluate(() => Reflect.get(window, 'before'))).toBe(true)
  }
  const show = (hash: string) => page.evaluate(hash => { location.hash = hash }, hash)
  await show('#/chat/twitchdev')
  await expect(page.locator('.standalone-chat')).toBeVisible()
  await stays()
  await show('#/live/twitchdev')
  await expect.poll(() => plays(page)).toBe(true)
  await stays()
  await show('#/library')
  await expect(page.getByRole('complementary', { name: 'Mini player' })).toBeVisible()
  await stays()
  await show('#/live/twitchdev')
  await expect(page.getByRole('complementary', { name: 'Mini player' })).toHaveCount(0)
  await page.locator('.player').press('b')
  await page.getByLabel('Moment name').fill('The cabin lights up')
  await page.getByRole('button', { name: 'Save moment' }).click()
  await page.getByRole('link', { name: 'Tally home' }).click()
  await page.goto('/#/library/moments')
  await stays()
  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Remove The cabin lights up' }).click()])
})

test('chat that lost its connection comes back as soon as the network or the viewer does', async ({ page }) => {
  await page.clock.install()
  await serve(page, 'dist')
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  const sockets: { close: () => Promise<void> }[] = []
  await page.routeWebSocket('wss://irc-ws.chat.twitch.tv/**', ws => {
    sockets.push(ws)
    ws.onMessage(value => {
      if (String(value).startsWith('JOIN ')) ws.send('@room-id=1 :tmi.twitch.tv ROOMSTATE ' + String(value).slice(5).trim() + '\r\n')
      if (String(value).startsWith('NICK')) ws.send(':tmi.twitch.tv 001 guest :ready\r\n')
    })
  })
  await page.goto('/#/live/twitchdev')
  const waiting = page.locator('aside.chat').getByText('Connecting…')
  await expect.poll(() => sockets.length).toBe(1)
  await expect(waiting).toHaveCount(0)
  // From here on no wait runs out by itself.
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
  for (const back of [() => connection(page, true), () => hide(page, false)]) {
    const before = sockets.length
    await sockets.at(-1)!.close()
    await expect(waiting).toBeVisible()
    await hide(page)
    await page.waitForTimeout(200)
    expect(sockets).toHaveLength(before)
    await back()
    await expect.poll(() => sockets.length).toBe(before + 1)
    await expect(waiting).toHaveCount(0)
  }
})
