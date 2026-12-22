import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { serve } from './fixture'

const stubSocial = async (page: Page) => {
  let requests = 0
  await page.route(/\/assets\/dist-[\w-]+\.js$/, route => {
    requests++
    return route.fulfill({
      contentType: 'application/javascript',
      body: `
        const calls = Reflect.get(window, 'socialCalls') ?? [];
        Reflect.set(window, 'socialCalls', calls);
        export const social = {
          ask: async () => { calls.push({ type: 'ask' }); return { ready: true, activity: true, posts: [], asked: [] }; },
          onAccess: () => () => {},
          activity: () => ({
            set: payload => calls.push({ type: 'set', payload }),
            end: () => calls.push({ type: 'end' }),
          }),
          share: async payload => {
            calls.push({ type: 'share', payload });
            return Reflect.get(window, 'shareResult') ?? { ok: true, sent: true };
          },
        };
      `,
    })
  })
  return () => requests
}

const mockVodGql = async (page: Page) => {
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query } = req.postDataJSON() as { query: string }
    if (query.includes('query TallyVideo(')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            video: {
              id: '321',
              title: 'Morning Sketch',
              lengthSeconds: 24,
              viewCount: 500,
              publishedAt: '2026-01-10T12:00:00Z',
              game: { displayName: 'Art', slug: 'art' },
              owner: { id: '1', login: 'studio', displayName: 'Studio', roles: {} },
            },
            badges: [],
          },
        },
      })
    }
    return route.fulfill({ headers, json: { data: {} } })
  })
}

test('VOD live activity sends rich metadata, Watch on Tally button, and pause state updates without duplicates', async ({ page }) => {
  await serve(page, 'dist')
  await stubSocial(page)
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'mediaPage', true)
  })
  await mockVodGql(page)

  await page.goto('/#/video/321')
  const video = page.locator('.player video')
  await expect(video).toHaveJSProperty('paused', false)
  await expect(page.locator('h1')).toHaveText('Morning Sketch')

  await page.getByRole('button', { name: 'Watch together' }).click()
  await page.getByRole('button', { name: 'Show this on Social' }).click()
  await expect(page.getByRole('button', { name: 'Stop sharing activity' })).toBeVisible()

  const sets = () => page.evaluate(() =>
    ((Reflect.get(window, 'socialCalls') ?? []) as Array<{ type: string, payload?: unknown }>)
      .filter(entry => entry.type === 'set')
      .map(entry => entry.payload))

  await expect.poll(() => sets().then(items => items.length)).toBeGreaterThanOrEqual(1)
  const initialSets = await sets()
  expect(initialSets.at(-1)).toMatchObject({
    kind: 'watching',
    title: 'Morning Sketch',
    detail: 'Studio · Art',
    link: 'https://www.twitch.tv/videos/321',
    buttons: [{ label: 'Watch on Tally', url: 'https://tally.fkn.app/#/video/321' }],
    playback: { paused: false },
  })
  const countBeforePause = initialSets.length

  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect(video).toHaveJSProperty('paused', true)
  await expect.poll(() => sets().then(items => items.length)).toBe(countBeforePause + 1)
  const afterPause = await sets()
  expect(afterPause.at(-1)).toMatchObject({ playback: { paused: true } })
})

test('ending a recording in the floating chat window stops activity sharing', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Document Picture-in-Picture needs desktop Chromium')
  await serve(page, 'dist')
  await stubSocial(page)
  await page.addInitScript(() => {
    localStorage.setItem('tally.prefs', JSON.stringify({ overScreen: { enabled: true } }))
    Object.assign(window, { catalogPage: true, mediaPage: true })
  })
  await mockVodGql(page)
  await page.goto('/#/video/321')
  await expect(page.locator('.player .over-screen')).toBeAttached()
  await page.getByRole('button', { name: 'Watch together' }).click()
  await page.getByRole('button', { name: 'Show this on Social' }).click()
  await expect(page.getByText('Stop sharing activity')).toBeVisible()
  await page.keyboard.press('Escape')
  const [pip] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 4500 }),
    page.getByRole('button', { name: 'Picture in picture', exact: true }).click(),
  ])
  try {
    await pip.locator('.main-video').evaluate((v: HTMLVideoElement) => { v.currentTime = v.duration - .2 })
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'socialCalls').at(-1).type), { timeout: 2000 }).toBe('end')
  } finally { if (!pip.isClosed()) await pip.close() }
})

