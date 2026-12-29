import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { invite as code, anotherInvite } from '../fixtures/party'
import { androidBack, choose, reloadDocument, serve, slowEnd } from './fixture'
import { allow, calls, flip, partySwitch, shareSwitch, sharingIcon, showing, shown, stubSocial, tellSocial } from './social'

// Only the FKN room transport is simulated. Each page has its own app, Watch Together and decoder.
// `present` says who has a place in the room, and the first one opened it.
const rooms = async (leader: Page, guest: Page, guestBuild = 'dist', mediaDir?: string) => {
  const traffic: { from: string, text: string }[] = []
  let seq = 0
  const setup = async (page: Page, id: string) => {
    await serve(page, page === guest ? guestBuild : 'dist', false, mediaDir)
    await page.exposeFunction('broadcast', async (text: string) => {
      traffic.push({ from: id, text })
      const message = { seq: ++seq, from: id, at: Date.now(), text }
      await Promise.all([leader, guest].map(p => p.evaluate(value =>
        Reflect.get(window, 'receive')?.({ type: 'message', message: value }), message)))
    })
    await page.route(/\/assets\/rooms-[\w-]{8}\.js$/, route => route.fulfill({
      contentType: 'text/javascript',
      body: `
        const member = id => ({ id, maxMessageBytes: 4096, permissions: {} })
        const listeners = new Set()
        const present = window.present || ['host', 'guest']
        window.receive = event => { for (const listen of listeners) listen(event) }
        const room = {
          id: 'test', self: member('${id}'), owner: present[0],
          invite: ${JSON.stringify(code)},
          on: async listener => { listeners.add(listener); return () => listeners.delete(listener) },
          send: window.broadcast, leave: async () => { window.left = true }, closed: new Promise(() => {}),
          remove: async memberId => {
            if ('${id}' !== 'host' || memberId === 'host') throw Error('Wrong member')
            window.removals = (window.removals || 0) + 1
            window.receive({ type: 'left', id: memberId })
          },
          members: async () => present.map(member),
        }
        export const create = async () => { window.created = (window.created || 0) + 1; return room }
        export const join = async code => {
          window.joined = code
          if (code === room.invite) return room
          throw Error()
        }
      `,
    }))
  }
  await setup(leader, 'host')
  await setup(guest, 'guest')
  return traffic
}

const start = async (page: Page) => {
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => page.locator('.main-video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
}

const open = (page: Page) => page.getByRole('button', { name: 'Watch together' }).click()
const close = (page: Page) => page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
const state = (page: Page) => page.locator('.main-video').evaluate((v: HTMLVideoElement) => ({
  time: v.currentTime, paused: v.paused, speed: v.playbackRate,
}))
const sleepTimer = async (page: Page) => {
  await page.locator('.player').hover()
  await page.getByRole('button', { name: 'Player settings' }).click()
  await page.getByRole('button', { name: 'Advanced' }).click()
  return page.getByLabel('Sleep timer', { exact: true })
}
/** Only the sleep timer gets short. With a clock that runs ahead, a guest would not believe what the host reports. */
const shortSleep = (page: Page) => page.addInitScript(() => {
  const wait = window.setTimeout.bind(window)
  window.setTimeout = ((act: () => void, ms = 0) => wait(act, ms > 800_000 ? 500 : ms)) as typeof setTimeout
})
const asleep = (page: Page) => page.getByText('Sleep timer paused playback')
const fallAsleep = async (page: Page) => {
  await (await sleepTimer(page)).selectOption('15')
  await page.keyboard.press('Escape')
  await expect(asleep(page)).toBeVisible()
  const then = await state(page)
  expect(then.paused).toBe(true)
  return then
}
/** The host plays a recording, and the guest comes in by the party's link. */
const watchAlong = async (page: Page, guest: Page) => {
  for (const member of [page, guest]) await member.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await page.goto('/#/video/123')
  await open(page)
  await page.getByText('Start a party').click()
  await expect(page.getByText('Leave party')).toBeVisible()
  await close(page)
  await guest.goto('https://tally.test/party#' + code)
  await expect.poll(() => state(guest)).toMatchObject({ paused: false })
}
const visit = async (page: Page, input: string) => {
  await page.getByLabel('Channel or Twitch link').fill(input)
  await page.getByLabel('Channel or Twitch link').press('Enter')
}

test('starting Watch Together stops watch-time tracking and keeps the Tally player', async ({ page, context }) => {
  const guest = await context.newPage()
  try {
    await rooms(page, guest)
    await page.addInitScript(() => {
      if (window !== top) return
      sessionStorage.setItem('tally.reconnect', '1')
      Object.assign(window, { fixtureReturning: true, mediaPage: true, present: ['host'] })
    })
    await page.goto('/#/live/lake')
    await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
    const settings = page.getByRole('button', { name: 'Settings', exact: true })
    const option = page.getByRole('switch', { name: 'Watch time and Drops' })
    await settings.click()
    await option.click()
    await page.keyboard.press('Escape')
    const tracker = page.getByRole('button', { name: 'Watch time and Drops' })
    await expect(tracker).toBeAttached()
    await open(page)
    await page.getByText('Start a party').click()
    await expect(page.getByText('Leave party')).toBeVisible()
    await expect(tracker).toHaveCount(0)
    await expect(page.locator('video.main-video')).toHaveCount(1)
    await page.getByText('Leave party').click()
    await expect(page.getByText('Start a party')).toBeVisible()
    await close(page)
    await settings.click()
    await expect(option).toHaveAttribute('aria-checked', 'false')
    await expect(option).toBeEnabled()
    await expect(tracker).toHaveCount(0)
  } finally { await guest.close() }
})

test('party chat uses verified Social names, stays separate from Twitch and clears on leaving', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    const traffic = await rooms(page, guest)
    for (const member of [page, guest]) {
      await stubSocial(member, { ready: true, activity: false, friends: true }, `room => {
        if (room.id !== 'test') throw Error()
        let linked = true
        const picture = URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>'], { type: 'image/svg+xml' }))
        return {
          of: id => ({ memberId: id, self: id === room.self.id, person: linked && id === 'host'
            ? { name: 'river', displayName: 'River Sky', friend: true, picture } : null }),
          on: listener => { window.forgetPerson = () => { linked = false; listener() }; return () => delete window.forgetPerson },
          end: () => { URL.revokeObjectURL(picture); window.presenceEnded = true },
        }
      }`)
      await slowEnd(member)
      await member.addInitScript(() => Reflect.set(window, 'channelPage', true))
      await member.goto('https://tally.test/#/live/lake')
      await expect(member.locator('.main-video')).toHaveJSProperty('paused', false)
      await open(member)
    }
    await page.getByText('Start a party').click()
    const code = await page.getByLabel('Invite link').inputValue()
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    const roster = guest.getByRole('list', { name: 'Who controls playback?' })
    await expect(roster).toContainText('River Sky', { timeout: 2200 })
    await expect(roster).toContainText('@river · Friend')
    await expect(roster.locator('img')).toHaveCount(1)
    await guest.getByRole('button', { name: 'Party chat', exact: true }).click()
    await expect(guest.getByRole('dialog', { name: 'Watch together' })).not.toBeVisible()
    await guest.getByLabel('Show party messages over video').check()
    await guest.getByRole('button', { name: 'Close party chat' }).click()
    await page.getByRole('button', { name: 'Party chat', exact: true }).click()
    const draft = page.getByRole('textbox', { name: 'Message your party' })
    await draft.fill('Meet at the bridge')
    expect(JSON.stringify(traffic)).not.toContain('Meet at the bridge')
    await draft.press('Enter')
    const overlay = guest.locator('.player .screen-message')
    await expect(overlay).toContainText('River Sky')
    await expect(overlay).toContainText('Meet at the bridge')
    await expect(guest.locator('.chat .chat-text')).toHaveCount(0)
    const openChat = guest.getByRole('button', { name: 'Open party chat' })
    const chatBox = (await guest.locator('aside.chat').boundingBox())!
    const bubble = (await openChat.boundingBox())!
    expect(bubble.x + bubble.width).toBeLessThanOrEqual(chatBox.x)
    await openChat.click()
    const log = guest.getByRole('log', { name: 'Party messages' })
    await expect(log.getByText('Meet at the bridge')).toHaveCount(1)
    await expect(log).toContainText('River Sky')
    await guest.evaluate(() => Reflect.get(window, 'forgetPerson')())
    await expect(log).not.toContainText('River Sky')
    await expect(overlay).toHaveCount(0)
    await guest.locator('.player').press('i')
    await expect(guest.locator('.watch.mini')).toBeVisible()
    await draft.fill('Still in the party')
    await draft.press('Enter')
    await expect(guest.locator('.watch.mini .over-screen[data-party]')).toContainText('Still in the party')
    await expect(guest.locator('.watch.mini aside.chat')).toHaveCount(0)
    await guest.getByRole('button', { name: 'Return to channel' }).click()
    await expect(log).toContainText('Still in the party')
    await guest.setViewportSize({ width: 320, height: 600 })
    await expect(guest.getByLabel('Message your party')).toBeInViewport({ ratio: 1 })
    await guest.getByLabel('Message your party').fill('unsent')
    await guest.getByRole('button', { name: 'Close party chat' }).click()
    await openChat.click()
    await expect(guest.getByLabel('Message your party')).toHaveValue('unsent')
    await guest.keyboard.press('Escape')
    await expect(openChat).toBeVisible()
    await open(guest)
    await expect(roster).not.toContainText('@river · Friend')
    await expect(roster.locator('img')).toHaveCount(0)
    await guest.getByText('Leave party').click()
    await expect(guest.getByRole('button', { name: 'Open party chat' })).toHaveCount(0)
    await expect.poll(() => guest.evaluate(() => Reflect.get(window, 'presenceEnded'))).toBe(true)
    await expect(overlay).toHaveCount(0)
    expect(JSON.stringify(traffic)).not.toMatch(/River Sky|unsent|blob:/)
    expect(await guest.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(/Meet at the bridge|unsent|River Sky/)
  } finally { await guest.close() }
})

