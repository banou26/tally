import { expect, test, type Page } from '@playwright/test'
import { choose, serve } from './fixture'
import { calls, stubSocial } from './social'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const video = (page: Page) => page.locator('video.main-video')
const checks = (page: Page) => page.evaluate(() => Reflect.get(window, 'recordingChecks') ?? [])
const playing = async (page: Page) => {
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 2 &&
    v.currentSrc.startsWith('blob:') && v.getVideoPlaybackQuality().totalVideoFrames > 2)).toBe(true)
}
const open = async (page: Page, flags: Record<string, boolean | number>, restored = '', dir = 'dist') => {
  await serve(page, dir)
  const loads = await stubSocial(page)
  await page.addInitScript(({ flags, restored }) => {
    if (restored) localStorage.setItem('tally.reconnect', restored)
    Object.assign(window, { fixtureReturning: true, mediaPage: true, recordingAllowed: true, ...flags })
  }, { flags, restored })
  await page.goto('/#/video/2963177239?t=4s')
  return loads
}

for (const [backend, cookies] of [['1', 'native'], ['cloud', 'persistent']] as const) {
  test('a refused recording master starts through the restored ' + cookies + ' session at the requested time', async ({ page }) => {
    await choose(page, { shareActivity: true, autoWatchTogether: true })
    const loads = await open(page, { recordingStatus: 403 }, backend)
    await playing(page)
    expect(await video(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(4)
    // Friends may not have access to it, so Social hears nothing.
    expect(loads()).toBe(1)
    expect(await calls(page)).toEqual([])
    expect(await checks(page)).toEqual([{ id: '2963177239', cookies }])
    await expect(button(page, 'Download')).toHaveCount(0)
    await expect(button(page, 'Mini player')).toHaveCount(0)
    await button(page, 'Identify music').click()
    await expect(page.getByRole('group', { name: 'Identify music' })).toBeVisible()
    await expect(page.getByLabel('Auto-identify songs')).toHaveCount(0)
    await button(page, 'Close identify music').click()
    await expect(page.locator('iframe[title="Twitch account"], .player iframe, .player-message')).toHaveCount(0)
    expect(await page.evaluate(() => JSON.stringify([location.href, history.state, localStorage, sessionStorage, document.body.innerHTML])))
      .not.toMatch(/recording-signature|\/viewer\/tiles|nauth=|nauthsig=/)
    await button(page, 'User menu').click()
    await button(page, 'Log Out').click()
    await expect(button(page, 'Sign in')).toBeVisible()
    await expect(video(page)).toHaveJSProperty('paused', true)
    // Chromium can retain the old currentSrc string after unloading the MediaSource.
    await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) =>
      [v.hasAttribute('src'), v.readyState, v.networkState, v.buffered.length, v.currentTime])).toEqual([false, 0, 0, 0, 0])
    expect(await checks(page)).toHaveLength(1)
  })
}

test('a recording that needs the viewer’s access comes back where it broke off, still paused', async ({ page }) => {
  await open(page, { recordingStatus: 403 }, '1')
  await playing(page)
  await video(page).evaluate((v: HTMLVideoElement) => {
    v.pause()
    v.currentTime = 15
  })
  const place = () => video(page).evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 2 && Math.round(v.currentTime))
  await expect.poll(place).toBe(15)
  await page.evaluate(() => {
    const watch = new MutationObserver(() => { if (document.querySelector('.player-message')) Reflect.set(window, 'gaveUp', true) })
    watch.observe(document.body, { childList: true, subtree: true })
    document.querySelector('video.main-video')!.dispatchEvent(new Event('error'))
  })
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible()
  await expect.poll(place).toBe(15)
  await expect(video(page)).toHaveJSProperty('paused', true)
  expect(await checks(page)).toHaveLength(2)
  expect(await page.evaluate(() => Reflect.get(window, 'gaveUp'))).toBeUndefined()
})

test('signing in after a declined guest recording automatically resumes the selected VOD', async ({ page }) => {
  await open(page, { forbidden: true })
  await expect(button(page, 'Log in to check access')).toBeVisible()
  expect(await checks(page)).toEqual([])
  await button(page, 'Log in to check access').click()
  await playing(page)
  expect(await checks(page)).toHaveLength(1)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['2963177239'])
})

test('a recording waits for Retry after Evaluation was declined at sign-in', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'skipAccess', ['evaluation']))
  await open(page, { recordingStatus: 403 })
  await button(page, 'Log in to check access').click()
  await expect(page.getByText('Couldn’t confirm access to this video.')).toBeVisible()
  await expect(button(page, 'Retry')).toBeVisible()
  expect(await checks(page)).toHaveLength(0)
  expect(await page.evaluate(() => Reflect.get(window, 'frameAsks'))).not.toContain('evaluation')
  await button(page, 'Retry').click()
  await playing(page)
  expect(await checks(page)).toHaveLength(1)
})

