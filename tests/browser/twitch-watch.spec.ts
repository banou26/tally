import { expect, test, type Page } from '@playwright/test'
import { picture, play, position } from './continuity'
import { choose, serve, slowEnd } from './fixture'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const option = (page: Page) => page.getByRole('switch', { name: 'Watch time and Drops' })
const frame = (page: Page) => page.locator('iframe[title="Twitch live channel"]')
const visits = (page: Page) => page.evaluate(() => Reflect.get(window, 'livePages') ?? [])
const open = async (page: Page, { cloud = false, guest = false, path = '/#/live/lake', sound = '' } = {}) => {
  if (!sound) {
    await serve(page, cloud ? 'dist' : 'build')
    await slowEnd(page)
  }
  await page.addInitScript(({ guest, cloud }) => {
    if (window !== top) return
    Object.assign(window, { channelPage: true, mediaPage: true, extensionMissing: cloud, fixtureReturning: !guest,
      fixtureGraphqlSubscriptions: [] })
    if (!guest) sessionStorage.setItem('tally.reconnect', cloud ? 'cloud' : '1')
  }, { guest, cloud })
  const visit = async () => {
    await channelInfo(page)
    await page.goto(path)
  }
  if (sound) await play(page, sound === 'break' ? {} : { start: 32, end: 36 }, visit)
  else await visit()
  if (!guest) await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
}
const channelInfo = (page: Page) => page.route('https://gql.twitch.tv/gql', route => {
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID,Content-Type' }
  if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
  const { variables, query } = route.request().postDataJSON()
  if (!query.includes('TallyChannel')) return route.fulfill({ headers, json: { data: {} } })
  const game = { displayName: variables.login === 'lake' ? 'Art' : 'Music', slug: variables.login === 'lake' ? 'art' : 'music' }
  return route.fulfill({ headers, json: { data: { user: { login: variables.login, stream: {
    type: 'live', title: 'An afternoon', createdAt: '2026-01-01T12:00:00Z', viewersCount: 1200, game,
  } } } } })
})
const enable = async (page: Page) => {
  await button(page, 'Settings').click()
  await expect(option(page)).toHaveAttribute('aria-checked', 'false')
  await option(page).click()
  await expect(option(page)).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
}
const tracker = (page: Page) => button(page, 'Watch time and Drops')
const elapsed = (page: Page) => tracker(page).locator('time')
const video = (page: Page) => page.locator('video.main-video')
const advance = async (page: Page) => {
  const start = await position(page)
  await expect.poll(() => position(page)).toBeGreaterThan(start + 1.25)
}
const hide = (page: Page, hidden: boolean) => page.evaluate(hidden => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}, hidden)
const state = (page: Page, value: string) => expect(tracker(page)).toHaveAttribute('data-tracking', value)
const locks = (page: Page) => page.evaluate(async () =>
  (await navigator.locks.query()).held?.filter(lock => lock.name === 'tally.twitch-watch').length)
const dropReads = (page: Page) => page.evaluate(() =>
  (Reflect.get(window, 'chatOperations') ?? []).filter((row: { name: string }) => row.name === 'TallyDrops').length)

for (const cloud of [false, true]) test('watch time leaves the same Tally player and chat running on ' + (cloud ? 'cloud' : 'native'), async ({ page }) => {
  await open(page, { cloud })
  await expect(video(page)).toHaveJSProperty('paused', false)
  const original = (await video(page).elementHandle())!
  const chat = (await page.locator('aside.chat').elementHandle())!
  await expect(tracker(page)).toHaveCount(0)
  expect(await dropReads(page)).toBe(0)
  await enable(page)
  await expect(video(page)).toHaveCount(1)
  expect(await original.evaluate(v => v.isConnected)).toBe(true)
  expect(await chat.evaluate(v => v.isConnected)).toBe(true)
  await expect(frame(page)).toHaveCount(0)
  await state(page, 'playing')
  await expect(elapsed(page)).not.toHaveText('0:00')
  await expect(tracker(page)).toContainText('12 / 30 min')
  expect(await dropReads(page)).toBe(1)
  await tracker(page).focus()
  await tracker(page).press('Enter')
  const panel = page.getByRole('dialog', { name: 'Drops & Rewards' })
  await expect(panel).toContainText('Brush')
  await expect(panel).toContainText('12 / 30 min')
  await page.keyboard.press('Escape')
  await expect(tracker(page)).toContainText('12 / 30 min')
  expect(await page.evaluate(() => Reflect.get(window, 'chatOperations').filter((op: { write: boolean }) => op.write))).toEqual([])
  await button(page, 'Settings').click()
  await option(page).click()
  await page.keyboard.press('Escape')
  await expect(tracker(page)).toHaveCount(0)
  await expect.poll(() => locks(page)).toBe(0)
  expect(await original.evaluate(v => v.isConnected)).toBe(true)
  expect(await visits(page)).toEqual([])
})

