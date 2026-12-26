import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { coBroadcast } from '../fixtures/co-stream'
import { invite } from '../fixtures/party'
import { choose, serve, stored } from './fixture'
import { showing, shown, stubSocial } from './social'

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
const main = (page: Page) => page.locator('video.main-video')
const position = (page: Page) => main(page).evaluate((video: HTMLVideoElement) => video.currentTime)
const player = (page: Page) => page.getByRole('region', { name: 'Tally player' })
const button = (page: Page, name: string) => player(page).getByRole('button', { name, exact: true })
const setTime = async (page: Page, time: number) => {
  // Live range inputs are stepped from a fractional media origin, so a whole second can be off-step.
  await main(page).evaluate((video: HTMLVideoElement, value) => { video.currentTime = value }, time)
  await expect.poll(() => main(page).evaluate((video: HTMLVideoElement) =>
    !video.seeking && video.readyState >= 2 ? video.currentTime : -1)).toBeCloseTo(time, 1)
}
const pauseAt = async (page: Page, time: number) => {
  await button(page, 'Pause').click()
  await expect(main(page)).toHaveJSProperty('paused', true)
  await setTime(page, time)
}
const openLive = async (page: Page) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Object.assign(window, { catalogPage: true, channelPage: true, liveQualities: true }))
  await page.route('https://gql.twitch.tv/gql', request => {
    if (request.request().method() === 'OPTIONS') return request.fulfill({ headers, status: 204 })
    const { variables, query } = request.request().postDataJSON()
    return request.fulfill({ headers, json: { data: query.includes('query TallyChannel')
      ? { user: coBroadcast(variables.login) } : {} } })
  })
  const playlist = readFileSync('tests/fixtures/media/tiles.m3u8', 'utf8')
  await page.route('**/fixture/tiles.m3u8', request => {
    const offset = page.url().endsWith('/painter0') ? 4 : 0
    const body = playlist.replace('#EXTINF:', '#EXT-X-PROGRAM-DATE-TIME:2026-01-01T12:00:0' + offset + '.000Z\n#EXTINF:')
    return request.fulfill({ body })
  })
  await page.goto('/#/live/studio')
  await expect.poll(() => position(page)).toBeGreaterThan(14)
}

const currentBroadcast = async (page: Page, prepare?: () => Promise<unknown>) => {
  await serve(page, 'dist')
  await prepare?.()
  await page.addInitScript(() => Object.assign(window, { catalogPage: true, channelPage: true, mediaPage: true, livePlaylist: true }))
  const createdAt = '2026-01-01T12:00:00Z'
  const user = { login: 'lake', stream: { type: 'live', createdAt, title: 'Painting a lake', viewersCount: 326,
    archiveVideo: { id: '123', owner: { login: 'lake' }, status: 'RECORDING', broadcastType: 'ARCHIVE',
      restriction: null, lengthSeconds: 5, createdAt } } }
  await page.route('https://gql.twitch.tv/gql', request => {
    if (request.request().method() === 'OPTIONS') return request.fulfill({ headers, status: 204 })
    const { query } = request.request().postDataJSON()
    const data = query.includes('query TallyChannel') && query.includes('archiveVideo') ? { user } : {}
    return request.fulfill({ headers, json: { data } })
  })
  const playlist = readFileSync('tests/fixtures/media/tiles.m3u8', 'utf8')
  await page.route('**/fixture/tiles.m3u8', r => {
    // A growing recording reuses its playlist address. The first cached copy
    // ends at four seconds, before the requested frame in the newer copy.
    const fresh = !!r.request().headers()['x-tally-live-second']
    const body = fresh ? playlist : playlist.split('#EXTINF:').slice(0, 3).join('#EXTINF:') + '#EXT-X-ENDLIST\n'
    return r.fulfill({ body: body.replace('#EXTINF:', '#EXT-X-PROGRAM-DATE-TIME:2026-01-01T12:01:40Z\n#EXTINF:') })
  })
  await page.goto('/#/live/lake')
  await expect.poll(() => position(page)).toBeGreaterThan(14)
  const room = await page.getByRole('log').elementHandle()
  const track = page.getByLabel('Playback position')
  const lookups = () => page.evaluate(() => Reflect.get(window, 'playbackLookups'))
  await expect.poll(async () => Number(await track.getAttribute('min')), { timeout: 1800 }).toBeCloseTo(-100, 0)
  const select = async (seconds: number) => {
    const point = await track.evaluate((slider: HTMLInputElement, seconds) => {
      const box = slider.getBoundingClientRect()
      return { x: box.left + (seconds + .35) * box.width / (Number(slider.max) - Number(slider.min)),
        y: box.bottom - 4 }
    }, seconds)
    await page.mouse.click(point.x, point.y)
  }
  return { room, track, lookups, select }
}