test('an open party offers to show friends from Social, also without a name there, and asks only when pressed', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest)
    await stubSocial(page)
    await page.goto('/#/video/123')
    const friends = page.getByRole('button', { name: 'Show friends from Social' })
    await open(page)
    await expect(shareSwitch(page)).toBeEnabled()
    await expect(friends).toHaveCount(0)
    await page.getByText('Start a party').click()
    await expect(friends).toBeVisible()
    await tellSocial(page, { ready: false, reason: 'unavailable' })
    await expect(friends).toHaveCount(0)
    for (const reason of ['signed-out', 'locked', 'setup']) {
      await tellSocial(page, { reason })
      await expect(friends).toBeVisible()
    }
    expect(await calls(page)).toEqual([])
    await friends.click()
    expect(await calls(page)).toEqual([{ type: 'ask', payload: { friends: true } }])
    await tellSocial(page, { ready: true, friends: true, asked: [] })
    await expect(friends).toHaveCount(0)
    await tellSocial(page, { friends: false })
    await expect(friends).toBeVisible()
    expect(await calls(page)).toHaveLength(1)
  } finally { await guest.close() }
})

const invitation = 'https://tally.fkn.app/party#' + code
const invited = { link: invitation, buttons: [{ label: 'Join Watch together', url: invitation }] }
const recording = { link: 'https://www.twitch.tv/videos/123', buttons: [{ label: 'Watch on Tally', url: 'https://tally.fkn.app/#/video/123' }] }
const created = (page: Page) => page.evaluate(() => Reflect.get(window, 'created') ?? 0)
const left = (page: Page) => page.evaluate(() => Reflect.get(window, 'left') ?? false)

test('sharing opens one opt-in party only after Allow, its link joins it and a withdrawal ends it', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest, 'build')
    await stubSocial(page, { ready: true, activity: false })
    await page.goto('/#/video/123')
    await start(page)
    await open(page)
    await flip(shareSwitch(page), true)
    await flip(partySwitch(page), true)
    await expect(sharingIcon(page)).toHaveCount(0)
    expect(await created(page)).toBe(0)
    expect(await shown(page)).toEqual([])
    await allow(page)
    await expect(page.getByText('Leave party')).toBeVisible()
    await expect(sharingIcon(page)).toBeAttached()
    await expect.poll(() => showing(page)).toMatchObject(invited)
    expect(await created(page)).toBe(1)
    expect(await page.evaluate(() => localStorage.getItem('tally.prefs'))).not.toContain('studio')
    // On a small phone the panel scrolls, and the people in it stay in sight.
    const viewport = page.viewportSize()!
    await page.setViewportSize({ width: 320, height: 568 })
    expect(await page.locator('.party-roster').evaluate(list => list.scrollHeight - list.clientHeight)).toBe(0)
    await page.setViewportSize(viewport)
    await guest.goto('https://tally.test/party#' + code)
    await expect(guest).toHaveURL('https://tally.test/#/video/123')
    await start(guest)
    await expect(guest.getByRole('button', { name: 'Open party', exact: true })).toBeVisible()
    await close(page)
    const badge = page.getByRole('button', { name: 'Open party', exact: true })
    // A press in Safari gives a button no focus, and neither does this event.
    await badge.dispatchEvent('click')
    await close(page)
    await expect(badge).toBeFocused()
    await badge.click()
    await tellSocial(page, { activity: false })
    await expect(sharingIcon(page)).toHaveCount(0)
    await expect(page.getByText('Start a party')).toBeVisible()
    expect(await showing(page)).toBeNull()
    expect(await left(page)).toBe(true)
    await page.reload()
    await start(page)
    await open(page)
    await expect(page.getByRole('button', { name: 'Allow it on Social.' })).toBeVisible()
    expect(await created(page)).toBe(0)
    expect(await shown(page)).toEqual([])
  } finally { await guest.close() }
})

test('a guest shares the friend\u2019s party with the switch on and only the recording with it off', async ({ page, browser }) => {
  const guest = await browser.newPage()
  guest.setDefaultTimeout(4000)
  try {
    await rooms(page, guest)
    await stubSocial(guest)
    for (const member of [page, guest]) await member.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    await page.goto('/#/video/123')
    await open(page)
    await page.getByText('Start a party').click()
    await expect(page.getByLabel('Invite link')).toHaveValue(invitation)
    await guest.goto('https://tally.test/')
    await open(guest)
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    await expect(guest).toHaveURL(/#\/video\/123$/)
    await flip(shareSwitch(guest), true)
    await expect(partySwitch(guest)).not.toBeChecked()
    await expect.poll(() => showing(guest)).toMatchObject(recording)
    await flip(partySwitch(guest), true)
    await expect.poll(() => showing(guest)).toMatchObject(invited)
    await flip(partySwitch(guest), false)
    await expect.poll(() => showing(guest)).toMatchObject(recording)
    await flip(partySwitch(guest), true)
    await expect.poll(() => showing(guest)).toMatchObject(invited)
    // The invite would not open what a guest found on their own.
    await close(guest)
    const choice = guest.getByLabel('Channel or Twitch link')
    await choice.fill('clips.twitch.tv/Demo')
    await choice.press('Enter')
    await expect.poll(() => showing(guest)).toMatchObject({ link: 'https://clips.twitch.tv/Demo' })
    await choice.fill('https://www.twitch.tv/videos/123')
    await choice.press('Enter')
    await expect.poll(() => showing(guest)).toMatchObject(invited)
    await open(guest)
    await flip(shareSwitch(guest), false)
    await expect.poll(() => showing(guest)).toBeNull()
    await expect(guest.getByText('Leave party')).toBeVisible()
    expect(await created(guest)).toBe(0)
    expect(await left(guest)).toBe(false)
  } finally { await guest.close() }
})

test('a party that sharing opened moves on with the host, and one left by hand waits for the next choice', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest, 'build')
    await stubSocial(page)
    await choose(page, { shareActivity: true, autoWatchTogether: true })
    await page.addInitScript(() => Object.assign(window, { channelPage: true, mediaPage: true }))
    await page.goto('/#/video/123')
    await expect.poll(() => showing(page)).toMatchObject({ title: 'Video 123', ...invited })
    await guest.goto('https://tally.test/party#' + code)
    await expect(guest).toHaveURL('https://tally.test/#/video/123')
    const choice = page.getByLabel('Channel or Twitch link')
    await choice.fill('@lake')
    await choice.press('Enter')
    await expect(guest).toHaveURL('https://tally.test/lake')
    await expect.poll(() => showing(page)).toMatchObject({ title: 'lake', ...invited })
    expect(await created(page)).toBe(1)
    expect(await left(page)).toBe(false)
    await open(page)
    await page.getByText('Leave party').click()
    await expect.poll(() => showing(page)).toMatchObject({ title: 'lake', link: 'https://www.twitch.tv/lake' })
    await expect(page.getByText('Start a party')).toBeVisible()
    await close(page)
    await choice.fill('https://www.twitch.tv/videos/123')
    await choice.press('Enter')
    await expect.poll(() => showing(page)).toMatchObject({ title: 'Video 123', ...invited })
    expect(await created(page)).toBe(2)
    // The browser can keep the page and bring it back as it was.
    await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(await showing(page)).toBeNull()
    await expect(sharingIcon(page)).toHaveCount(0)
    await page.evaluate(() => { window.dispatchEvent(new Event('pageshow')) })
    await expect.poll(() => showing(page)).toMatchObject({ title: 'Video 123', ...invited })
    await page.reload()
    await expect.poll(() => showing(page)).toMatchObject({ title: 'Video 123', ...invited })
    expect(await created(page)).toBe(0)
    // Playing it once more is no new choice.
    await open(page)
    await page.getByText('Leave party').click()
    await close(page)
    await page.locator('.main-video').evaluate((v: HTMLVideoElement) => { v.currentTime = v.duration - .2 })
    await expect.poll(() => showing(page)).toBeNull()
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(() => showing(page)).toMatchObject({ title: 'Video 123', ...recording })
    await open(page)
    await expect(page.getByText('Start a party')).toBeVisible()
  } finally { await guest.close() }
})