const shareLive = async (page: Page, open: number) => {
  await page.clock.install()
  await serve(page, 'dist')
  await stubSocial(page)
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await page.goto('/#/live/lake')
  const video = page.locator('.player .main-video')
  await expect(video).toHaveJSProperty('paused', false)
  await page.clock.fastForward(open)
  await page.getByRole('button', { name: 'Watch together' }).click()
  await page.getByRole('button', { name: 'Show this on Social' }).click()
  await expect(page.getByRole('button', { name: 'Stop sharing activity' })).toBeVisible()
  await page.keyboard.press('Escape')
  const last = () => page.evaluate(() => Reflect.get(window, 'socialCalls').at(-1))
  await expect.poll(last).toMatchObject({ type: 'set', payload: { playback: { paused: false } } })
  return { video, last }
}

test('a live stream shares the time since it was opened until a pause of two minutes', async ({ page }) => {
  const { last } = await shareLive(page, 600_000)
  const icon = page.locator('.player [aria-label="Sharing activity"]')
  const { playback } = (await last()).payload
  expect(playback).toEqual({ position: expect.any(Number), paused: false })
  expect(playback.position).toBeGreaterThanOrEqual(600)
  expect(playback.position).toBeLessThan(630)
  await page.clock.fastForward(300_000)
  await expect(icon).toBeAttached()
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect.poll(last).toMatchObject({ type: 'set', payload: { playback: { paused: true } } })
  await page.clock.fastForward(100_000)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(last).toMatchObject({ type: 'set', payload: { playback: { paused: false } } })
  expect((await last()).payload.playback.position).toBeGreaterThanOrEqual(1000)
  await page.clock.fastForward(100_000)
  await expect(icon).toBeAttached()
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect.poll(last).toMatchObject({ type: 'set', payload: { playback: { paused: true } } })
  await page.clock.fastForward(121_000)
  await expect.poll(last).toEqual({ type: 'end' })
  await expect(icon).toHaveCount(0)
})

test('a live stream that fails and turns out offline is no longer shared after two minutes', async ({ page }) => {
  const { video, last } = await shareLive(page, 60_000)
  await video.evaluate(v => v.dispatchEvent(new Event('error')))
  await expect.poll(last).toMatchObject({ type: 'set', payload: { playback: { paused: true } } })
  await page.evaluate(() => Reflect.set(window, 'playlistStatus', 404))
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.getByText('Channel is offline')).toBeVisible()
  // The player is gone, and the next one counts from zero.
  await expect.poll(last).toMatchObject({ type: 'set', payload: { playback: { position: 0, paused: true } } })
  await page.clock.fastForward(121_000)
  await expect.poll(last).toEqual({ type: 'end' })
})

test('Share via Social loads lazily on menu open, sends timestamped VOD URL, and reports blocked popups', async ({ page }) => {
  await serve(page, 'dist')
  const distLoads = await stubSocial(page)
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'mediaPage', true)
  })
  await mockVodGql(page)

  await page.goto('/#/video/321')
  const video = page.locator('.player video')
  await expect(video).toHaveJSProperty('paused', false)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await expect(page.locator('h1')).toHaveText('Morning Sketch')
  expect(distLoads()).toBe(0)

  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 12 })
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const button = page.getByRole('button', { name: 'Share via Social', exact: true })
  await expect(button).toBeVisible()
  expect(distLoads()).toBe(0)
  await button.click()

  await expect.poll(() => distLoads()).toBeGreaterThanOrEqual(1)
  await expect.poll(() => page.evaluate(() =>
    ((Reflect.get(window, 'socialCalls') ?? []) as Array<{ type: string, payload?: unknown }>)
      .find(entry => entry.type === 'share')?.payload ?? null)).toEqual({
    url: 'https://tally.fkn.app/#/video/321?t=12s',
    title: 'Morning Sketch',
  })

  await page.evaluate(() => Reflect.set(window, 'shareResult', { ok: false, reason: 'blocked' }))
  await button.click()
  await expect(page.locator('.flyout [role=status]')).toHaveText('Allow popups to share on Social.')
})
