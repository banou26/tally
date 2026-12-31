import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { choose, serve } from './fixture'
import { allow, calls, closeSocial, flip, partySwitch, shareSwitch, sharingIcon, showing, shown, stubSocial, tellSocial } from './social'

const mockVodGql = async (page: Page, details?: Promise<void>) => {
  await page.route('https://gql.twitch.tv/gql', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query } = req.postDataJSON() as { query: string }
    if (query.includes('query TallyVideo(')) {
      await details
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

const openVod = async (page: Page) => {
  await page.addInitScript(() => { Object.assign(window, { catalogPage: true, mediaPage: true }) })
  await mockVodGql(page)
  await page.goto('/#/video/321')
  const video = page.locator('.player .main-video')
  await expect(video).toHaveJSProperty('paused', false)
  await expect(page.locator('h1')).toHaveText('Morning Sketch')
  return video
}

test('with the switch on, a recording is shared by itself with its details, and a pause updates it once', async ({ page }) => {
  await serve(page, 'dist')
  await stubSocial(page)
  await choose(page, { shareActivity: true })
  const video = await openVod(page)
  await expect.poll(() => showing(page)).toMatchObject({
    kind: 'watching',
    title: 'Morning Sketch',
    detail: 'Studio · Art',
    link: 'https://www.twitch.tv/videos/321',
    buttons: [{ label: 'Watch on Tally', url: 'https://tally.fkn.app/#/video/321' }],
    playback: { paused: false },
  })
  await video.evaluate((v: HTMLVideoElement) => { v.playbackRate = .5 })
  await expect.poll(() => showing(page)).toMatchObject({ playback: { duration: 24, rate: .5 } })
  const before = (await shown(page)).length
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect(video).toHaveJSProperty('paused', true)
  await expect.poll(async () => (await shown(page)).length).toBe(before + 1)
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 12 })
  await expect.poll(() => showing(page)).toMatchObject({ playback: { position: 12, paused: true } })
  expect((await calls(page)).every(call => call.type === 'set')).toBe(true)
})

test('details that come after the start of a recording are added to its activity', async ({ page }) => {
  await serve(page, 'dist')
  await stubSocial(page)
  await choose(page, { shareActivity: true })
  await page.addInitScript(() => { Object.assign(window, { catalogPage: true, mediaPage: true }) })
  const details = Promise.withResolvers<void>()
  await mockVodGql(page, details.promise)
  await page.goto('/#/video/321')
  await expect.poll(() => showing(page)).toMatchObject({ title: 'Video 321', detail: 'Twitch', playback: { paused: false } })
  details.resolve()
  await expect.poll(() => showing(page)).toMatchObject({ title: 'Morning Sketch', detail: 'Studio · Art' })
})

test('nothing is shared or even loaded without the switch, whatever Social allows', async ({ page }) => {
  await serve(page, 'dist')
  const loads = await stubSocial(page)
  await openVod(page)
  expect(loads()).toBe(0)
  await page.getByRole('button', { name: 'Watch together' }).click()
  await expect(shareSwitch(page)).toBeEnabled()
  await expect(shareSwitch(page)).not.toBeChecked()
  await expect(partySwitch(page)).toHaveCount(0)
  expect(await calls(page)).toEqual([])
  // Social allowed it before, so there is nothing to ask.
  await flip(shareSwitch(page), true)
  await expect.poll(() => showing(page)).toMatchObject({ title: 'Morning Sketch' })
  expect((await calls(page)).some(call => call.type === 'ask')).toBe(false)
  await page.reload()
  await expect.poll(() => showing(page)).toMatchObject({ title: 'Morning Sketch' })
})

test('a direct video is never shared', async ({ page }) => {
  await serve(page, 'dist')
  const loads = await stubSocial(page)
  await choose(page, { shareActivity: true, autoWatchTogether: true })
  await page.goto('/')
  const field = page.getByRole('combobox', { name: /Channel or Twitch link/ })
  await field.fill('https://media.test/tiles.mp4?example=unsaved')
  await field.press('Enter')
  await expect(page.locator('.player .main-video')).toHaveJSProperty('paused', false)
  await expect.poll(loads).toBe(1)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  expect(await calls(page)).toEqual([])
  await expect(sharingIcon(page)).toHaveCount(0)
})