test('a long pause hides a stream and keeps the party open that sharing it started', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await page.clock.install()
    await rooms(page, guest)
    await stubSocial(page)
    await choose(page, { shareActivity: true, autoWatchTogether: true })
    await page.addInitScript(() => Object.assign(window, { channelPage: true, mediaPage: true }))
    await page.goto('/#/live/lake')
    await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
    await expect.poll(() => showing(page)).toMatchObject({ ...invited, playback: { paused: false } })
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    await expect.poll(() => showing(page)).toMatchObject({ ...invited, playback: { paused: true } })
    await page.clock.fastForward(121_000)
    await expect.poll(() => showing(page)).toBeNull()
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(() => showing(page)).toMatchObject({ ...invited, playback: { paused: false } })
    expect(await created(page)).toBe(1)
    expect(await left(page)).toBe(false)
  } finally { await guest.close() }
})

test('two independent viewers follow a recording, a clip and a pause, then leave without carrying the clock', async ({ page, browser }) => {
  const guest = await browser.newPage()
  guest.setDefaultTimeout(4000)
  try {
    const traffic = await rooms(page, guest)
    await guest.goto('https://tally.test/')
    await page.goto('/#/video/123')
    await start(page)
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    await page.getByLabel('Playback position').fill('11')
    await page.getByRole('button', { name: 'Player settings' }).click()
    await page.getByLabel('Playback speed').selectOption('1.5')
    await page.keyboard.press('Escape')
    await open(page)
    await page.getByText('Start a party').click()
    const code = await page.getByLabel('Invite link').inputValue()
    await close(page)
    await open(guest)
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    await expect(guest).toHaveURL(/#\/video\/123$/)
    await close(guest)
    await start(guest)
    // Pausing a playing guest can advance its clock a few milliseconds after the seek.
    await expect.poll(() => state(guest), { timeout: 2400 }).toMatchObject({ paused: true, speed: 1.5, time: expect.closeTo(11, 1) })
    await page.getByLabel('Playback position').fill('7')
    await expect.poll(async () => (await state(guest)).time).toBeCloseTo(7, 0)
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(async () => (await state(guest)).time).toBeGreaterThan(7.5)
    // The leader's clock goes on between two looks, so look at it before and after the guest's.
    const [before, { time }, after] = [await state(page), await state(guest), await state(page)]
    expect(time).toBeGreaterThan(before.time - 0.7)
    expect(time).toBeLessThan(after.time + 0.7)
    await page.getByLabel('Channel or Twitch link').fill('clips.twitch.tv/Demo')
    await page.getByLabel('Channel or Twitch link').press('Enter')
    await expect(guest).toHaveURL(/#\/clip\/Demo$/)
    await start(guest)
    await start(page)
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    await page.getByLabel('Playback position').fill('14')
    await expect.poll(() => state(guest)).toMatchObject({ paused: true, time: expect.closeTo(14, 1) })
    await open(guest)
    await guest.getByText('Leave party').click()
    await expect(guest.getByText('Start a party')).toBeVisible()
    await close(guest)
    const stopped = await state(guest)
    await page.getByLabel('Playback position').fill('3')
    await expect.poll(async () => (await state(page)).time).toBeCloseTo(3, 0)
    expect(await state(guest)).toEqual(stopped)
    expect(JSON.stringify(traffic)).not.toMatch(/\.mp4|\.m3u8|media\.test|vod-secure/)
  } finally { await guest.close() }
})

test('a guest stays in fullscreen and keeps the sleep timer while the host opens something else', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest, 'build')
    await watchAlong(page, guest)
    await (await sleepTimer(guest)).selectOption('15')
    await guest.keyboard.press('Escape')
    await guest.getByRole('button', { name: 'Fullscreen', exact: true }).click()
    const full = () => guest.evaluate(() => !!document.fullscreenElement?.matches('.player'))
    await expect.poll(full).toBe(true)
    await visit(page, 'clips.twitch.tv/Demo')
    await expect(guest).toHaveURL(/#\/clip\/Demo$/)
    await expect(guest.locator('.player .controls')).toBeAttached()
    await expect.poll(() => state(guest)).toMatchObject({ paused: false })
    expect(await full()).toBe(true)
    await expect(await sleepTimer(guest)).toHaveValue('15')
  } finally { await guest.close() }
})

test('a guest whose sleep timer ran out sleeps through what the host does, and is back in step after a press', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    const traffic = await rooms(page, guest, 'build')
    await shortSleep(guest)
    await watchAlong(page, guest)
    const reports = () => traffic.filter(({ from, text }) => from === 'host' && text.includes('"time"')).length
    for (const [wake, paused] of [['Resume playback', false], ['Sync playback', false], ['Resume playback', true]] as const) {
      const then = await fallAsleep(guest)
      const before = reports()
      // Each jump is told at once.
      for (const second of ['14', '10']) await page.getByLabel('Playback position').fill(second)
      if (paused) await page.getByRole('button', { name: 'Pause', exact: true }).click()
      await expect.poll(reports).toBeGreaterThan(before + 1)
      expect(await state(guest)).toEqual(then)
      if (wake === 'Sync playback') await open(guest)
      await guest.getByRole('button', { name: wake, exact: true }).click()
      await expect.poll(async () => {
        const [there, here] = [await state(page), await state(guest)]
        return here.paused === paused && Math.abs(here.time - there.time) < 1
      }).toBe(true)
      await expect(asleep(guest)).toHaveCount(0)
      if (wake === 'Sync playback') await close(guest)
    }

    const then = await fallAsleep(guest)
    await visit(page, 'clips.twitch.tv/Demo')
    const back = guest.getByRole('button', { name: 'Back to party' })
    await expect(back).toBeVisible()
    await expect(guest).toHaveURL(/#\/video\/123$/)
    expect(await state(guest)).toEqual(then)
    await back.click()
    await expect(guest).toHaveURL(/#\/clip\/Demo$/)
    await expect.poll(() => state(guest)).toMatchObject({ paused: false })
    await expect(asleep(guest)).toHaveCount(0)
  } finally { await guest.close() }
})