test('guests never open an account channel', async ({ page }) => {
  await open(page, { guest: true })
  await button(page, 'Settings').click()
  await expect(option(page)).toBeDisabled()
  expect(await visits(page)).toEqual([])
})

test('anonymous chat keeps Twitch watch time off for a signed-in viewer', async ({ page }) => {
  await choose(page, { chat: { anonymous: true } })
  await open(page)
  await button(page, 'Settings').click()
  await expect(option(page)).toBeDisabled()
  await expect(option(page)).toContainText('Turn off Anonymous chat first.')
  expect(await visits(page)).toEqual([])
})

test('blocked tab coordination disables only the switch', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { get() { throw new DOMException('Storage unavailable', 'SecurityError') } })
  })
  await open(page)
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  await button(page, 'Settings').click()
  await expect(option(page)).toBeDisabled()
  expect(await visits(page)).toEqual([])
})

test('the player keeps local time separate from new Twitch reward counts, including on phones', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.set(window, 'earned', 7)
    Reflect.set(window, 'accountOptions', { chat: { handle: (name: string) => name !== 'TallyDrops' ? undefined : {
      currentUser: { id: '42', inventory: { dropCampaignsInProgress: [
        { id: 'paint', name: 'Draw along', game: { displayName: 'Art' }, timeBasedDrops: [
          { id: 'poster', name: 'Poster', requiredMinutesWatched: 30, self: { currentMinutesWatched: Reflect.get(window, 'earned') } },
        ] },
      ] } },
    } } })
  })
  await open(page)
  await enable(page)
  const credited = tracker(page).locator('.watch-drop')
  await expect(credited).toHaveText('Twitch · 7 / 30 min')
  for (const width of [1440, 390, 280]) {
    await page.setViewportSize({ width, height: 880 })
    await tracker(page).focus()
    await expect(elapsed(page)).toBeInViewport({ ratio: .99 })
    await expect(credited).toBeInViewport({ ratio: .99 })
  }
  await expect(elapsed(page)).not.toHaveText('0:00')
  await expect(credited).toHaveText('Twitch · 7 / 30 min')
  await hide(page, true)
  await expect(credited).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window, 'earned', 10))
  await hide(page, false)
  await expect(credited).toHaveText('Twitch · 10 / 30 min')
  expect(await dropReads(page)).toBe(2)
})

test('a video without audio counts only while visible and advancing', async ({ page }) => {
  await open(page)
  await enable(page)
  await state(page, 'playing')
  await expect(elapsed(page)).toHaveText(/0:0[1-9]/)
  await video(page).evaluate(v => (v as HTMLVideoElement).pause())
  await state(page, 'paused')
  const paused = await elapsed(page).innerText()
  await video(page).evaluate(v => { (v as HTMLVideoElement).currentTime -= 4 })
  await page.waitForTimeout(1150)
  await expect(elapsed(page)).toHaveText(paused)
  await video(page).evaluate(v => (v as HTMLVideoElement).play())
  await expect(elapsed(page)).not.toHaveText(paused)
  await page.getByLabel('Volume', { exact: true }).fill('0.6')
  await expect(video(page)).toHaveJSProperty('muted', false)
  await hide(page, true)
  await state(page, 'paused')
  await expect.poll(() => locks(page)).toBe(0)
  const hidden = await elapsed(page).innerText()
  await page.waitForTimeout(1150)
  await expect(elapsed(page)).toHaveText(hidden)
  await hide(page, false)
  await state(page, 'playing')
  await expect(elapsed(page)).not.toHaveText(hidden)
})