test('the live timeline seeks through the current recording and returns without losing chat', async ({ page }) => {
  const { room, track, lookups, select } = await currentBroadcast(page)
  const video = (await main(page).elementHandle())!
  await expect(page.locator('.toolbar .viewers')).toHaveText('326')
  const title = page.locator('.toolbar .stream-title')
  await expect(title).toHaveText('Painting a lake')
  const draft = page.getByLabel('Chat draft')
  await draft.fill('Unsent while rewinding')
  await player(page).press('Alt+t')
  await expect(page.locator('.watch.theater')).toBeVisible()
  await page.getByLabel('Volume', { exact: true }).fill('0.37')
  await select(108)
  await expect.poll(() => position(page)).toBeLessThan(11)
  expect(await lookups()).toEqual(['lake'])
  // The last channel metadata is older than the requested position.
  await select(12)
  await expect.poll(lookups).toEqual(['lake', '123'])
  await expect.poll(() => position(page)).toBeGreaterThanOrEqual(11.9)
  expect(await position(page)).toBeLessThan(15)
  await expect.poll(async () => Number(await track.getAttribute('max'))).toBeCloseTo(24, 0)
  await expect(page).toHaveURL(/#\/live\/lake$/)
  await expect(page.locator('.watch.theater')).toBeVisible()
  expect(await video.evaluate(node => node.isConnected)).toBe(true)
  await expect(page.locator('.recording')).toHaveCount(0)
  await expect(page.locator('.stream-index')).toBeAttached()
  await expect(page.locator('.toolbar .viewers')).toHaveText('326')
  await expect(title).toHaveText('Painting a lake')
  await expect(draft).toHaveValue('Unsent while rewinding')
  expect(await main(page).evaluate((node: HTMLVideoElement) => node.volume)).toBeCloseTo(0.37, 3)
  await button(page, 'Go live').click()
  await expect.poll(lookups).toEqual(['lake', '123', 'lake'])
  await expect.poll(() => position(page)).toBeGreaterThan(14)
  expect(await room?.evaluate(el => el.isConnected)).toBe(true)
  expect(await video.evaluate(node => node.isConnected)).toBe(true)
  await expect(page.locator('.watch.theater')).toBeVisible()
  await expect(draft).toHaveValue('Unsent while rewinding')
  expect(await main(page).evaluate((node: HTMLVideoElement) => node.volume)).toBeCloseTo(0.37, 3)
  await expect(page.locator('.main-video')).toHaveCount(1)
  await main(page).hover()
  await button(page, 'Live').click()
  await page.getByRole('button', { name: 'Watch from the beginning' }).click()
  await expect.poll(lookups).toEqual(['lake', '123', 'lake', '123'])
  await expect(main(page)).toHaveJSProperty('paused', false)
  await expect.poll(() => position(page)).toBeGreaterThan(0)
  expect(await position(page)).toBeLessThan(4)
  expect(await room?.evaluate(el => el.isConnected)).toBe(true)
})

test('a paused rewind remains paused in the recording and L returns to the live channel', async ({ page }) => {
  const { select, lookups } = await currentBroadcast(page)
  await button(page, 'Pause').click()
  await select(7)
  await expect.poll(lookups).toEqual(['lake', '123'])
  await expect.poll(() => position(page)).toBeCloseTo(7, 0)
  await expect(main(page)).toHaveJSProperty('paused', true, { timeout: 1100 })
  await player(page).press('l')
  await expect.poll(lookups, { timeout: 2000 }).toEqual(['lake', '123', 'lake'])
  await expect(main(page)).toHaveJSProperty('paused', false)
  await expect.poll(() => position(page)).toBeGreaterThan(14)
})

test('Go live plays, also when a paused rewind has just broken off', async ({ page }) => {
  const { select, lookups } = await currentBroadcast(page)
  await button(page, 'Pause').click()
  await page.evaluate(() => Reflect.set(window, 'firstPicture', new Promise<void>(done =>
    document.querySelector('video.main-video')!.addEventListener('loadeddata', () => done(), { once: true }))))
  await select(7)
  await expect.poll(() => position(page)).toBeCloseTo(7, 0)
  // Before that, the recording would count as one that does not start, not as one that breaks off.
  await page.evaluate(() => Reflect.get(window, 'firstPicture'))
  await page.evaluate(() => {
    Reflect.set(window, 'noConnection', true)
    document.querySelector('video.main-video')!.dispatchEvent(new Event('error'))
  })
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible()
  await page.evaluate(() => {
    Reflect.set(window, 'noConnection', false)
    document.querySelector<HTMLElement>('.back-to-live')!.click()
  })
  await expect.poll(lookups).toEqual(['lake', '123', 'lake'])
  await expect.poll(() => position(page)).toBeGreaterThan(14)
  await expect(main(page)).toHaveJSProperty('paused', false)
})

test('a rewound live stream is still shared as its channel', async ({ page }) => {
  const { lookups, select } = await currentBroadcast(page, () =>
    Promise.all([stubSocial(page), choose(page, { shareActivity: true })]))
  await expect.poll(() => showing(page)).toMatchObject({ link: 'https://www.twitch.tv/lake', playback: { paused: false } })
  const before = (await shown(page)).length
  await select(12)
  await expect.poll(lookups).toEqual(['lake', '123'])
  await expect.poll(async () => (await shown(page)).length).toBeGreaterThan(before)
  await expect.poll(() => showing(page)).toMatchObject({ playback: { paused: false } })
  for (const activity of await shown(page)) {
    expect(activity).toMatchObject({ title: 'Painting a lake', link: 'https://www.twitch.tv/lake', image: expect.any(String) })
    expect(activity!.playback).not.toHaveProperty('duration')
  }
})

test('rewinding a live stream leads the party that sharing opened into its recording', async ({ page }) => {
  const told: string[] = []
  const { select } = await currentBroadcast(page, async () => {
    await stubSocial(page)
    await page.exposeFunction('tell', (text: string) => { told.push(text) })
    await page.route(/\/assets\/rooms-[\w-]{8}\.js$/, route => route.fulfill({
      contentType: 'text/javascript',
      body: `
        const self = { id: 'host', maxMessageBytes: 4096, permissions: {} }
        export const create = async () => ({
          id: 'test', self, owner: 'host', invite: ${JSON.stringify(invite)}, members: async () => [self],
          on: async () => () => {}, send: window.tell, leave: async () => { window.left = true }, closed: new Promise(() => {}),
        })
      `,
    }))
    await choose(page, { shareActivity: true, autoWatchTogether: true })
  })
  await expect.poll(() => told.some(text => text.includes('"#/live/lake"'))).toBe(true)
  await select(12)
  await expect.poll(() => told.some(text => text.includes('"#/video/123'))).toBe(true)
  await expect.poll(() => showing(page)).toMatchObject({ title: 'Painting a lake', buttons: [{ label: 'Join Watch together' }] })
  expect(await page.evaluate(() => Reflect.has(window, 'left'))).toBe(false)
})

test('a failed current recording stays on the channel and keeps the live return and chat tab', async ({ page }) => {
  const { lookups, select } = await currentBroadcast(page)
  const chat = page.getByRole('complementary', { name: 'Stream chat' })
  const moments = chat.getByRole('tab', { name: 'Moments', exact: true })
  await moments.click()
  await expect(moments).toHaveAttribute('aria-selected', 'true')
  await page.evaluate(() => Reflect.set(window, 'recordingStatus', 404))
  await select(8)
  await expect.poll(lookups).toEqual(['lake', '123'])
  await expect(page.locator('.player-message')).toBeVisible()
  await expect(page.locator('.handoff-frame')).toBeHidden()
  await expect(page.locator('.toolbar .viewers')).toHaveText('326')
  await expect(moments).toHaveAttribute('aria-selected', 'true')
  await button(page, 'Go live').click()
  await expect.poll(lookups).toEqual(['lake', '123', 'lake'])
  await expect.poll(() => position(page)).toBeGreaterThan(14)
  await expect(moments).toHaveAttribute('aria-selected', 'true')
})

test('a pending live rewind keeps the last frame and can return without losing fullscreen', async ({ page }) => {
  const { lookups } = await currentBroadcast(page)
  const hold = Promise.withResolvers<void>()
  await page.route('**/fixture/tiles.m3u8', async r => {
    if ((await lookups()).at(-1) === '123') await hold.promise
    await r.fallback()
  })
  const video = (await main(page).elementHandle())!
  const full = await page.evaluate(() => document.fullscreenEnabled)
  if (full) {
    await main(page).hover()
    await button(page, 'Fullscreen').click()
    await expect(page.locator('.player:fullscreen')).toBeVisible()
  }
  try {
    await main(page).hover()
    await button(page, 'Live').click()
    await page.getByRole('button', { name: 'Watch from the beginning' }).click()
    await expect.poll(lookups).toEqual(['lake', '123'])
    if (full) await expect(page.locator('.player:fullscreen')).toBeVisible({ timeout: 1200 })
    await expect(page.locator('.handoff-frame')).toBeVisible({ timeout: 1200 })
    await button(page, 'Go live').click()
    await expect.poll(lookups).toEqual(['lake', '123', 'lake'])
  } finally { hold.resolve() }
  await expect.poll(() => position(page)).toBeGreaterThan(14)
  expect(await video.evaluate(v => v.isConnected)).toBe(true)
  await expect(page.locator('.handoff-frame')).not.toBeVisible()
  if (full) await expect(page.locator('.player:fullscreen')).toBeVisible()
  await expect(page.locator('.recording')).toHaveCount(0)
  await expect(page).toHaveURL(/#\/live\/lake$/)
})

test('the transport keeps the live delay and actual quality choices over the picture at every width', async ({ page }) => {
  await openLive(page)
  await button(page, 'Live').click()
  const timing = page.getByRole('dialog', { name: 'Live timing' })
  await expect(timing).toContainText('Rewind available')
  await expect(timing).toContainText('Behind live')
  await page.keyboard.press('Escape')
  await expect(timing).toHaveCount(0)
  await pauseAt(page, 8)
  const original = await main(page).elementHandle()
  const quality = button(page, 'Quality')
  const edge = button(page, 'Go live')
  await expect(edge).toContainText(/-0:\d\d/)
  const slider = player(page).getByLabel('Playback position')
  const bounds = await slider.evaluate((input: HTMLInputElement) => ({
    start: Number(input.min), end: Number(input.max), step: Number(input.step),
  }))
  const box = (await slider.boundingBox())!
  await page.mouse.click(box.x + box.width * .3, box.y + box.height / 2)
  const near = bounds.start + (bounds.end - bounds.start) * .3
  const read = () => slider.evaluate((input: HTMLInputElement) => input.valueAsNumber)
  await expect.poll(() => position(page)).toBeCloseTo(near, 0)
  await expect.poll(read).toBeCloseTo(near, 0)
  const before = await read()
  await slider.press('ArrowRight')
  await expect.poll(() => position(page)).toBeCloseTo(before + bounds.step, 2)
  await expect(slider).toBeFocused()
  await expect(main(page)).toHaveJSProperty('paused', true)
  for (const width of [1440, 821, 740, 575, 390, 320, 280]) {
    await page.setViewportSize({ width, height: 824 })
    await expect(quality).toBeInViewport({ ratio: 1 })
    await expect(edge).toBeInViewport({ ratio: 1 })
    const fits = await player(page).evaluate(node => {
      const bar = node.querySelector('.control-row')!
      const frame = node.getBoundingClientRect()
      const picture = node.querySelector('video.main-video')!.getBoundingClientRect()
      const track = node.querySelector('.seek-track')!.getBoundingClientRect()
      return bar.getBoundingClientRect().bottom <= Math.min(picture.bottom, track.top) &&
        [...bar.querySelectorAll('button')].every(button => {
          const rect = button.getBoundingClientRect()
          return !rect.width || (rect.left >= frame.left && rect.right <= frame.right)
        })
    })
    expect(fits, 'Transport at ' + width).toBe(true)
  }
  await quality.click()
  const menu = page.getByRole('dialog', { name: 'Quality' })
  await expect(menu).toBeInViewport({ ratio: 1 })
  await expect(menu.getByRole('button', { name: 'Auto' })).toHaveAttribute('aria-pressed', 'true')
  await expect(menu.getByRole('button', { name: '720p' })).toHaveCount(0)
  await menu.getByRole('button', { name: '216p' }).click()
  await expect(quality).toContainText('216p')
  await expect(quality).toBeFocused()
  await quality.click()
  await menu.getByRole('button', { name: 'Auto' }).click()
  await edge.click()
  await expect.poll(() => position(page)).toBeGreaterThan(15)
  await expect(main(page)).toHaveJSProperty('paused', false)
  expect(await original?.evaluate(video => video.isConnected)).toBe(true)
})

test('a named moment freezes at the original time and stays hidden while the picture is earlier', async ({ page }) => {
  await openLive(page)
  await pauseAt(page, 12)
  await player(page).press('b')
  const dialog = page.getByRole('dialog', { name: 'Save a moment' })
  await expect(dialog.locator('time')).toHaveText('0:12')
  await dialog.getByLabel('Moment name').fill('The cabin lights up')
  await setTime(page, 8)
  await dialog.getByRole('button', { name: 'Save moment' }).click()
  const dot = player(page).locator('.seek-track i[title="The cabin lights up"]')
  await expect(dot).toHaveCount(0)
  await setTime(page, 14)
  await expect(dot).toBeVisible()
  const spot = (await dot.boundingBox())!
  await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2)
  await expect.poll(() => position(page)).toBeCloseTo(12, 1)
  expect(await page.evaluate(() => Object.values(localStorage).join())).not.toContain('The cabin lights up')
})

test('controls stay legible over the picture without an extra row in either theme', async ({ page }) => {
  await choose(page, { ambient: { area: 'full-page', enabled: true } })
  await openLive(page)
  await expect(page.locator('.ambient-layer[data-lit]')).toHaveCount(1)
  const controls = player(page).locator('.controls')
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
    await player(page).hover()
    await expect(controls).toHaveCSS('opacity', '1')
    await expect(controls).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    const fade = await controls.evaluate(el => getComputedStyle(el, '::before').backgroundImage)
    expect(fade).toContain('linear-gradient')
    expect(await player(page).evaluate(el => {
      const under = getComputedStyle(el, '::before')
      return under.content === 'none' || under.backgroundColor === 'rgba(0, 0, 0, 0)'
    })).toBe(true)
    await expect(button(page, 'Pause')).toBeEnabled()
    const ink = await button(page, 'Pause').evaluate(el => getComputedStyle(el).color)
    expect(ink).toBe('rgb(255, 255, 255)')
  }
})