test('the host\u2019s sleep timer pauses the party', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest, 'build')
    await shortSleep(page)
    await watchAlong(page, guest)
    await fallAsleep(page)
    await expect.poll(() => state(guest)).toMatchObject({ paused: true })
  } finally { await guest.close() }
})

test('whoever joins a party after their sleep timer ran out watches along', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest)
    for (const member of [page, guest]) await member.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    await shortSleep(guest)
    await guest.goto('https://tally.test/#/video/456')
    await expect.poll(() => state(guest)).toMatchObject({ paused: false })
    await fallAsleep(guest)
    await page.goto('/#/video/123')
    await open(page)
    await page.getByText('Start a party').click()
    await open(guest)
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    await expect(guest).toHaveURL(/#\/video\/123$/)
    await expect.poll(() => state(guest)).toMatchObject({ paused: false })
  } finally { await guest.close() }
})

for (const elsewhere of [false, true]) {
  test('control that comes to a sleeping guest stops nobody' + (elsewhere ? ' on another page' : ''), async ({ page, browser }) => {
    const guest = await browser.newPage()
    try {
      await rooms(page, guest, 'build')
      await shortSleep(guest)
      await watchAlong(page, guest)
      await fallAsleep(guest)
      if (elsewhere) {
        await visit(page, 'clips.twitch.tv/Demo')
        await expect.poll(() => state(page)).toMatchObject({ paused: false })
      }
      await page.getByLabel('Playback position').fill('10')
      await open(page)
      await page.getByRole('button', { name: 'Pass control' }).click()
      await expect(page.getByText('Take back control')).toBeVisible()
      // What the guest says comes at once.
      await page.waitForTimeout(500)
      const { paused, time } = await state(page)
      expect(paused).toBe(false)
      expect(time).toBeGreaterThan(10)
      await expect(page).toHaveURL(elsewhere ? /#\/clip\/Demo$/ : /#\/video\/123$/)
    } finally { await guest.close() }
  })
}

test('somebody joining does not pull a viewer who is looking around back to the leader\u2019s page', async ({ page, browser }) => {
  const guest = await browser.newPage()
  guest.setDefaultTimeout(4000)
  try {
    const traffic = await rooms(page, guest)
    await guest.goto('https://tally.test/')
    await page.goto('/#/video/123')
    await start(page)
    await open(page)
    await page.getByText('Start a party').click()
    const code = await page.getByLabel('Invite link').inputValue()
    await close(page)
    await open(guest)
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    await expect(guest).toHaveURL(/#\/video\/123$/)
    await close(guest)
    await start(guest)
    await guest.getByRole('link', { name: 'Browse', exact: true }).first().click()
    await expect(guest.locator('.watch.mini video.main-video')).toBeVisible()
    const looking = guest.url()
    // A third viewer's Tally asks the leader what to watch, and the answer reaches everyone.
    const answers = () => traffic.filter(({ from, text }) => from === 'host' && text.includes('#/video/123') && text.includes('"tally"')).length
    const before = answers()
    await Promise.all([page, guest].map(member => member.evaluate(seq => {
      const receive = Reflect.get(window, 'receive')
      receive({ type: 'joined', member: { id: 'friend' } })
      receive({ type: 'message', message: { seq, from: 'friend', at: Date.now(), text: JSON.stringify({ wt: 1, t: 'f', f: 'tally', d: null }) } })
    }, traffic.length + 1)))
    await expect.poll(answers).toBeGreaterThan(before)
    await guest.waitForTimeout(300)
    expect(guest.url()).toBe(looking)
    // The leader's next choice still brings everyone along.
    await page.getByLabel('Channel or Twitch link').fill('clips.twitch.tv/Demo')
    await page.getByLabel('Channel or Twitch link').press('Enter')
    await expect(guest).toHaveURL(/#\/clip\/Demo$/)
  } finally { await guest.close() }
})

test('joining a party on the same live channel leaves the guest recording without losing chat', async ({ page, browser }) => {
  const guest = await browser.newPage()
  guest.setDefaultTimeout(4000)
  try {
    await rooms(page, guest)
    for (const member of [page, guest]) {
      await member.addInitScript(() => {
        Reflect.set(window, 'channelPage', true)
        Reflect.set(window, 'fixtureReturning', true)
      })
      await member.goto('https://tally.test/#/live/twitchdev')
      await expect(member.locator('.edge')).toBeVisible()
    }
    await guest.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(guest.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
    await guest.getByRole('button', { name: 'Recent broadcasts' }).click()
    await guest.getByText('Watch with live chat').click()
    await expect(guest.getByLabel('Playback position')).toBeVisible()
    const chat = await guest.getByRole('log').elementHandle()
    await open(page)
    await page.getByText('Start a party').click()
    await open(guest)
    await guest.getByLabel('Invite link').fill(await page.getByLabel('Invite link').inputValue())
    await guest.getByText('Join party').click()
    await expect(guest.locator('.edge')).toBeVisible()
    expect(await guest.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev', '400', 'twitchdev'])
    expect(await chat?.evaluate(node => node.isConnected)).toBe(true)
    await guest.getByText('Leave party').click()
    await page.getByText('Leave party').click()
  } finally { await guest.close() }
})

test('undated live, explicit replacement and standalone playback never send media clocks', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    const traffic = await rooms(page, guest)
    await stubSocial(page)
    await choose(page, { shareActivity: true })
    await page.addInitScript(() => Reflect.set(window, 'livePlaylist', true))
    await page.goto('/#/live/twitchdev')
    await open(page)
    await page.getByText('Start a party').click()
    await expect(page.getByText('Leave party')).toBeVisible()
    await close(page)
    const pause = () => page.getByRole('button', { name: 'Pause', exact: true }).click()
    const navigate = async (input: string) => {
      await page.getByLabel('Channel or Twitch link').fill(input)
      await page.getByLabel('Channel or Twitch link').press('Enter')
    }
    await expect.poll(async () => (await state(page)).time).toBeGreaterThan(0)
    await pause()
    await page.evaluate(() => Reflect.set(window, 'noSource', true))
    await navigate('twitch.tv/videos/123')
    await page.getByText('Open video link').click()
    const url = 'https://media.test/tiles.mp4?example=unsaved'
    await page.getByLabel('Direct video URL').fill(url)
    await start(page)
    await pause()
    await page.getByLabel('Playback position').fill('9')
    await expect.poll(async () => (await state(page)).time).toBeCloseTo(9, 0)
    await navigate(url)
    await expect(page.getByRole('heading', { name: 'MP4 video' })).toBeVisible()
    await pause()
    await navigate('twitch.tv/videos/456')
    await expect.poll(() => JSON.stringify(traffic)).toContain('#/video/456')
    expect(JSON.stringify(traffic)).not.toMatch(/tally-clock|tally-live|media\.test|unsaved/)
    expect(new Set((await shown(page)).map(activity => activity && activity.link))).toEqual(new Set(['https://www.twitch.tv/twitchdev', null]))
  } finally { await guest.close() }
})

test('live viewers follow broadcast timestamps across different local playlist origins', async ({ page, browser }) => {
  const guest = await browser.newPage()
  guest.setDefaultTimeout(5000)
  try {
    const traffic = await rooms(page, guest)
    const master = readFileSync('tests/fixtures/media/tiles.m3u8', 'utf8').replace('#EXT-X-ENDLIST', '')
    for (const [viewer, offset] of [[page, 0], [guest, 4]] as const) {
      await viewer.addInitScript(() => Reflect.set(window, 'channelPage', true))
      const body = master.replace('#EXTINF:', '#EXT-X-PROGRAM-DATE-TIME:2026-01-01T12:00:0' + offset + '.000Z\n#EXTINF:')
      await viewer.route('**/fixture/tiles.m3u8', route => route.fulfill({ body }))
    }
    await guest.goto('https://tally.test/')
    await page.goto('/#/live/twitchdev')
    await expect.poll(async () => (await state(page)).time).toBeGreaterThan(12)
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    await page.locator('.main-video').evaluate((v: HTMLVideoElement) => { v.currentTime = 12 })
    await expect.poll(() => page.locator('.main-video').evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 2)).toBe(true)
    await open(page)
    await page.getByText('Start a party').click()
    const code = await page.getByLabel('Invite link').inputValue()
    await close(page)
    await open(guest)
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    await expect(guest).toHaveURL(/#\/live\/twitchdev$/)
    await close(guest)
    await expect.poll(() => state(guest), { timeout: 3500 }).toMatchObject({ paused: true, time: expect.closeTo(8, 0) })
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(async () => (await state(guest)).time).toBeGreaterThan(8.5)
    expect((await state(page)).time - (await state(guest)).time).toBeCloseTo(4, 0)
    expect(JSON.stringify(traffic)).not.toMatch(/\.m3u8|signed-test|\.mp4|token=|ttvnw/)
  } finally { await guest.close() }
})

test('a guest plays on calmly beside a host at the live point', async ({ page, browser }) => {
  // Two playlist refreshes and nine seconds of observation took up to 26 s on a busy machine.
  test.setTimeout(40_000)
  const guest = await browser.newPage()
  try {
    const directory = 'tests/fixtures/media/rolling'
    const traffic = await rooms(page, guest, 'dist', directory)
    const list = readFileSync(directory + '/tiles.m3u8', 'utf8')
    const seconds = [...list.matchAll(/BYTERANGE:(\d+)@(\d+)\ntiles/g)].map(([, size, at]) => ({ size: Number(size), at }))
    const began = Date.now()
    /** Where the lists of each viewer began. The player counts from the first of them. */
    const lists = new Map<Page, number[]>([[page, []], [guest, []]])
    for (const [viewer, asked] of lists) {
      await viewer.addInitScript(() => Reflect.set(window, 'channelPage', true))
      await viewer.route('**/fixture/tiles.m3u8', async route => {
        // As on Twitch: a piece of two seconds more every two seconds, and a TARGETDURATION three times as long. Each list is a new one.
        await new Promise(done => setTimeout(done, 2000 - (Date.now() - began) % 2000))
        const first = Math.round((Date.now() - began) / 2000)
        asked.push(2 * first)
        return route.fulfill({ body: list.slice(0, list.indexOf('#EXTINF')).replace('SEQUENCE:0', 'SEQUENCE:' + first).replace('TARGETDURATION:1', 'TARGETDURATION:6') +
          '#EXT-X-PROGRAM-DATE-TIME:' + new Date(Date.UTC(2026, 0, 1) + first * 2000).toISOString() + '\n' +
          Array.from({ length: 15 }, (_, i) => 2 * (first + i)).map(at => '#EXTINF:2.000000,\n#EXT-X-BYTERANGE:' +
            (seconds[at]!.size + seconds[at + 1]!.size) + '@' + seconds[at]!.at + '\ntiles.mp4\n').join('') })
      })
    }
    await guest.goto('https://tally.test/')
    await page.goto('/#/live/twitchdev')
    await expect.poll(async () => (await state(page)).time).toBeGreaterThan(24)
    await open(page)
    await page.getByText('Start a party').click()
    const code = await page.getByLabel('Invite link').inputValue()
    await close(page)
    await open(guest)
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    await expect(guest).toHaveURL(/#\/live\/twitchdev$/)
    await close(guest)
    // hls.js asks for the second one after six seconds, and from then on every two.
    await expect.poll(() => Math.min(...[...lists.values()].map(asked => asked.length)), { timeout: 15_000 }).toBeGreaterThan(1)
    // Start both half a second before live. Moving only the host leaves a gap of up to 0.5 s
    // that Watch Together intentionally ignores until it has seen five more reports.
    const zero = (viewer: Page) => began + lists.get(viewer)![0]! * 1000
    await Promise.all([page, guest].map(viewer =>
      viewer.locator('.main-video').evaluate((v: HTMLVideoElement, zero) => {
        v.currentTime = 23.5 + (Date.now() - zero) / 1000
      }, zero(viewer))))
    const offset = (viewer: Page) => viewer.locator('.main-video').evaluate((v: HTMLVideoElement, zero) =>
      v.seeking || v.paused || v.readyState < 3 ? NaN : v.currentTime - (Date.now() - zero) / 1000, zero(viewer))
    await expect.poll(async () => Math.abs(await offset(guest) - await offset(page))).toBeLessThan(.4)
    const jumps = await guest.locator('.main-video').evaluateHandle((v: HTMLVideoElement) => {
      const seen: number[] = []
      v.addEventListener('seeking', () => seen.push(v.currentTime))
      return seen
    })
    const late: number[] = []
    const before = traffic.length
    for (let i = 0; i < 6; i++) {
      // The host reports every five seconds, and whenever its speed changes. Here each time at another moment between two lists.
      await page.locator('.main-video').dispatchEvent('ratechange')
      await page.waitForTimeout(1500)
      late.push(await guest.getByRole('slider', { name: 'Playback position' }).evaluate((bar: HTMLInputElement) =>
        Number(bar.max) - bar.closest('.player')!.querySelector<HTMLVideoElement>('.main-video')!.currentTime))
    }
    expect(traffic.length - before).toBeGreaterThan(5)
    expect(await jumps.jsonValue()).toEqual([])
    expect(Math.min(...late)).toBeLessThan(-.7)
  } finally { await guest.close() }
})

test('ending a local break preview leaves the party on the primary video and its broadcast clock', async ({ page, browser }) => {
  const guest = await browser.newPage()
  guest.setDefaultTimeout(5000)
  try {
    const traffic = await rooms(page, guest)
    const media = readFileSync('tests/fixtures/media/tiles.m3u8', 'utf8')
    const start = '2026-01-01T12:00:00.000Z'
    const clock = '#EXT-X-PROGRAM-DATE-TIME:' + start + '\n'
    const ad = '#EXT-X-DATERANGE:ID="pause",CLASS="twitch-stitched-ad",START-DATE="' + start + '",DURATION=24\n'
    const live = media.replaceAll('2.000000,', '2.000000,live')
      .replace('#EXTINF:', clock + '#EXTINF:')
    for (const viewer of [page, guest]) {
      await viewer.addInitScript(() => Reflect.set(window, 'channelPage', true))
      const body = viewer === guest ? live :
        media.replace('#EXTINF:', ad + clock + '#EXTINF:').replaceAll('2.000000,', '2.000000,commercial')
      await viewer.route('**/fixture/tiles.m3u8', route => route.fulfill({ body }))
    }
    await page.route('**/fixture/preview.m3u8', route => route.fulfill({ body: live }))
    await guest.goto('https://tally.test/')
    await page.goto('/#/live/twitchdev')
    const primary = page.locator('video.main-video')
    await expect.poll(() => primary.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(15)
    await primary.evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 17 })
    await open(page)
    await page.getByText('Start a party').click()
    const code = await page.getByLabel('Invite link').inputValue()
    await close(page)
    await open(guest)
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    await expect(guest).toHaveURL(/#\/live\/twitchdev$/)
    await close(guest)
    await expect.poll(() => state(guest)).toMatchObject({ paused: true, time: expect.closeTo(17, 0) })
    await primary.evaluate((v: HTMLVideoElement) => v.play())
    const preview = page.locator('video.break-preview[data-size]')
    await expect(preview).toBeVisible()
    await expect(guest.locator('.break-preview')).toBeHidden()
    await preview.evaluate(v => v.dispatchEvent(new Event('ended')))
    await expect(preview).toHaveCount(0)
    await expect(primary).toHaveJSProperty('paused', false)
    await primary.evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 9 })
    await expect.poll(() => state(guest)).toMatchObject({ paused: true, time: expect.closeTo(9, 0) })
    expect(JSON.stringify(traffic)).not.toMatch(/\.m3u8|signed-test|\.mp4|token=|ttvnw|preview|companion/)
  } finally { await guest.close() }
})

test('a handoff preserves the recording clock and only the owner can reclaim control', async ({ page, browser }) => {
  const guest = await browser.newPage()
  guest.setDefaultTimeout(5000)
  try {
    const traffic = await rooms(page, guest)
    for (const viewer of [page, guest]) await viewer.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    await guest.goto('https://tally.test/')
    await page.goto('/#/video/123')
    await expect.poll(async () => (await state(page)).time).toBeGreaterThan(0.25)
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    await page.getByLabel('Playback position').fill('10')
    await page.getByRole('button', { name: 'Player settings' }).click()
    await page.getByLabel('Playback speed').selectOption('1.5')
    await page.keyboard.press('Escape')
    await open(page)
    await page.getByText('Start a party').click()
    const code = await page.getByLabel('Invite link').inputValue()
    await open(guest)
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    const held = { time: expect.closeTo(10, 1), paused: true, speed: 1.5 }
    await expect.poll(() => state(guest)).toMatchObject(held)
    await expect(guest.getByText('Take back control')).toHaveCount(0)
    await page.getByRole('button', { name: 'Pass control' }).click({ timeout: 1500 })
    await expect(guest.getByText(/You lead/)).toBeVisible()
    await expect(page.getByText('Take back control')).toBeVisible()
    expect(await state(guest)).toMatchObject(held)
    await close(guest)
    await guest.getByLabel('Playback position').fill('4')
    await expect.poll(() => state(page)).toMatchObject({ ...held, time: expect.closeTo(4, 1) })
    await page.getByText('Take back control').click()
    await expect(page.getByText(/You lead/)).toBeVisible()
    await close(page)
    await page.getByLabel('Playback position').fill('16')
    await expect.poll(() => state(guest)).toMatchObject({ ...held, time: expect.closeTo(16, 1) })
    expect(JSON.stringify(traffic)).not.toMatch(/nauth|recording-signature|cloudfront|ttvnw/)
    await open(page)
    await page.getByText('Leave party').click()
  } finally { await guest.close() }
})

test('an update of FKN that somebody took waits until the party is over and no dialog is open', async ({ page, browser }) => {
  const guest = await browser.newPage()
  const connected = Promise.withResolvers<void>()
  try {
    await rooms(page, guest)
    await page.route(/\/assets\/rooms-[\w-]{8}\.js$/, async route => {
      await connected.promise
      return route.fallback()
    })
    await page.clock.install()
    await page.goto('/#/library')
    await open(page)
    await page.getByText('Start a party').click()
    await expect(page.getByText('Cancel connection')).toBeVisible()
    await close(page)
    await page.evaluate(() => {
      Reflect.set(window, 'before', true)
      Reflect.get(window, 'takeUpdate')()
    })
    const stays = async () => {
      await page.clock.runFor(3000)
      expect(await page.evaluate(() => Reflect.get(window, 'before'))).toBe(true)
    }
    await stays()
    connected.resolve()
    await open(page)
    await expect(page.getByText('Leave party')).toBeVisible()
    await close(page)
    await stays()
    await open(page)
    await page.getByText('Leave party').click()
    await stays()
    await Promise.all([page.waitForEvent('load'), close(page)])
  } finally {
    connected.resolve()
    await guest.close()
  }
})

test('the roster uses live membership, announces local arrivals and confirms removal only for the owner', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async (value: string) => Reflect.set(window, 'copiedInvite', value),
      } })
      Reflect.set(window, 'mediaPage', true)
    })
    await guest.goto('https://tally.test/')
    await page.goto('/#/video/123')
    const badge = page.getByRole('button', { name: 'Open party', exact: true })
    await expect(badge).toHaveCount(0)
    await open(page)
    await page.getByText('Start a party').click()
    const panel = page.getByRole('dialog', { name: 'Watch together' })
    const roster = panel.getByRole('list', { name: 'Who controls playback?' })
    await expect(roster.getByRole('listitem')).toHaveCount(2)
    await expect(roster.getByText('Leading')).toHaveCount(1)
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await expect(panel.getByLabel('Invite link')).toHaveValue(invitation)
    await panel.getByRole('button', { name: 'Copy invite' }).click()
    await expect(panel.getByRole('button', { name: 'Copied' })).toBeVisible()
    expect(await page.evaluate(() => Reflect.get(window, 'copiedInvite'))).toBe(invitation)
    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject() })
    await panel.getByRole('button', { name: 'Copied' }).click()
    await expect(panel.getByRole('status')).toHaveText('Select and copy the link.')
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(code)
    await panel.getByLabel('Announce joins').check()
    await close(page)
    await page.evaluate(() => Reflect.get(window, 'receive')({ type: 'joined', member: { id: 'friend' } }))
    await expect(page.getByRole('status').filter({ hasText: 'joined the party' })).toBeVisible()
    await expect(badge).toContainText('3')
    await page.locator('.main-video').hover()
    await badge.click()
    await expect(roster.getByRole('listitem')).toHaveCount(3)
    await expect(panel.getByLabel('Announce joins')).toBeChecked()
    await open(guest)
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    await expect(guest.getByText('Leave party')).toBeVisible()
    await expect(guest.getByRole('button', { name: /^Remove / })).toHaveCount(0)
    await expect(guest.getByText('Pass control')).toHaveCount(0)
    const remove = roster.getByRole('button', { name: /^Remove / }).first()
    await remove.click()
    await roster.getByRole('button', { name: 'Cancel' }).click()
    expect(await page.evaluate(() => Reflect.get(window, 'removals'))).toBeUndefined()
    await remove.click()
    await roster.getByRole('button', { name: 'Remove member' }).click()
    await expect(roster.getByRole('listitem')).toHaveCount(2)
    expect(await page.evaluate(() => Reflect.get(window, 'removals'))).toBe(1)
    await panel.getByText('Leave party').click()
    await expect(badge).toHaveCount(0)
  } finally { await guest.close() }
})

