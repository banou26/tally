import { expect, test, type Page } from '@playwright/test'
import { pages } from '../fixtures/following'
import { storage } from './cloud'
import { choose, slowEnd } from './fixture'
import { calls, shareSwitch, sharingIcon, showing, stubSocial } from './social'

const file = (settings: object) => JSON.stringify({ version: 1, settings })
const cloud = (initial?: string) => storage('settings/v1/settings.json', 'settings', initial)

const appearance = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('button', { name: 'Appearance' }).click()
  return dialog
}

test('FKN settings migrate once, follow another device, merge distinct changes and sync a reset', async ({ page, browser }) => {
  const store = cloud()
  await choose(page, {
    light: true, volume: .4, previews: { volume: .2 }, chat: { stripes: true, trackedUsers: 'private' },
    history: ['private'], draft: 'private', reconnect: 'private',
  })
  await store.attach(page)
  await expect.poll(store.writes).toBe(1)
  expect(store.data()).toEqual({ light: true, volume: .4, audible: .4, previews: { volume: .2 }, chat: { stripes: true } })
  const other = await browser.newPage({ baseURL: 'https://tally.test' })
  try {
    await store.attach(other)
    await expect(other.locator('html')).toHaveAttribute('data-theme', 'light')
    const second = await appearance(other)
    await second.getByRole('switch', { name: 'Hide viewer counts' }).click()
    await expect.poll(store.data).toMatchObject({ feed: { hideCounts: true } })
    const first = await appearance(page)
    await first.getByRole('switch', { name: 'Light theme' }).click()
    await expect.poll(store.writes).toBe(3)
    expect(store.data()).not.toHaveProperty('light')
    expect(store.data()).toMatchObject({ feed: { hideCounts: true }, chat: { stripes: true } })
    await other.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(other.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await other.evaluate(() => localStorage.getItem('tally.prefs'))).toBeNull()
    await other.reload()
    await expect((await appearance(other)).getByRole('switch', { name: 'Hide viewer counts' })).toHaveAttribute('aria-checked', 'true')
    expect(store.writes()).toBe(3)
  } finally { await other.close() }
})

test('locked settings wait for Unlock and a different FKN account cannot inherit pending edits', async ({ page }) => {
  const store = cloud(file({ light: true, feed: { reduce: true } }))
  await store.attach(page, 'locked')
  const dialog = await appearance(page)
  const unlock = dialog.getByRole('button', { name: 'Unlock FKN settings' })
  await expect(unlock).toBeVisible()
  expect(store.reads()).toBe(0)
  await unlock.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('html')).toHaveAttribute('data-reduce', '')
  await dialog.getByRole('switch', { name: 'Smaller thumbnails' }).click()
  store.set(file({ feed: { hideCounts: true } }))
  await page.evaluate(() => Reflect.get(window, 'accountChanged')({ switched: true }))
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(dialog.getByRole('switch', { name: 'Hide viewer counts' })).toHaveAttribute('aria-checked', 'true')
  await expect(dialog.getByRole('switch', { name: 'Smaller thumbnails' })).toHaveAttribute('aria-checked', 'false')
  await expect(page.locator('html')).not.toHaveAttribute('data-reduce')
  expect(store.writes()).toBe(0)
})

test('after a locked account the next one does not take over the settings of the device', async ({ page }) => {
  const store = cloud()
  await choose(page, { light: true })
  const change = await store.attach(page, 'locked')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'cloudReplies'))).toBeGreaterThan(0)
  await change({ account: 'other', locked: false })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(store.data('other')).toBeUndefined()
})

test('guest settings stay local until an explicit FKN connection and remote data does not trigger Twitch login', async ({ page }) => {
  const store = cloud(file({ chat: { fontSize: 17, trackedUsers: 'not-a-setting' }, previews: { autoplay: false } }))
  await store.attach(page, 'disconnected')
  const dialog = await appearance(page)
  const connect = dialog.getByRole('button', { name: 'Connect FKN' })
  await expect(connect).toBeVisible()
  await dialog.getByRole('switch', { name: 'Light theme' }).click()
  expect(store.reads()).toBe(0)
  expect(await page.evaluate(() => localStorage.getItem('tally.prefs'))).toBe('{"light":true}')
  await connect.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await dialog.getByRole('button', { name: 'Playback', exact: true }).click()
  await expect(dialog.getByRole('switch', { name: 'Autoplay featured previews' })).toHaveAttribute('aria-checked', 'false')
  expect(await page.evaluate(() => Reflect.has(window, 'twitchVisits'))).toBe(false)
  expect(store.writes()).toBe(0)
})