test('a solo channel has no switch dialog even when other channels are live', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Object.assign(window, { catalogPage: true, channelPage: true }))
  await page.goto('/#/live/studio')
  await expect(button(page, 'Pause')).toBeVisible()
  await expect(button(page, 'Switch channels')).toHaveCount(0)
  await player(page).press('s')
  await expect(page.getByRole('dialog', { name: 'Switch channels' })).toHaveCount(0)
})

test('switching co-streams maps the shared frame once, with a single player and an immediate return', async ({ page }) => {
  await openLive(page)
  await pauseAt(page, 12)
  await player(page).press('s')
  const dialog = page.getByRole('dialog', { name: 'Switch channels' })
  await expect(dialog.getByRole('button', { name: /Switch to / })).toHaveCount(5)
  await expect(dialog.getByRole('button', { name: 'Studio, current channel' })).toBeDisabled()
  await expect(dialog.getByRole('link')).toHaveCount(0)
  await expect(dialog.getByRole('heading', { name: /Also live|Previous channel|Pinned/ })).toHaveCount(0)
  await dialog.getByRole('switch', { name: 'Keep the same delay' }).click()
  await dialog.getByRole('button', { name: 'Switch to Painter0' }).click()
  await expect(page).toHaveURL(/#\/live\/painter0$/)
  await expect.poll(() => position(page)).toBeGreaterThanOrEqual(7.9)
  await expect.poll(() => position(page)).toBeLessThan(11)
  await expect(main(page)).toHaveCount(1)
  await player(page).getByRole('button', { name: /^Back to Studio$/i }).click()
  await expect(page).toHaveURL(/#\/live\/studio$/)
  await expect.poll(() => position(page)).toBeGreaterThan(14)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['studio', 'painter0', 'studio'])
})

test('live ranges use the retained window with no file or publish action', async ({ page }) => {
  await openLive(page)
  await pauseAt(page, 8)
  await button(page, 'Player settings').click()
  await button(page, 'Advanced').click()
  await button(page, 'Clip a moment').click()
  const dialog = page.getByRole('dialog', { name: 'Clip a moment' })
  const slider = dialog.getByLabel('Start of selection')
  await expect(slider).toBeVisible()
  const canvas = dialog.getByRole('img', { name: 'Selection preview' })
  await expect(canvas).toBeVisible({ timeout: 1300 })
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) =>
    el.width > 300 && el.getContext('2d')!.getImageData(el.width / 2, el.height / 2, 1, 1).data[3])).toBe(255)
  await expect(dialog.locator('.range-strip img[src^="blob:"]').first()).toBeVisible()
  await dialog.getByRole('button', { name: 'Hide preview' }).click()
  await expect(canvas).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Show preview' }).click()
  await expect(canvas).toBeVisible()
  const [min, max] = await slider.evaluate((input: HTMLInputElement) => [Number(input.min), Number(input.max)] as const)
  expect(min).toBeLessThan(max)
  await expect(dialog.getByRole('button', { name: /download|publish/i })).toHaveCount(0)
  await dialog.getByLabel('End time').fill(String(max + 1))
  await expect(dialog.getByRole('button', { name: 'Save selection' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Full buffer' }).click()
  const finish = Math.min(min + 2, max)
  await dialog.getByLabel('End time').fill(String(finish))
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Stop preview' })).toBeVisible()
  await expect(dialog.locator('.range-playhead')).toBeVisible()
  await expect.poll(() => position(page)).toBeGreaterThanOrEqual(finish - .05)
  await expect(main(page)).toHaveJSProperty('paused', true)
  expect(await position(page)).toBeLessThan(finish + .65)
  await expect(dialog).toBeVisible()
  await expect(page.locator('video.main-video')).toHaveCount(1)
  await page.setViewportSize({ width: 320, height: 568 })
  await expect(canvas).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByRole('button', { name: 'Save selection' })).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByRole('button', { name: 'Save selection' })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Save selection' }).click()
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'downloadedSegments') ?? [])).toEqual([])
})

