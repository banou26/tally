import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { serve, serveChannels } from './fixture'

const channel = (page: Page, login: string) =>
  page.getByRole('navigation', { name: 'Channels' }).locator('a[href="/' + login + '"], a[href="#/live/' + login + '"]')
const video = (page: Page) => page.locator('.player video')
const frames = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => {
  const stats = v.getVideoPlaybackQuality()
  return stats.totalVideoFrames - stats.droppedVideoFrames
})
const lookups = (page: Page) => page.evaluate(() => Reflect.get(window, 'playbackLookups'))
const requests = (page: Page) => page.evaluate(() => Reflect.get(window, 'mediaVisits') as { hostname: string, pathname: string }[])

for (const dir of ['build', 'dist']) {
  test(dir + ' starts the selected Twitch broadcast from a single click, without a video link or player frame', async ({ page }) => {
    await serveChannels(page, dir)
    await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
    const direct: string[] = []
    page.on('request', req => {
      if (req.url() === 'https://gql.twitch.tv/gql') {
        const query = req.postDataJSON()?.query
        if (query?.startsWith('query Tally') && !/PlaybackAccessToken|isForbidden/i.test(query)) return
      }
      if (/^(gql\.twitch\.tv|player\.twitch\.tv|.+\.ttvnw\.net)$/.test(new URL(req.url()).hostname)) direct.push(req.resourceType())
    })
    await page.goto('/')
    if (dir === 'build') await page.locator('.tile[href="/turtlesandchill"]').click()
    else await channel(page, 'turtlesandchill').click()
    await expect.poll(() => frames(page)).toBeGreaterThan(5)
    await expect(page.locator('.edge')).toBeVisible()
    await expect(video(page)).toHaveJSProperty('paused', false)
    await expect(video(page)).toHaveJSProperty('muted', false)
    await expect(page.getByRole('log')).toBeVisible()
    await expect(page.locator('iframe, .player-message, .center-play')).toHaveCount(0)
    expect(await lookups(page)).toEqual(['turtlesandchill'])
    const reads = await requests(page)
    expect(reads.slice(0, 3).map(item => item.hostname + item.pathname)).toEqual([
      'gql.twitch.tv/gql', 'usher.ttvnw.net/api/channel/hls/turtlesandchill.m3u8', 'region.playlist.ttvnw.net/live/tiles.m3u8',
    ])
    // Twitch's page is large and says nothing the channel listing has not said.
    expect(reads.filter(item => item.hostname === 'www.twitch.tv')).toEqual([])
    expect(reads.some(item => item.hostname === 'edge.region.hls.ttvnw.net' && item.pathname === '/live/tiles.mp4')).toBe(true)
    if (dir === 'dist') {
      const sites: string[] = JSON.parse(readFileSync('dist/package.json', 'utf8')).fkn.network
      for (const { hostname } of reads) {
        expect(sites.some(host => host === hostname || (host.startsWith('*.') && hostname.endsWith(host.slice(1)))), hostname).toBe(true)
      }
      expect(sites).not.toContain('<all_urls>')
      expect(sites).not.toContain('*.ttvnw.net')
    }
    expect(reads.some(item => item.pathname === '/cover.png')).toBe(false)
    expect(direct).toEqual([])
    expect(await page.evaluate(() => Reflect.get(window, 'scriptRan'))).toBeUndefined()
    expect(await page.evaluate(() => JSON.stringify([location.href, history.state, document.title, document.body.innerHTML,
      Object.entries(localStorage), Object.entries(sessionStorage)]))).not.toMatch(/signed-test|sample&|token=|\.m3u8\?/)
    const old = await video(page).elementHandle()
    await channel(page, 'bobross').click()
    await expect.poll(() => lookups(page)).toEqual(['turtlesandchill', 'bobross'])
    await expect.poll(() => frames(page)).toBeGreaterThan(5)
    expect(await old?.evaluate(v => !v.isConnected && !v.getAttribute('src') && (v as HTMLVideoElement).paused)).toBe(true)
  })
}

const autoplay = async (page: Page, policy: 'muted' | 'gesture') => {
  await serveChannels(page)
  await page.addInitScript(rule => {
    Reflect.set(window, 'channelPage', true)
    const attempts: boolean[] = []
    Reflect.set(window, 'playAttempts', attempts)
    let starts = 0
    document.addEventListener('play', event => {
      if (event.target instanceof HTMLVideoElement) Reflect.set(window, 'playStarts', ++starts)
    }, true)
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      // A late MediaSource attachment can make hls.js call play() on an already playing video.
      if (!this.paused || Reflect.get(window, 'allowPlayback')) return play.call(this)
      attempts.push(this.muted)
      if (this.muted && rule === 'muted') return play.call(this)
      return Promise.reject(new DOMException('Playback needs a gesture', 'NotAllowedError'))
    }
  }, policy)
  await page.goto('/#/live/twitchdev')
}

test('autoplay denied with sound retries muted once and leaves the player usable', async ({ page }) => {
  await autoplay(page, 'muted')
  await expect.poll(() => frames(page)).toBeGreaterThan(5)
  expect(await page.evaluate(() => Reflect.get(window, 'playAttempts'))).toEqual([false, true])
  expect(await page.evaluate(() => Reflect.get(window, 'playStarts'))).toBe(1)
  await page.getByRole('button', { name: 'Unmute', exact: true }).click()
  await expect(video(page)).toHaveJSProperty('muted', false)
  await expect(video(page)).toHaveJSProperty('paused', false)
})

