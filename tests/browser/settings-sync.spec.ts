import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'
import { calls, shareSwitch, sharingIcon, showing, stubSocial } from './social'

const file = (settings: object) => JSON.stringify({ version: 1, settings })
const cloud = (initial: string | null = null) => {
  let version = 0
  let data = initial
  let writes = 0
  let reads = 0
  let beforeWrite: (() => void) | undefined
  let delayRead: Promise<void> | undefined
  let loseReply = false
  const set = (next: string | null) => { data = next; version++ }
  const attach = async (page: Page, mode: 'connected' | 'locked' | 'disconnected' = 'connected') => {
    await serve(page, 'dist')
    await page.exposeFunction('settingsRead', async (path: string) => {
      expect(path).toBe('settings/v1/settings.json')
      reads++
      const snapshot = data == null ? null : { value: data, stamp: String(version) }
      const waiting = delayRead
      delayRead = undefined
      if (waiting) await waiting
      return snapshot
    })
    await page.exposeFunction('settingsWrite', (path: string, payload: string, stamp: string | null) => {
      expect(path).toBe('settings/v1/settings.json')
      beforeWrite?.()
      beforeWrite = undefined
      if ((data === null ? null : String(version)) !== stamp) return false
      writes++
      set(payload)
      if (loseReply) { loseReply = false; throw Error('No reply') }
      return true
    })
    await page.addInitScript(state => {
      let connected = state !== 'disconnected'
      let locked = state === 'locked'
      const host = window as unknown as {
        settingsRead: (path: string) => Promise<{value: string, stamp: string} | null>
        settingsWrite: (path: string, payload: string, stamp: string | null) => Promise<boolean>
        accountChanged: (change: { switched: boolean }) => void
      }
      Reflect.set(window, 'fixtureSettings', {
        account: {
          onChange: async (cb: typeof host.accountChanged) => { host.accountChanged = cb; return () => {} },
          login: async () => { connected = true; host.accountChanged({ switched: true }); return true },
        },
        fs: {
          availability: async () => connected ? 'connected' : 'disconnected',
          encryption: async () => ({ enrolled: true, unlocked: !locked }),
          unlock: async () => { locked = false; return true },
          isNotFound: (err: Error) => err.message === 'absent',
          isConflict: (err: Error) => err.message === 'changed',
          isAccountChanged: () => false,
          readFileSealed: async (path: string) => {
            const row = await host.settingsRead(path)
            if (!row) throw Error('absent')
            return { updatedAt: row.stamp, data: new TextEncoder().encode(row.value) }
          },
          promises: {
            writeFile: async (path: string, payload: string, options: {ifUpdatedAt: string | null}) => {
              if (!await host.settingsWrite(path, payload, options.ifUpdatedAt)) throw Error('changed')
            },
          },
        },
      })
    }, mode)
    await page.goto('/#/privacy')
  }
  return {
    attach, set, data: () => data && JSON.parse(data).settings, writes: () => writes, reads: () => reads,
    race: (other: string) => { beforeWrite = () => set(other) },
    loseReply: () => { loseReply = true },
    pauseRead: () => {
      const gate = Promise.withResolvers<void>()
      delayRead = gate.promise
      return gate.resolve
    },
  }
}

const appearance = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('button', { name: 'Appearance' }).click()
  return dialog
}

test('FKN settings migrate once, follow another device, merge distinct changes and sync a reset', async ({ page, browser }) => {
  const store = cloud()
  await page.addInitScript(() => {
    localStorage.setItem('tally.prefs', JSON.stringify({
      light: true, volume: .4, previews: { volume: .2 }, chat: { stripes: true, trackedUsers: 'private' },
      history: ['private'], draft: 'private', reconnect: 'private',
    }))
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
      await expect(device.locator('.now-playing')).toHaveText('Auto', { timeout: 2500 })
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
  await page.addInitScript(() => {
    localStorage.setItem('tally.prefs', JSON.stringify({ shareActivity: true }))
    Reflect.set(window, 'mediaPage', true)
  })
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

test('a synced volume change reaches the floating video and stays on return', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Document Picture-in-Picture needs desktop Chromium')
  const overScreen = { enabled: true }
  const store = cloud(file({ overScreen }))
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await store.attach(page)
  await page.evaluate(() => { location.hash = '#/live/twitchdev' })
  await expect(page.locator('.player > .over-screen')).toBeAttached()
  await page.locator('.player').hover()
  const [pip] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 4500 }),
    page.getByRole('button', { name: 'Picture in picture', exact: true }).click(),
  ])
  try {
    await expect(pip.locator('.main-video')).toHaveJSProperty('paused', false)
    store.set(file({ overScreen, volume: .46 }))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(pip.locator('.main-video')).toHaveJSProperty('volume', .46, { timeout: 2000 })
  } finally { if (!pip.isClosed()) await pip.close() }
  await expect(page.locator('.main-video')).toHaveJSProperty('volume', .46)
})