test('ending a recording in native PiP takes the activity down', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native video PiP requires Chromium in this suite')
  await serve(page, 'dist')
  await stubSocial(page)
  await choose(page, { shareActivity: true, overScreen: { enabled: true } })
  await openVod(page)
  await expect(page.locator('.player .over-screen')).toBeAttached()
  await expect.poll(() => showing(page)).toMatchObject({ title: 'Morning Sketch' })
  await page.getByRole('button', { name: 'Picture in picture', exact: true }).click()
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.className)).toBe('pip-mirror')
  expect(page.context().pages()).toHaveLength(1)
  await page.locator('.main-video').evaluate((v: HTMLVideoElement) => { v.currentTime = v.duration - .2 })
  await expect.poll(() => showing(page)).toBeNull()
  await page.evaluate(() => document.exitPictureInPicture())
})

const states = [
  { discord: 'connected', text: 'Connected', action: 'Discord settings' },
  { discord: 'paused', text: 'Paused', action: 'Discord settings' },
  { discord: 'disconnected', text: 'Not connected', action: 'Connect' },
  { discord: 'expired', text: 'Sign-in expired', action: 'Reconnect' },
]
test('Settings and the party panel show where friends and Discord stand and open the page that changes it', async ({ page }) => {
  await serve(page, 'dist')
  await stubSocial(page)
  await choose(page, { shareActivity: true })
  await page.goto('/#/video/123')
  for (const place of ['Settings', 'Watch together']) {
    const dialog = page.getByRole('dialog', { name: place })
    if (place === 'Settings') {
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await dialog.getByRole('button', { name: 'Playback', exact: true }).click()
    } else await page.getByRole('button', { name: place }).click()
    await expect(shareSwitch(page)).toBeChecked()
    await tellSocial(page, { activity: false, integrations: { discord: 'expired' } })
    await expect(dialog.getByRole('button', { name: 'Allow it on Social.' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Reconnect' })).toHaveCount(0)
    // Social cannot always tell where Discord stands. The line keeps its place, so that nothing below it moves.
    await tellSocial(page, { activity: true, integrations: {} })
    await expect(dialog.locator('.activity-state')).toBeEmpty()
    const { y } = (await partySwitch(page).boundingBox())!
    const actions = async () => (await calls(page)).filter(c => c.type === 'setup' || c.type === 'reconnect')
    for (const { discord, text, action } of states) {
      const before = await actions()
      await tellSocial(page, { integrations: { discord } })
      const state = dialog.locator('.activity-state [role=status]')
      await expect(state).toHaveText(text)
      await (discord === 'expired' ? expect(state) : expect(state).not).toHaveCSS('color', 'rgb(255, 188, 133)')
      expect((await partySwitch(page).boundingBox())!.y).toBe(y)
      expect(await actions()).toEqual(before)
      await dialog.getByRole('button', { name: action, exact: true }).click()
      expect(await actions()).toEqual([...before, discord === 'expired' || discord === 'disconnected'
        ? { type: 'reconnect', payload: 'discord' } : { type: 'setup', payload: 'integrations' }])
    }
    await tellSocial(page, { integrations: { discord: 'connected' } })
    await expect(dialog.getByRole('group', { name: 'Discord' })).toContainText('Connected')
    await expect(dialog.getByRole('button', { name: 'Reconnect' })).toHaveCount(0)
    // A Social that does not tell whether friends see it gets no guess.
    const friends = dialog.getByRole('group', { name: 'Friends on Social' })
    await expect(friends).toHaveCount(0)
    for (const [shownToFriends, text, action] of [[false, 'Off', 'Turn on'], [true, 'On', 'Change']] as const) {
      await tellSocial(page, { shownToFriends })
      await expect(friends.getByRole('status')).toHaveText(text)
      await friends.getByRole('button', { name: action, exact: true }).click()
      expect((await calls(page)).at(-1)).toEqual({ type: 'setup', payload: 'apps' })
    }
    await expect(dialog.getByRole('group', { name: 'Discord' })).toBeVisible()
    await tellSocial(page, { shownToFriends: undefined })
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  }
})

test('the switches work in Settings without a video too, and a reload keeps them', async ({ page }) => {
  await serve(page, 'dist')
  await stubSocial(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Playback', exact: true }).click()
  await flip(shareSwitch(page), true)
  await flip(partySwitch(page), true)
  await page.reload()
  await page.getByRole('button', { name: 'Watch together' }).click()
  await expect(shareSwitch(page)).toBeChecked()
  await expect(partySwitch(page)).toBeChecked()
})

test('sharing can be turned off while Social does not answer, and on only after it did', async ({ page }) => {
  await serve(page, 'dist')
  await stubSocial(page, null)
  await choose(page, { shareActivity: true })
  await page.goto('/#/video/123')
  await page.getByRole('button', { name: 'Watch together' }).click()
  await flip(shareSwitch(page), false)
  await expect(shareSwitch(page)).toBeDisabled()
  // Social's window leads to a sign-in as well.
  await tellSocial(page, { ready: false, reason: 'signed-out' })
  await flip(shareSwitch(page), true)
  expect((await calls(page)).filter(call => call.type === 'ask')).toEqual([{ type: 'ask', payload: { activity: true } }])
})

test('nothing is shared when the switch goes off while Social still loads', async ({ page }) => {
  await serve(page, 'dist')
  await stubSocial(page)
  const loaded = Promise.withResolvers<void>()
  await page.route(/\/assets\/dist-[\w-]+\.js$/, async route => {
    await loaded.promise
    await route.fallback()
  })
  await choose(page, { shareActivity: true })
  await openVod(page)
  await page.getByRole('button', { name: 'Watch together' }).click()
  await flip(shareSwitch(page), false)
  await expect(shareSwitch(page)).toBeDisabled()
  loaded.resolve()
  await expect(shareSwitch(page)).toBeEnabled()
  expect(await calls(page)).toEqual([])
})

test('without Social the switch says so and can only be turned off', async ({ page }) => {
  await serve(page, 'dist')
  await page.route(/\/assets\/dist-[\w-]+\.js$/, route => route.abort())
  await choose(page, { shareActivity: true })
  await page.goto('/#/video/123')
  await page.getByRole('button', { name: 'Watch together' }).click()
  await expect(page.locator('.activity-state')).toHaveText('Social is not available right now. Try again later.')
  await flip(shareSwitch(page), false)
  await expect(shareSwitch(page)).toBeDisabled()
})

test('the switch says what Social still needs, and goes off after a refusal', async ({ page }) => {
  await serve(page, 'dist')
  await stubSocial(page, { ready: true, activity: false })
  await page.goto('/#/video/123')
  await page.getByRole('button', { name: 'Watch together' }).click()
  const state = page.locator('.activity-state')
  await flip(shareSwitch(page), true)
  await state.getByRole('button', { name: 'Allow it on Social.' }).click()
  expect((await calls(page)).at(-1)).toEqual({ type: 'setup', payload: 'apps' })
  // Closing Social's window without an answer is no refusal.
  await tellSocial(page, { asked: ['activity'] })
  await closeSocial(page)
  await expect(shareSwitch(page)).toBeChecked()
  await flip(shareSwitch(page), false)
  await expect(state).toHaveCount(0)
  await flip(shareSwitch(page), true)
  await tellSocial(page, { asked: [] })
  await closeSocial(page)
  await expect(shareSwitch(page)).not.toBeChecked()
  await flip(shareSwitch(page), true)
  await allow(page)
  await expect(state).toBeEmpty()
  await expect(shareSwitch(page)).toBeChecked()
  for (const [reason, text] of [
    ['signed-out', 'Sign in to an FKN account first.'],
    ['locked', 'The FKN account’s storage is locked on this device.'],
    ['unavailable', 'Social is not available right now. Try again later.'],
  ] as const) {
    await tellSocial(page, { ready: false, reason })
    await expect(state).toHaveText(text)
    await expect(shareSwitch(page)).toBeChecked()
  }
  await tellSocial(page, { ready: false, reason: 'setup' })
  await state.getByRole('button', { name: 'Pick a name on Social first.' }).click()
  expect((await calls(page)).at(-1)).toEqual({ type: 'setup' })
})

/** A finished playlist is read once. A jump of the clock would time out one that is being read again. */
const shareLive = async (page: Page, open: number) => {
  await page.clock.install()
  await serve(page, 'dist')
  await stubSocial(page)
  await choose(page, { shareActivity: true })
  await page.addInitScript(() => Object.assign(window, { channelPage: true, broadcastEnded: true }))
  await page.goto('/#/live/lake')
  const video = page.locator('.player .main-video')
  await expect(video).toHaveJSProperty('paused', false)
  await expect.poll(() => showing(page)).toMatchObject({ playback: { paused: false } })
  await page.clock.fastForward(open)
  return video
}

test('a live stream shares the time since it was opened, and hides after a pause of two minutes', async ({ page }) => {
  await shareLive(page, 700_000)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect.poll(async () => (await showing(page))?.playback).toEqual({ position: expect.any(Number), paused: true })
  const { position } = (await showing(page))!.playback
  expect(position).toBeGreaterThanOrEqual(700)
  expect(position).toBeLessThan(730)
  await page.clock.fastForward(121_000)
  await expect.poll(() => showing(page)).toBeNull()
  await expect(sharingIcon(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => showing(page)).toMatchObject({ playback: { paused: false } })
  expect((await showing(page))!.playback.position).toBeGreaterThanOrEqual(821)
  await expect(sharingIcon(page)).toBeAttached()
})

test('a live stream that fails and turns out offline is no longer shared after two minutes', async ({ page }) => {
  const video = await shareLive(page, 60_000)
  await video.evaluate(v => v.dispatchEvent(new Event('error')))
  await expect.poll(() => showing(page)).toMatchObject({ playback: { paused: true } })
  await page.evaluate(() => Reflect.set(window, 'playlistStatus', 404))
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.getByText('Channel is offline')).toBeVisible()
  // The player is gone, and the next one counts from zero.
  await expect.poll(() => showing(page)).toMatchObject({ playback: { position: 0, paused: true } })
  await page.clock.fastForward(121_000)
  await expect.poll(() => showing(page)).toBeNull()
})

test('Share via Social loads lazily on menu open, sends timestamped VOD URL, and reports blocked popups', async ({ page }) => {
  await serve(page, 'dist')
  const loads = await stubSocial(page)
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'mediaPage', true)
  })
  await mockVodGql(page)

  await page.goto('/#/video/321')
  const video = page.locator('.main-video')
  await expect(video).toHaveJSProperty('paused', false)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await expect(page.locator('h1')).toHaveText('Morning Sketch')
  expect(loads()).toBe(0)

  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 12 })
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const button = page.getByRole('button', { name: 'Share via Social', exact: true })
  await expect(button).toBeVisible()
  expect(loads()).toBe(0)
  await button.click()

  await expect.poll(() => loads()).toBeGreaterThanOrEqual(1)
  await expect.poll(async () => (await calls(page)).find(call => call.type === 'share')?.payload).toEqual({
    url: 'https://tally.fkn.app/#/video/321?t=12s',
    title: 'Morning Sketch',
  })

  await page.evaluate(() => Reflect.set(window, 'shareResult', { ok: false, reason: 'blocked' }))
  await button.click()
  await expect(page.locator('.flyout [role=status]')).toHaveText('Allow popups to share on Social.')
})