test('dragging the volume slider after muted autoplay keeps the selected level as the video advances', async ({ page }) => {
  await autoplay(page, 'muted')
  await expect.poll(() => frames(page)).toBeGreaterThan(5)
  const slider = page.getByLabel('Volume', { exact: true })
  await expect(slider).toHaveValue('0')
  await slider.hover()
  const box = (await slider.boundingBox())!
  const level = () => slider.evaluate((el: HTMLInputElement) => el.valueAsNumber)
  const drag = (fraction: number) => page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2, { steps: 8 })
  await drag(.05)
  await page.mouse.down()
  await drag(.63)
  await page.mouse.up()
  const chosen = await level()
  expect(chosen).toBeGreaterThan(.58)
  expect(chosen).toBeLessThan(.75)
  const before = await frames(page)
  await expect.poll(() => frames(page)).toBeGreaterThan(before + 8)
  await expect(video(page)).toHaveJSProperty('muted', false)
  await expect(video(page)).toHaveJSProperty('volume', chosen)
  expect(await level()).toBe(chosen)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tally.prefs')!).volume)).toBe(chosen)
})

test('muted autoplay is local to that video and never replaces the viewer’s sound choice', async ({ page }) => {
  await autoplay(page, 'muted')
  await expect.poll(() => frames(page)).toBeGreaterThan(5)
  await expect(video(page)).toHaveJSProperty('muted', true)
  await page.evaluate(() => Reflect.set(window, 'allowPlayback', true))
  await channel(page, 'bobross').click()
  await expect.poll(() => lookups(page)).toEqual(['twitchdev', 'bobross'])
  await expect.poll(() => frames(page)).toBeGreaterThan(5)
  await expect(video(page)).toHaveJSProperty('muted', false)
})

test('a browser that denies both autoplay attempts can still start with a gesture', async ({ page }) => {
  await autoplay(page, 'gesture')
  const resume = page.getByRole('button', { name: 'Resume playback' })
  await expect(resume).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'playAttempts'))).toEqual([false, true])
  await page.evaluate(() => Reflect.set(window, 'allowPlayback', true))
  await resume.click()
  await expect.poll(() => frames(page)).toBeGreaterThan(5)
  expect(await lookups(page)).toEqual(['twitchdev'])
})

test('switching channels while Twitch is responding cancels the old public lookup', async ({ page }) => {
  await serveChannels(page)
  await page.addInitScript(() => {
    Reflect.set(window, 'channelPage', true)
    Reflect.set(window, 'waitingChannel', 'twitchdev')
  })
  await page.goto('/')
  await channel(page, 'twitchdev').click()
  await expect.poll(() => lookups(page)).toEqual(['twitchdev'])
  await channel(page, 'turtlesandchill').click()
  await expect.poll(() => frames(page)).toBeGreaterThan(5)
  expect(await page.evaluate(() => Reflect.get(window, 'lookupCancelled'))).toBe(true)
  const masters = (await requests(page)).filter(item => item.hostname === 'usher.ttvnw.net')
  expect(masters.map(item => item.pathname)).toEqual(['/api/channel/hls/turtlesandchill.m3u8'])
})

test('one click recovers a temporary playback lookup failure and opens the playlist only once', async ({ page }) => {
  await serveChannels(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'channelPage', true)
    Reflect.set(window, 'lookupFailures', [503])
  })
  await page.goto('/')
  await channel(page, 'twitchdev').click()
  await expect.poll(() => frames(page)).toBeGreaterThan(5)
  expect(await lookups(page)).toEqual(['twitchdev', 'twitchdev'])
  const sent = await requests(page)
  expect(sent.filter(r => r.hostname === 'www.twitch.tv')).toHaveLength(0)
  expect(sent.filter(r => r.hostname === 'usher.ttvnw.net')).toHaveLength(1)
  await expect(page.locator('iframe, .player-message, .center-play')).toHaveCount(0)
})

for (const condition of ['offline', 'forbidden', 'failed']) {
  test('a channel that is ' + condition + ' keeps chat and offers a fresh retry without asking for a URL', async ({ page }) => {
    await serve(page)
    await page.addInitScript(kind => {
      Reflect.set(window, 'channelPage', true)
      Reflect.set(window, 'forbidden', kind === 'forbidden')
      Reflect.set(window, 'playlistStatus', kind === 'offline' ? 404 : 403)
    }, condition)
    await page.goto('/#/live/twitchdev')
    await expect(page.getByText(condition === 'offline' ? 'Channel is offline' : 'Stream unavailable')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open video link' })).toHaveCount(0)
    await expect(page.locator('.player-message a, a[href*="twitch.tv"]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
    await expect(page.locator('iframe')).toHaveCount(0)
    const chat = await page.getByRole('log').elementHandle()
    expect((await requests(page)).filter(item => item.hostname === 'usher.ttvnw.net')).toHaveLength(condition === 'forbidden' ? 0 : 1)
    expect(await lookups(page)).toEqual(['twitchdev'])
    await page.evaluate(() => {
      Reflect.set(window, 'forbidden', false)
      Reflect.set(window, 'playlistStatus', 0)
    })
    await page.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect.poll(() => frames(page)).toBeGreaterThan(5)
    expect(await lookups(page)).toEqual(['twitchdev', 'twitchdev'])
    expect(await chat?.evaluate(el => el.isConnected)).toBe(true)
  })
}