test('a guest’s change is kept when the same account connects again', async ({ page }) => {
  const store = cloud(file({}))
  const change = await store.attach(page)
  const dialog = await appearance(page)
  await expect(dialog.getByRole('button', { name: 'Sync FKN settings now' })).toBeVisible()
  await change({ connected: false }, false)
  await expect(dialog.getByRole('button', { name: 'Connect FKN' })).toBeVisible()
  await dialog.getByRole('switch', { name: 'Light theme' }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await change({ connected: true }, false)
  await expect.poll(store.data).toEqual({ light: true })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('an update of FKN that somebody took waits for a setting on its way to the account, and for the network', async ({ page, context }) => {
  const store = cloud()
  await store.attach(page)
  const dialog = await appearance(page)
  await expect(dialog.getByRole('button', { name: 'Sync FKN settings now' })).toBeVisible()
  const save = store.pauseWrite()
  await dialog.getByRole('switch', { name: 'Light theme' }).click()
  await save.arrived
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.evaluate(() => {
    Reflect.set(window, 'before', true)
    Reflect.get(window, 'takeUpdate')()
  })
  const stays = async () => {
    await page.waitForTimeout(1500)
    expect(await page.evaluate(() => Reflect.get(window, 'before'))).toBe(true)
  }
  await stays()
  await context.setOffline(true)
  save.resume()
  await expect.poll(store.data).toEqual({ light: true })
  await stays()
  await Promise.all([page.waitForEvent('load'), context.setOffline(false)])
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('a conflicting save keeps both devices’ changes within the same section and recovers a lost reply', async ({ page }) => {
  const store = cloud(file({ feed: { compact: true } }))
  await store.attach(page)
  const dialog = await appearance(page)
  const sync = dialog.getByRole('button', { name: 'Sync FKN settings now' })
  await expect(sync).toBeVisible()
  store.race(file({ feed: { compact: true, reduce: true }, chat: { timestamps: false } }))
  await dialog.getByRole('switch', { name: 'Smaller thumbnails' }).click()
  await expect.poll(store.writes).toBe(1)
  expect(store.data()).toEqual({ feed: { reduce: true }, chat: { timestamps: false } })
  await expect(dialog.getByRole('switch', { name: 'Reduce motion' })).toHaveAttribute('aria-checked', 'true')
  store.loseReply()
  await dialog.getByRole('switch', { name: 'Light theme' }).click()
  await dialog.getByRole('button', { name: 'Retry FKN settings sync' }).click()
  await expect(sync).toBeVisible()
  expect(store.data()).toEqual({ light: true, feed: { reduce: true }, chat: { timestamps: false } })
  expect(store.writes()).toBe(2)
})

test('a choice made during a save stays, and is sent with the next one', async ({ page }) => {
  const store = cloud(file({}))
  const save = store.pauseWrite()
  await store.attach(page)
  const dialog = await appearance(page)
  await dialog.getByRole('switch', { name: 'Smaller thumbnails' }).click()
  await save.arrived
  await dialog.getByRole('switch', { name: 'Light theme' }).click()
  save.resume()
  await expect.poll(store.writes).toBe(2)
  expect(store.data()).toEqual({ light: true, feed: { compact: true } })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('a late profile never replaces another account or edits made before a read completes', async ({ page }) => {
  const store = cloud(file({ light: true, chat: { timestamps: false } }))
  const resume = store.pauseRead()
  await store.attach(page)
  const dialog = await appearance(page)
  await expect.poll(store.reads).toBe(1)
  store.set(file({ feed: { compact: true } }))
  const next = store.pauseRead()
  await page.evaluate(() => Reflect.get(window, 'accountChanged')({ switched: true }))
  await expect.poll(store.reads).toBe(2)
  await dialog.getByRole('switch', { name: 'Reduce motion' }).click()
  resume()
  next()
  await expect.poll(store.writes).toBe(1)
  await expect(dialog.getByRole('switch', { name: 'Smaller thumbnails' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(store.data()).toEqual({ feed: { compact: true, reduce: true } })
})

test('an unreadable account file is not an empty file and Retry preserves local edits', async ({ page }) => {
  const store = cloud('broken')
  await store.attach(page)
  const dialog = await appearance(page)
  const retry = dialog.getByRole('button', { name: 'Retry FKN settings sync' })
  await expect(retry).toBeVisible()
  await dialog.getByRole('switch', { name: 'Light theme' }).click()
  await expect(retry).toBeVisible()
  expect(store.writes()).toBe(0)
  store.set(file({ ambient: { enabled: true } }))
  await retry.click()
  await expect.poll(store.writes).toBe(1)
  expect(store.data()).toEqual({ light: true, ambient: { enabled: true } })
})

test('a missing cloud reply does not wedge the settings dialog or undo a later refresh', async ({ page }) => {
  await page.clock.install()
  const store = cloud(file({ light: true }))
  const resume = store.pauseRead()
  await store.attach(page)
  const dialog = await appearance(page)
  await expect.poll(store.reads).toBe(1)
  await page.clock.fastForward(20_000)
  const retry = dialog.getByRole('button', { name: 'Retry FKN settings sync' })
  await expect(retry).toBeVisible()
  store.set(file({ feed: { reduce: true } }))
  await retry.click()
  await expect(page.locator('html')).toHaveAttribute('data-reduce', '')
  resume()
  await dialog.getByRole('button', { name: 'Sync FKN settings now' }).click()
  await expect.poll(store.reads).toBeGreaterThanOrEqual(3)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(store.writes()).toBe(0)
})

test('a synced music service follows the current player and turning it off reaches another device', async ({ page, browser }) => {
  const store = cloud(file({ autoMusic: 'shazam', muted: true }))
  const second = await browser.newPage()
  try {
    for (const device of [page, second]) {
      await slowEnd(device)
      await device.addInitScript(() => {
        Object.assign(window, {
          channelPage: true,
          fixturePackages: {
            list: async () => [{ uri: 'https:magni.fkn.app' }],
            install: async () => { Reflect.set(window, 'unexpectedInstall', true); return null },
          },
        })
      })
      await store.attach(device)
      await device.evaluate(() => { location.hash = '#/live/twitchdev' })
      await expect(device.locator('.now-playing')).toHaveText('Auto')
      await device.locator('.main-video').hover()
      await device.getByRole('button', { name: 'Identify music' }).click()
      await expect(device.getByLabel('Recognition service')).toHaveValue('shazam')
      expect(await device.evaluate(() => Reflect.has(window, 'unexpectedInstall'))).toBe(false)
    }
    const songToggle = page.getByRole('checkbox', { name: /Auto-identify songs/ })
    await songToggle.uncheck()
    await expect.poll(store.data).toEqual({ muted: true, autoMusic: false })
    await second.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(second.getByRole('checkbox', { name: /Auto-identify songs/ })).not.toBeChecked()
    await expect(second.locator('.main-video')).toHaveJSProperty('muted', true)
    expect(await page.evaluate(() => localStorage.getItem('tally.prefs'))).toBeNull()
  } finally { await second.close() }
})

test('sharing starts and ends with the switch of another device', async ({ page }) => {
  const store = cloud(file({}))
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await store.attach(page)
  await stubSocial(page)
  await page.evaluate(() => { location.hash = '#/video/123' })
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  for (const shareActivity of [true, false]) {
    store.set(file({ shareActivity }))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(sharingIcon(page)).toHaveCount(shareActivity ? 1 : 0)
    expect(!!await showing(page)).toBe(shareActivity)
  }
})

test('an old copy of the switch on this device shares nothing before the account answers', async ({ page }) => {
  const store = cloud(file({}))
  const answer = store.pauseRead()
  await choose(page, { shareActivity: true })
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await store.attach(page)
  await stubSocial(page)
  await page.evaluate(() => { location.hash = '#/video/123' })
  await expect.poll(() => page.locator('.main-video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(.3)
  // Changing something else meanwhile is no answer.
  await page.keyboard.press('m')
  await page.getByRole('button', { name: 'Watch together' }).click()
  await expect(shareSwitch(page)).toBeEnabled()
  answer()
  await expect(shareSwitch(page)).not.toBeChecked()
  // Once the change is saved and read again, another account has to answer for itself.
  await expect.poll(store.reads).toBe(2)
  const next = store.pauseRead()
  await page.evaluate(() => Reflect.get(window, 'accountChanged')({ switched: true }))
  await expect(shareSwitch(page)).toBeChecked()
  next()
  await expect(shareSwitch(page)).not.toBeChecked()
  expect(store.data()).toEqual({ muted: true })
  expect(await calls(page)).toEqual([])
})

test('a remote appearance change cannot unmute video that the browser started muted', async ({ page }) => {
  const store = cloud(file({}))
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await store.attach(page)
  await page.evaluate(() => { location.hash = '#/live/twitchdev' })
  const video = page.locator('.main-video')
  await expect(video).toHaveJSProperty('paused', false)
  await video.evaluate((v: HTMLVideoElement) => { v.muted = true })
  store.set(file({ light: true }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(video).toHaveJSProperty('muted', true)
  await expect(video).toHaveJSProperty('paused', false)
})

test('a synced volume change reaches the video in native PiP and stays on return', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native video PiP requires Chromium in this suite')
  const overScreen = { enabled: true }
  const store = cloud(file({ overScreen }))
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await store.attach(page)
  await page.evaluate(() => { location.hash = '#/live/twitchdev' })
  await expect(page.locator('.player > .over-screen')).toBeAttached()
  await page.locator('.player').hover()
  await page.getByRole('button', { name: 'Picture in picture', exact: true }).click()
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.className)).toBe('pip-mirror')
  expect(page.context().pages()).toHaveLength(1)
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
  store.set(file({ overScreen, volume: .46 }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.locator('.main-video')).toHaveJSProperty('volume', .46, { timeout: 2000 })
  await page.getByRole('button', { name: 'Return video to tab' }).click()
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement)).toBeNull()
  await expect(page.locator('.main-video')).toHaveJSProperty('volume', .46)
})

test('Following Timeline ignores a synced layout while Videos keeps its own choice across devices', async ({ page, browser }) => {
  const store = cloud(file({ feed: { followingTimelineView: 'timeline', followingVideosView: 'grid', continueView: 'timeline' } }))
  const start = async (device: Page) => {
    await device.addInitScript(pages => {
      if (window === top) sessionStorage.setItem('tally.reconnect', '1')
      Object.assign(window, { fixtureReturning: true, fixtureLive: {}, fixturePages: pages, mediaPage: true })
    }, pages)
    await store.attach(device, 'connected', '/#/following/timeline')
    await expect(device.getByRole('region', { name: 'Recording calendar' })).toBeVisible()
    await expect(device.getByRole('group', { name: 'Recording view' })).toHaveCount(0)
    await device.getByRole('navigation', { name: 'Following views' }).getByRole('link', { name: 'Videos' }).click()
  }
  await start(page)
  await expect(page.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true')
  expect(store.writes()).toBe(0)
  await page.getByRole('button', { name: 'Calendar view' }).click()
  await expect.poll(store.data).toEqual({ feed: { followingVideosView: 'calendar', continueView: 'timeline' } })
  const other = await browser.newPage({ baseURL: 'https://tally.test' })
  try {
    await start(other)
    await expect(other.getByRole('button', { name: 'Calendar view' })).toHaveAttribute('aria-pressed', 'true')
    await expect(other.getByRole('region', { name: 'Recording calendar' })).toBeVisible()
    expect(store.writes()).toBe(1)
    expect(await other.evaluate(() => localStorage.getItem('tally.prefs'))).toBeNull()
  } finally { await other.close() }
})