const playRecording = async (page: Page, url = '/#/video/321') => {
  await serve(page, 'dist', false, 'tests/fixtures/media/rolling')
  await page.addInitScript(() => {
    Object.assign(window, {
      catalogPage: true,
      mediaPage: true,
      storyboardSpec: [{ quality: 'high', width: 220, height: 124, cols: 5, rows: 10, interval: 2, count: 48, images: ['321-high-0.jpg'] }],
    })
  })
  const cdn = 'https://d2nvs31859zcd8.cloudfront.net/storyboards/'
  await page.route(cdn + '321-high-0.jpg', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="1240"/>',
  }))
  await page.route('https://gql.twitch.tv/gql', request => {
    if (request.request().method() === 'OPTIONS') return request.fulfill({ headers, status: 204 })
    const { query } = request.request().postDataJSON()
    const video = {
      id: '321', title: 'Morning Sketch', lengthSeconds: 96, seekPreviewsURL: cdn + '321-info.json',
      game: { displayName: 'Art', slug: 'art' }, owner: { id: '1', login: 'studio', displayName: 'Studio', roles: {} },
    }
    return request.fulfill({ headers, json: { data: query.includes('query TallyVideo(') ? { video, badges: [] } : {} } })
  })
  await page.goto(url)
  await expect.poll(() => position(page)).toBeGreaterThan(.2)
}