test('host and guest are back in the party after a reload, at the leader’s page and place', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    const traffic = await rooms(page, guest, 'build')
    for (const member of [page, guest]) await member.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    const hold = async (time: number) => {
      const video = page.locator('.main-video')
      await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(2)
      await video.evaluate((node: HTMLVideoElement, time) => { node.pause(); node.currentTime = time }, time)
    }
    const follows = (time: number) =>
      expect.poll(() => state(guest)).toMatchObject({ paused: true, time: expect.closeTo(time, 1) })
    const inParty = (viewer: Page) =>
      expect(viewer.getByRole('button', { name: 'Open party', exact: true })).toContainText('2')
    await page.goto('/#/video/123')
    await hold(11)
    await open(page)
    await page.getByText('Start a party').click()
    await expect(page.getByText('Leave party')).toBeVisible()
    await guest.goto('https://tally.test/party#' + code)
    await follows(11)

    await reloadDocument(page)
    await inParty(page)
    await expect.poll(async () => (await state(page)).time).toBeGreaterThanOrEqual(11)
    await expect(page).toHaveURL(/#\/video\/123$/)
    await hold(6)
    await follows(6)

    await visit(guest, 'clips.twitch.tv/Demo')
    await expect(guest).toHaveURL(/#\/clip\/Demo$/)
    const before = traffic.length
    await reloadDocument(page)
    // What the host says again after a reload moves nobody. Whatever was sent has reached the guest before this question does.
    await expect.poll(() => traffic.slice(before).some(({ from, text }) => from === 'host' && text.includes('"tally"'))).toBe(true)
    expect(await guest.evaluate(() => location.hash)).toBe('#/clip/Demo')
    await hold(8)
    await reloadDocument(guest)
    await expect(guest).toHaveURL(/#\/video\/123$/)
    await follows(8)
    await inParty(guest)
    expect([await left(page), await left(guest)]).toEqual([false, false])
  } finally { await guest.close() }
})

test('a host back from another site leads on from the same place, and a guest who asked for another page stays there', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    const traffic = await rooms(page, guest, 'build')
    for (const member of [page, guest]) await member.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    await page.goto('/#/video/123')
    await expect.poll(() => state(page)).toMatchObject({ paused: false })
    await page.locator('.main-video').evaluate((node: HTMLVideoElement) => { node.pause(); node.currentTime = 11 })
    await open(page)
    await page.getByText('Start a party').click()
    await guest.goto('https://tally.test/party#' + code)
    await expect.poll(() => state(guest)).toMatchObject({ paused: true, time: expect.closeTo(11, 1) })

    await page.goto('https://example.org/')
    const before = traffic.length
    await page.goBack()
    const places = () => traffic.slice(before).filter(({ from }) => from === 'host').map(({ text }) => JSON.parse(text))
      .flatMap(({ f, d }) => f === 'tally-clock' && d ? [d.time] : [])
    await expect.poll(places).not.toEqual([])
    expect(Math.min(...places())).toBeGreaterThanOrEqual(11)

    await guest.goto('https://tally.test/videos/456')
    const back = guest.getByRole('button', { name: 'Back to party' })
    await expect(back).toBeVisible()
    await expect(guest).toHaveURL(/#\/video\/456$/)
    await back.click()
    await expect(guest).toHaveURL(/#\/video\/123$/)
    await expect(back).toHaveCount(0)
  } finally { await guest.close() }
})

test('a broken invitation forgets the previous party, including on reload, and accepts a corrected invite', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest, 'build')
    const toggle = guest.getByRole('button', { name: 'Watch together' })
    await guest.goto('https://tally.test/party#' + code)
    await expect(toggle).toContainText('2')

    await guest.goto('https://tally.test/party#bad%')
    await expect(guest.getByRole('heading', { name: 'Link unavailable' })).toBeVisible()
    await expect(guest).toHaveURL('https://tally.test/')
    const outside = async () => {
      await open(guest)
      await expect(guest.getByText('Start a party')).toBeVisible()
      expect(await guest.evaluate(() => Reflect.has(window, 'joined'))).toBe(false)
    }
    await outside()
    await guest.reload()
    await outside()
    const field = guest.getByLabel('Invite link or code')
    await field.fill('bad%')
    await guest.getByText('Join party').click()
    await expect(guest.getByRole('alert')).toHaveText('Check the invite.')
    await field.fill(code)
    await guest.getByText('Join party').click()
    await expect(guest.getByText('Leave party')).toBeVisible()
    expect(await guest.evaluate(() => Reflect.get(window, 'joined'))).toBe(code)
    await guest.goto('https://tally.test/party#')
    await expect(guest.getByRole('heading', { name: 'Link unavailable' })).toBeVisible()
    await outside()
  } finally { await guest.close() }
})