for (const flag of ['recordingAllowed', 'denyEvaluation']) {
  test('a viewer recording refusal stays stopped for ' + flag, async ({ page }) => {
    await open(page, { recordingStatus: 403, [flag]: flag === 'denyEvaluation' }, '1')
    await expect(page.getByText('Couldn’t confirm access to this video.')).toBeVisible()
    await expect(button(page, 'Retry')).toBeVisible()
    await expect(page.getByTitle('Twitch account', { exact: true })).toHaveCount(0)
    expect(await checks(page)).toHaveLength(flag === 'denyEvaluation' ? 0 : 1)
    expect(await page.evaluate(() => Reflect.get(window, 'mediaVisits').some((r: { hostname: string }) =>
      r.hostname.endsWith('.cloudfront.net')))).toBe(false)
    await expect(video(page)).toHaveJSProperty('paused', true)
  })
}

test('a confirmed subscription restriction stops cleanly and Retry plays when access changes', async ({ page }) => {
  await open(page, { recordingStatus: 403, recordingSubOnly: true }, '1')
  await expect(page.getByText('This recording requires a channel subscription.')).toBeVisible()
  await expect(video(page)).toHaveJSProperty('paused', true)
  await expect(button(page, 'Download')).toHaveCount(0)
  await expect(page.getByTitle('Twitch account', { exact: true })).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window, 'recordingSubOnly', false))
  await button(page, 'Retry').click()
  await playing(page)
  expect(await checks(page)).toHaveLength(2)
  expect(await video(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(4)
  await expect(page.locator('.player-message')).toHaveCount(0)
})

test('a refused account playlist alone is not a subscription diagnosis', async ({ page }) => {
  await open(page, { recordingStatus: 403, recordingDenied: true }, 'cloud')
  await expect(page.getByText('Twitch declined playback for this account.')).toBeVisible()
  await expect(video(page)).toHaveJSProperty('paused', true)
  await expect(page.locator('.player-message')).not.toContainText('subscription')
  await expect(button(page, 'Retry')).toBeVisible()
  expect(await checks(page)).toHaveLength(1)
})

test('a late recording approval cannot play after changing the selection', async ({ page }) => {
  await open(page, { recordingStatus: 403, holdRecording: true }, '1')
  await expect.poll(() => checks(page)).toHaveLength(1)
  await page.evaluate(() => {
    Reflect.set(window, 'recordingStatus', undefined)
    location.hash = '#/video/222'
  })
  await playing(page)
  await page.evaluate(() => Reflect.get(window, 'releaseRecording')())
  await expect(page.getByTitle('Twitch account', { exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'mediaVisits').some((r: { pathname: string }) =>
    r.pathname.startsWith('/viewer/')))).toBe(false)
  expect(await checks(page)).toHaveLength(1)
})

test('a Twitch-style recording path starts a public recording without an account check', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Object.assign(window, { fixtureReturning: true, mediaPage: true }))
  await page.goto('/videos/123?t=3s&ref=discard')
  await expect(page).toHaveURL('https://tally.test/#/video/123?t=3s')
  await playing(page)
  const original = await video(page).elementHandle()
  await expect(button(page, 'Choose recording range')).toBeVisible()
  await button(page, 'More channel options').click()
  await expect(button(page, 'Download')).toBeVisible()
  await page.keyboard.press('Escape')
  await button(page, 'Sign in').click()
  await expect(page.getByRole('link', { name: 'Following', exact: true })).toBeVisible()
  expect(await original!.evaluate(node => node.isConnected)).toBe(true)
  expect(await checks(page)).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['123'])
})

test('leaving a recording cancels a pending replay emote lookup without an unhandled rejection', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.name))
  await page.addInitScript(() => {
    const send = window.fetch
    window.fetch = (url, init) => {
      if (String(url) !== 'https://api.betterttv.net/3/cached/emotes/global') return send(url, init)
      Reflect.set(window, 'emotesPending', true)
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => {
        Reflect.set(window, 'emotesStopped', true)
        reject(init.signal?.reason)
      }, { once: true }))
    }
  })
  await open(page, {})
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'emotesPending'))).toBe(true)
  await page.evaluate(() => { location.hash = '#/directory' })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'emotesStopped'))).toBe(true)
  await expect(page.getByRole('heading', { name: 'Browse', exact: true })).toBeVisible()
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  expect(errors).toEqual([])
})