test('the recording title follows the active tab and clears on navigation', async ({ page }) => {
  await playRecording(page)
  await expect(page).toHaveTitle('Morning Sketch · Tally')
  await page.goto('/#/video/322')
  await expect(page).toHaveTitle('322 · Tally')
  await page.goto('/#/live/studio')
  await expect(page).toHaveTitle('studio · Tally')
})

test('reload resumes this recording without changing its URL', async ({ page }) => {
  await playRecording(page, '/#/video/321?t=7s')
  await pauseAt(page, 42)
  const url = page.url()
  // Playwright's Firefox page.reload() starts a new navigation and discards
  // the entry's state. Use the document's reload action in every browser.
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page.evaluate(() => location.reload()),
  ])
  expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type)).toBe('reload')
  await expect.poll(() => position(page)).toBeGreaterThanOrEqual(41.9)
  expect(await position(page)).toBeLessThan(46)
  await expect(page).toHaveURL(url)
  expect(await stored(page)).toEqual({ local: {}, tab: {} })
  await page.goto('/#/video/321?t=15s')
  await expect.poll(() => position(page)).toBeLessThan(20)
  expect(await position(page)).toBeGreaterThanOrEqual(14.9)
  await pauseAt(page, 32)
  await page.goto('/#/video/322?t=3s')
  await expect.poll(() => position(page)).toBeLessThan(10)
  await expect.poll(() => position(page)).toBeGreaterThanOrEqual(2.9)
})