test('a cut-off party link or code stops before joining a room', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest, 'build')
    const short = code.replace('https://tally.test/', '')
    await guest.goto('https://tally.test/party#' + short.slice(0, -1))
    await expect(guest.getByRole('heading', { name: 'Link unavailable' })).toBeVisible()
    await expect(guest).toHaveURL('https://tally.test/')
    const field = guest.getByLabel('Invite link or code')
    const join = guest.getByText('Join party')
    for (const input of [invitation, short]) {
      await open(guest)
      await field.fill(input.slice(0, -1))
      await join.click()
      await expect(guest.getByRole('alert')).toHaveText('Check the invite.')
      expect(await guest.evaluate(() => Reflect.has(window, 'joined'))).toBe(false)
      await close(guest)
    }
    await open(guest)
    await field.fill(short)
    await join.click()
    await expect(guest.getByText('Leave party')).toBeVisible()
    expect(await guest.evaluate(() => Reflect.get(window, 'joined'))).toBe(code)
  } finally { await guest.close() }
})

test('the link of another party counts more than the party before, and a chat in its own window has none', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest, 'build')
    await guest.goto('https://tally.test/party#' + code)
    await expect(guest.getByRole('button', { name: 'Watch together' })).toContainText('2')
    await guest.goto('https://tally.test/party#' + anotherInvite)
    await expect(guest.getByRole('alert')).toHaveText('Could not connect. Try again.')
    expect(await guest.evaluate(() => Reflect.get(window, 'joined'))).toBe(anotherInvite)
    await guest.reload()
    await open(guest)
    await expect(guest.getByText('Start a party')).toBeVisible()

    await page.goto('/')
    await open(page)
    await page.getByText('Start a party').click()
    await expect(page.getByText('Leave party')).toBeVisible()
    await page.goto('/#/chat/lake')
    await expect.poll(() => left(page)).toBe(true)
  } finally { await guest.close() }
})