test('background listening counts actual playback and refreshes Twitch progress only on return', async ({ page }) => {
  await open(page, { sound: 'live' })
  await page.getByLabel('Volume', { exact: true }).fill('0.55')
  await enable(page)
  await expect(tracker(page)).toContainText('12 / 30 min')
  await hide(page, true)
  await expect(tracker(page).locator('.watch-drop')).toHaveCount(0)
  await state(page, 'listening')
  await expect(elapsed(page)).not.toHaveText('0:00')
  expect(await locks(page)).toBe(1)
  const playing = await elapsed(page).innerText()
  await expect(elapsed(page)).not.toHaveText(playing)
  await button(page, 'Mute').click()
  await state(page, 'paused')
  await expect.poll(() => locks(page)).toBe(0)
  const muted = await elapsed(page).innerText()
  await advance(page)
  await expect(elapsed(page)).toHaveText(muted)
  await button(page, 'Unmute').click()
  await expect(elapsed(page)).not.toHaveText(muted)
  await video(page).evaluate((v: HTMLVideoElement) => { v.volume = 0 })
  await state(page, 'paused')
  expect(await dropReads(page)).toBe(1)
  await hide(page, false)
  await state(page, 'playing')
  await expect(tracker(page)).toContainText('12 / 30 min')
  expect(await dropReads(page)).toBe(2)
  expect(await page.evaluate(() => Reflect.get(window, 'chatOperations').filter((op: { write: boolean }) => op.write))).toEqual([])
})

test('a hidden listener makes no Twitch progress or bonus requests until returning', async ({ page }) => {
  await page.clock.install()
  await open(page, { sound: 'live' })
  await page.getByLabel('Volume', { exact: true }).fill('0.5')
  await enable(page)
  await expect(tracker(page)).toContainText('12 / 30 min')
  await expect(button(page, 'Channel Points balance')).toBeVisible()
  const checks = () => page.evaluate(() => Reflect.get(window, 'chatOperations')
    .filter((op: { name: string }) => op.name === 'TallyBonus').length)
  await hide(page, true)
  await state(page, 'listening')
  const seconds = () => elapsed(page).evaluate((node: HTMLTimeElement) => Number(node.dateTime.slice(2, -1)))
  const before = await seconds()
  await page.clock.fastForward(61_000)
  await expect.poll(seconds).toBeGreaterThan(before)
  expect(await seconds() - before).toBeLessThan(10)
  expect(await dropReads(page)).toBe(1)
  expect(await checks()).toBe(0)
  await hide(page, false)
  await expect.poll(() => dropReads(page)).toBe(2)
  await expect.poll(checks).toBe(1)
})

test('leaving the page releases the listening lock until the page returns', async ({ page }) => {
  await open(page, { sound: 'live' })
  await page.getByLabel('Volume', { exact: true }).fill('0.5')
  await enable(page)
  await hide(page, true)
  await state(page, 'listening')
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  await state(page, 'paused')
  await video(page).evaluate(node => node.dispatchEvent(new Event('volumechange')))
  await expect.poll(() => locks(page)).toBe(0)
  await state(page, 'paused')
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await state(page, 'listening')
  await expect(elapsed(page)).not.toHaveText('0:00')
})

test('a hidden break counts the moving picture that owns the audio, and stops when paused', async ({ page }) => {
  await open(page, { sound: 'break' })
  await page.getByLabel('Volume', { exact: true }).fill('0.55')
  await enable(page)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(video(page)).toHaveJSProperty('muted', true)
  await hide(page, true)
  const start = await elapsed(page).innerText()
  await expect(elapsed(page)).not.toHaveText(start)
  await video(page).evaluate((v: HTMLVideoElement) => v.pause())
  await state(page, 'paused')
  await expect.poll(() => locks(page)).toBe(0)
  const paused = await elapsed(page).innerText()
  await page.waitForTimeout(1150)
  await expect(elapsed(page)).toHaveText(paused)
})