test('recording arrows jump fifteen seconds on the picture and the focused scrubber, J and L keep ten', async ({ page }) => {
  await playRecording(page)
  await pauseAt(page, 42)
  const range = player(page).getByLabel('Playback position')
  for (const control of [player(page), range]) {
    await control.press('ArrowRight')
    await expect.poll(() => position(page)).toBeCloseTo(57, 1)
    await control.press('ArrowLeft')
    await expect.poll(() => position(page)).toBeCloseTo(42, 1)
  }
  await player(page).press('j')
  await expect.poll(() => position(page)).toBeCloseTo(32, 1)
  await player(page).press('l')
  await expect.poll(() => position(page)).toBeCloseTo(42, 1)
  await setTime(page, 8)
  await range.press('ArrowLeft')
  await expect.poll(() => position(page)).toBeLessThan(.2)
  await expect(main(page)).toHaveJSProperty('paused', true)
})

const recording = async (page: Page, direct = false) => {
  await playRecording(page)
  await pauseAt(page, 42)
  await page.evaluate(() => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,VIDEO="chunked"',
      'https://d3vd9lfkzbru3h.cloudfront.net/demo/chunked/index-dvr.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,VIDEO="720p"',
      'https://d3vd9lfkzbru3h.cloudfront.net/demo/720p/index-dvr.m3u8',
      '#EXT-X-STREAM-INF:RESOLUTION=640x360,VIDEO="360p"',
      'https://d3vd9lfkzbru3h.cloudfront.net/demo/360p/index-dvr.m3u8',
    ].join('\n')
    const playlist = ['#EXTM3U', '#EXT-X-TARGETDURATION:4', ...Array.from({ length: 24 }, (_, i) => '#EXTINF:4,\n' + i + '.ts')].join('\n')
    Object.assign(window, { downloadFixture: { master, playlist }, downloadedSegments: [] })
  })
  if (direct) await page.getByRole('button', { name: /^(Download|Choose recording range)$/ }).click()
  else {
    await button(page, 'Player settings').click()
    await button(page, 'Advanced').click()
    await button(page, 'Choose a range').click()
  }
  return page.getByRole('dialog', { name: 'Download video' })
}