test('the link of a party in which nobody is any more says so until somebody comes, and a host alone is not told', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest, 'build')
    await guest.addInitScript(() => Reflect.set(window, 'present', ['guest']))
    const panel = guest.getByRole('dialog', { name: 'Watch together' })
    const alone = panel.getByText('Nobody else is here.')
    await guest.goto('https://tally.test/party#' + code)
    await expect(alone).toBeVisible()
    await guest.reload()
    await expect(alone).toBeVisible()
    await guest.evaluate(() => Reflect.get(window, 'receive')({ type: 'joined', member: { id: 'host' } }))
    await expect(panel).toContainText('2 in party')
    await expect(alone).toHaveCount(0)

    await page.addInitScript(() => Reflect.set(window, 'present', ['host']))
    await page.goto('/')
    await open(page)
    await page.getByText('Start a party').click()
    await expect(page.getByText('You lead · 1 in party')).toBeVisible()
    await page.reload()
    await expect(page.getByRole('button', { name: 'Watch together' })).toContainText('1')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally { await guest.close() }
})

test('a guest on another page gets back to the leader’s with one press, also from the party chat', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest)
    for (const member of [page, guest]) await member.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    await guest.goto('https://tally.test/')
    await page.goto('/#/video/123?t=3s')
    await open(page)
    await page.getByText('Start a party').click()
    await close(page)
    await open(guest)
    await guest.getByLabel('Invite link').fill(code)
    await guest.getByText('Join party').click()
    await expect(guest).toHaveURL(/#\/video\/123\?t=3s$/)
    await close(guest)
    const chat = guest.getByRole('button', { name: 'Open party chat' })
    const back = guest.getByRole('button', { name: 'Back to party' })
    await expect(chat).toBeVisible()
    await expect(back).toHaveCount(0)
    await visit(page, 'clips.twitch.tv/Demo')
    await expect(guest).toHaveURL(/#\/clip\/Demo$/)
    await expect(back).toHaveCount(0)

    await visit(guest, 'twitch.tv/videos/456')
    await expect(back).toBeVisible()
    // Side by side, also once they have moved on to the player of the new page.
    await expect.poll(() => guest.evaluate(() =>
      new Set(Array.from(document.querySelectorAll('.party-tools > button'), button => button.getBoundingClientRect().y)).size)).toBe(1)
    await back.click()
    await expect(guest).toHaveURL(/#\/clip\/Demo$/)
    await expect(back).toHaveCount(0)
    await visit(guest, 'twitch.tv/videos/456')
    await chat.click()
    await guest.getByRole('region', { name: 'Party chat' }).getByRole('button', { name: 'Back to party' }).click()
    await expect(guest).toHaveURL(/#\/clip\/Demo$/)
    await expect(back).toHaveCount(0)
    await guest.getByRole('button', { name: 'Close party chat' }).click()

    // The mini player with the leader's video is a way back of its own.
    await expect.poll(() => state(guest)).toMatchObject({ paused: false })
    await guest.getByRole('link', { name: 'Browse', exact: true }).first().click()
    await expect(guest.locator('.watch.mini')).toBeVisible()
    await expect(back).toHaveCount(0)
    await guest.getByRole('button', { name: 'Close mini player' }).click()
    await expect(back).toBeVisible()
    // The leader has no page to lead back to any more.
    await expect(page.getByRole('button', { name: 'Back to party' })).toHaveCount(0)
    await page.getByRole('link', { name: 'Browse', exact: true }).first().click()
    await page.getByRole('button', { name: 'Close mini player' }).click()
    await expect(back).toHaveCount(0)
  } finally { await guest.close() }
})

test('the button of the party chat covers neither the controls, the chat nor the mini player', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest)
    await slowEnd(page)
    await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
    await page.goto('/#/live/lake')
    await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
    await open(page)
    await page.getByText('Start a party').click()
    await close(page)
    // The parts of the page move one after the other, so it has to last.
    const clearOf = (other: string) => expect.poll(() => page.evaluate(async other => {
      for (let frame = 0; frame < 10; frame++) {
        await new Promise(requestAnimationFrame)
        const [button, box] = ['.party-chat-open', other].map(name => document.querySelector(name)?.getBoundingClientRect())
        if (!button || !box || button.left < 0 || button.right > box.left && button.bottom > box.top && button.top < box.bottom) return false
      }
      return true
    }, other)).toBe(true)
    // No higher than the picture, so that its controls are at the bottom as well.
    await page.setViewportSize({ width: 1280, height: 540 })
    for (const [key, view] of [['t', '.watch.theater'], ['f', '.player:fullscreen']] as const) {
      await page.keyboard.press(key)
      await expect(page.locator(view)).toBeVisible()
      await clearOf('.control-row')
      await page.keyboard.press(key)
      await expect(page.locator(view)).toHaveCount(0)
    }
    const phone = { width: 390, height: 844 }
    await page.setViewportSize(phone)
    await clearOf('[aria-label="Chat draft"]')
    await page.getByRole('link', { name: 'Browse', exact: true }).first().click()
    for (const size of [phone, { width: 1280, height: 720 }]) {
      await page.setViewportSize(size)
      await clearOf('.watch.mini')
    }
    // Nothing plays on the page of a channel that is offline.
    await page.evaluate(() => Reflect.set(window, 'playlistStatus', 404))
    await visit(page, '@studio')
    await expect(page.getByText('Channel is offline')).toBeVisible()
    await clearOf('aside.chat')
    await page.setViewportSize(phone)
    await page.getByRole('button', { name: 'Hide chat' }).click()
    await expect.poll(() => page.evaluate(() => {
      const [button, menu] = ['.party-chat-open', '.phone-nav'].map(name => document.querySelector(name)!.getBoundingClientRect())
      return menu!.top - button!.bottom
    })).toBe(16)
  } finally { await guest.close() }
})

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('Back closes the party chat', async ({ page, browser }) => {
    const back = await androidBack(page)
    const guest = await browser.newPage()
    try {
      await rooms(page, guest)
      await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
      await page.goto('/#/live/lake')
      await open(page)
      await page.getByText('Start a party').tap()
      await close(page)
      const chat = page.getByRole('region', { name: 'Party chat' })
      await page.locator('.party-chat-open').tap()
      await expect(chat).toBeVisible()
      expect(await back(true)).toBe(false)
      await expect(chat).toHaveCount(0)
    } finally { await guest.close() }
  })
})