test('a hidden mini player keeps the clock until muted, then another tab can count', async ({ page, context }) => {
  await open(page, { sound: 'live' })
  await page.getByLabel('Volume', { exact: true }).fill('0.55')
  await enable(page)
  await state(page, 'playing')
  const second = await context.newPage()
  try {
    await open(second)
    await enable(second)
    await state(second, 'waiting')
    const initial = await elapsed(page).innerText()
    await page.locator('.player').press('i')
    await expect(page.locator('.watch.mini')).toBeVisible()
    await expect(tracker(page)).toBeHidden()
    await hide(page, true)
    await advance(page)
    await state(second, 'waiting')
    expect(await dropReads(second)).toBe(0)
    await button(page, 'Mute').click()
    await state(second, 'playing')
    await button(page, 'Return to channel').click()
    await state(page, 'paused')
    await expect(elapsed(page)).not.toHaveText(initial)
    await hide(page, false)
    await state(page, 'waiting')
    await second.close()
    await state(page, 'playing')
  } finally { if (!second.isClosed()) await second.close() }
})

test('a second tab can play but cannot count time until the first releases it', async ({ page, context }) => {
  await open(page)
  await enable(page)
  await state(page, 'playing')
  const second = await context.newPage()
  try {
    await open(second)
    await enable(second)
    await state(second, 'waiting')
    await expect(video(second)).toHaveJSProperty('paused', false)
    await expect(elapsed(second)).toHaveText('0:00')
    expect(await dropReads(second)).toBe(0)
    await hide(page, true)
    await state(second, 'playing')
    await expect(elapsed(second)).not.toHaveText('0:00')
    await hide(page, false)
    await state(page, 'waiting')
    await second.close()
    await state(page, 'playing')
  } finally { if (!second.isClosed()) await second.close() }
})

test('changing channel resets the timer and never carries a reward to a different game', async ({ page }) => {
  await open(page)
  await enable(page)
  await expect(tracker(page)).toContainText('12 / 30 min')
  await expect(elapsed(page)).toHaveText(/0:0[2-9]/)
  await page.evaluate(() => { location.hash = '#/live/studio' })
  await expect(page.locator('.toolbar').getByText('Music', { exact: true })).toBeAttached()
  await expect(elapsed(page)).toHaveText(/0:0[01]/)
  await expect.poll(() => dropReads(page)).toBeGreaterThanOrEqual(2)
  await expect(tracker(page)).not.toContainText('12 / 30 min')
  await page.evaluate(() => { location.hash = '#/video/401' })
  await expect(tracker(page)).toHaveCount(0)
  await expect.poll(() => locks(page)).toBe(0)
  expect(await visits(page)).toEqual([])
})

test('logging out clears the switch, timer and reward details', async ({ page }) => {
  await open(page)
  await enable(page)
  await state(page, 'playing')
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await expect(button(page, 'Sign in')).toBeVisible()
  await expect(tracker(page)).toHaveCount(0)
  await expect.poll(() => locks(page)).toBe(0)
  await button(page, 'Settings').click()
  await expect(option(page)).toHaveAttribute('aria-checked', 'false')
  await expect(option(page)).toBeDisabled()
})

test('reloading a signed-in tab never restarts tracking', async ({ page }) => {
  await open(page)
  await enable(page)
  await state(page, 'playing')
  await page.reload()
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  await expect(video(page)).toHaveJSProperty('paused', false)
  await expect(tracker(page)).toHaveCount(0)
  expect(await dropReads(page)).toBe(0)
  await button(page, 'Settings').click()
  await expect(option(page)).toHaveAttribute('aria-checked', 'false')
})

test('a failed progress read does not stop playback or credit the local clock to Twitch', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'accountOptions', { chat: { handle: (name: string) => {
    if (name === 'TallyDrops') throw Error('Inventory unavailable')
  } } }))
  await open(page)
  await enable(page)
  await expect.poll(() => dropReads(page)).toBe(1)
  await expect(elapsed(page)).toHaveText(/0:0[1-9]/)
  await expect(tracker(page)).not.toContainText('min')
  await expect(video(page)).toHaveJSProperty('paused', false)
  await expect(frame(page)).toHaveCount(0)
})