test('filmstrip, presets, nudges and bitrate estimates agree, with no file transfer on save', async ({ page }) => {
  const dialog = await recording(page)
  await expect(dialog.locator('.range-strip img')).toHaveCount(7)
  expect(await dialog.locator('.range-strip img').evaluateAll(images =>
    new Set(images.map(image => (image as HTMLImageElement).style.transform)).size)).toBe(7)
  const start = dialog.getByLabel('Start time')
  const end = dialog.getByLabel('End time')
  await expect(start).toHaveValue('0:12')
  await expect(end).toHaveValue('0:42')
  await dialog.getByRole('button', { name: '1 min', exact: true }).click()
  await expect(end).toHaveValue('1:12')
  await dialog.getByRole('button', { name: 'Add one second to end' }).click()
  await expect(end).toHaveValue('1:13')
  await expect(dialog.getByLabel('End of selection')).toHaveValue('73')
  await expect(dialog).toContainText('1:01 · About 45.8 MB')
  await expect(dialog).toContainText('File from 0:12 to 1:16')
  const quality = dialog.getByLabel('Download quality')
  await quality.selectOption('2')
  await expect(dialog).toContainText('Size unknown')
  await quality.selectOption('1')
  await expect(dialog).toContainText('1:01 · About 22.9 MB')
  for (const width of [390, 320, 280]) {
    await page.setViewportSize({ width, height: 670 })
    expect(await dialog.locator('.sheet-body').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  }
  await dialog.getByRole('button', { name: 'Save selection' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(player(page).locator('.seek-track i[title="0:12 to 1:13"]')).toHaveCount(1)
  expect(await page.evaluate(() => Reflect.get(window, 'downloadedSegments'))).toEqual([])
})

test('a failed rendition keeps the previous download quality and estimate', async ({ page }) => {
  const dialog = await recording(page, true)
  const quality = dialog.getByLabel('Download quality')
  await expect(quality).toBeEnabled()
  await page.evaluate(() => { Reflect.get(window, 'downloadFixture').playlist = '#EXTM3U' })
  await quality.selectOption('1')
  await expect(dialog.getByRole('alert')).toContainText('Couldn’t load quality playlist.')
  await expect(quality).toHaveValue('0', { timeout: 1500 })
  await expect(dialog).toContainText('0:30 · About 22.9 MB')
})

test('Preview plays inside the recording editor and stops the original decoder at the cut', async ({ page }) => {
  const dialog = await recording(page)
  const original = await main(page).elementHandle()
  await dialog.getByLabel('Start of selection').fill('26')
  await expect(dialog.getByLabel('Start time')).toHaveValue('0:26')
  await dialog.getByLabel('End time').fill('0:44')
  await dialog.getByRole('button', { name: 'Set start to playhead' }).click()
  await expect(dialog.getByLabel('Start time')).toHaveValue('0:42')
  await expect(dialog).toContainText('0:02 · About 2.9 MB')
  await dialog.getByLabel('End time').fill('0:41')
  await expect(dialog.getByRole('button', { name: 'Download', exact: true })).toBeDisabled()
  await dialog.getByLabel('End time').fill('0:44')
  // hls.js moves the film on like this where it had to wait.
  await main(page).evaluate((video: HTMLVideoElement) => video.addEventListener('playing', () => { video.currentTime += .2 }, { once: true }))
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(dialog.getByRole('img', { name: 'Selection preview' })).toBeVisible()
  await expect.poll(() => position(page)).toBeGreaterThanOrEqual(43.9)
  await expect(main(page)).toHaveJSProperty('paused', true)
  expect(await position(page)).toBeLessThan(44.8)
  await expect(dialog.getByLabel('End time')).toHaveValue('0:44')
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click()
  await dialog.getByRole('button', { name: 'Stop preview' }).click()
  await expect(main(page)).toHaveJSProperty('paused', true)
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click()
  await main(page).evaluate((video: HTMLVideoElement) => { video.currentTime = 60 })
  await expect(dialog.getByRole('button', { name: 'Preview', exact: true })).toBeVisible()
  await expect.poll(() => position(page)).toBeGreaterThan(60.3)
  await expect(main(page)).toHaveJSProperty('paused', false)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(await original?.evaluate(video => video.isConnected)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'downloadedSegments'))).toEqual([])
})