for (const [screen, edge, sizes, options] of [
  ['a computer', '.channel-info.toolbar', [[1280, 800]], {}],
  // The second and the third are what Safari's own bars leave of an iPhone.
  ['a phone held sideways', '.player .controls', [[844, 390], [750, 292], [808, 360]], { hasTouch: true, isMobile: true }],
] as const) test(`the party’s buttons cover no others when the picture takes the height of ${screen}`, async ({ page, browser }) => {
  const guest = await browser.newPage(options)
  try {
    await rooms(page, guest, 'build')
    await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    await guest.addInitScript(() => Reflect.set(window, 'channelPage', true))
    await page.goto('/#/video/123')
    await open(page)
    await page.getByText('Start a party').click()
    await expect(page.getByText('Leave party')).toBeVisible()
    await guest.goto('https://tally.test/party#' + code)
    await expect(guest).toHaveURL(/#\/video\/123$/)
    await guest.evaluate(() => { location.hash = '#/live/lake' })
    await expect(guest.getByRole('button', { name: 'Back to party' })).toBeVisible()
    await expect(guest.locator('.control-row').getByRole('button', { name: 'Fullscreen' })).toBeAttached()
    const covered = () => guest.evaluate(() => {
      const box = document.querySelector('.party-tools')!.getBoundingClientRect()
      return Array.from(document.querySelectorAll('.toolbar button, .control-row button')).filter(button => {
        const { left, right, top, bottom } = button.getBoundingClientRect()
        return right > box.left && left < box.right && bottom > box.top && top < box.bottom
      }).map(button => button.ariaLabel)
    })
    const free = async () => {
      for (const [width, height] of sizes) {
        await guest.setViewportSize({ width, height })
        await expect.poll(covered).toEqual([])
      }
    }
    await free()
    // The channel's bar stands above them or beside them, and needs no room for them.
    await expect(guest.locator('.toolbar')).toHaveCSS('margin-right', '0px')
    await guest.getByRole('button', { name: 'Hide chat' }).first().click()
    await expect.poll(() => guest.locator(edge).evaluate(node => innerHeight - node.getBoundingClientRect().top)).toBeLessThan(90)
    await free()
  } finally { await guest.close() }
})

test('a party stays in step after its leader opens two other seconds of the same recording', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    await rooms(page, guest, 'build')
    for (const member of [page, guest]) await member.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    // What the leader sees from second 8 on arrives after both are chosen.
    const chosen = Promise.withResolvers<void>()
    await page.route('**/fixture/tiles.mp4', async route => {
      if (Number(/\d+/.exec(route.request().headers().range ?? '')?.[0]) > 5000) await chosen.promise
      return route.fallback()
    })
    await page.goto('/#/video/123')
    await expect.poll(() => state(page)).toMatchObject({ paused: false })
    await open(page)
    await page.getByText('Start a party').click()
    await expect(page.getByText('Leave party')).toBeVisible()
    await close(page)
    await guest.goto('https://tally.test/party#' + code)
    await expect.poll(() => state(guest)).toMatchObject({ paused: false })
    const video = page.locator('.main-video')
    for (const second of [12, 16]) {
      await page.getByLabel('Channel or Twitch link').fill('https://www.twitch.tv/videos/123?t=' + second + 's')
      await page.getByLabel('Channel or Twitch link').press('Enter')
      await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.seeking && node.currentTime)).toBe(second)
      // The guest has the picture at once. A guest who still waited too would make the same mistake, and be in step again.
      await expect.poll(async () => (await state(guest)).time).toBeGreaterThan(second)
    }
    chosen.resolve()
    await expect.poll(async () => (await state(page)).time).toBeGreaterThan(16)
    await video.evaluate((node: HTMLVideoElement) => { node.pause(); node.currentTime = 4 })
    await expect.poll(() => state(guest)).toMatchObject({ paused: true, time: expect.closeTo(4, 1) })
  } finally { await guest.close() }
})

test('Sync playback requests a fresh pause from the leader and keeps each viewer’s own media', async ({ page, browser }) => {
  const guest = await browser.newPage()
  try {
    const traffic = await rooms(page, guest)
    for (const member of [page, guest]) await member.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    await guest.goto('https://tally.test/')
    await page.goto('/#/video/123')
    await expect.poll(() => state(page)).toMatchObject({ paused: false })
    await page.locator('.main-video').evaluate((node: HTMLVideoElement) => { node.pause(); node.currentTime = 11 })
    await open(page)
    await page.getByText('Start a party').click()
    await open(guest)
    await guest.getByLabel('Invite link').fill(await page.getByLabel('Invite link').inputValue())
    await guest.getByText('Join party').click()
    await expect.poll(() => state(guest)).toMatchObject({ paused: true, time: expect.closeTo(11, 1) })
    const media = await guest.locator('.main-video').elementHandle()
    await media!.evaluate((node: HTMLVideoElement) => { node.currentTime = 3 })
    await expect.poll(() => media!.evaluate((node: HTMLVideoElement) =>
      !node.seeking && Math.abs(node.currentTime - 3) < .2)).toBe(true)
    const before = traffic.length
    await guest.getByRole('button', { name: 'Sync playback' }).click()
    await expect.poll(() => state(guest)).toMatchObject({ paused: true, time: expect.closeTo(11, 1) })
    expect(await media!.evaluate(node => node.isConnected)).toBe(true)
    const clocks = traffic.slice(before).map(({ from, text }) => ({ from, ...JSON.parse(text) }))
      .filter(line => line.f === 'tally-clock')
    expect(clocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: 'guest', d: null }),
      expect.objectContaining({ from: 'host', d: expect.objectContaining({ hash: '#/video/123', paused: true }) }),
    ]))
    expect(JSON.stringify(traffic)).not.toMatch(/\.mp4|\.m3u8|cloudfront|ttvnw|media\.test/)
  } finally { await guest.close() }
})
