import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { invite } from '../fixtures/party'
import { choose, olderFirefox, serve } from './fixture'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

type MagniCall = {
  kind: string, uri?: string, protocol?: string, provider?: string, samples?: number, sourceUrl?: string, noConfirm?: boolean
}
const magniCalls = (page: Page) => page.evaluate(() => Reflect.get(window, 'magniCalls') as MagniCall[])

const prepare = async (page: Page, dir = 'build', muted = false, preinstalled = false) => {
  await serve(page, dir)
  await choose(page, { muted })
  await page.addInitScript(preinstalled => {
    Object.assign(window, { mediaPage: true, broadcastEnded: true })
    const calls: MagniCall[] = []
    let installed = preinstalled
    Reflect.set(window, 'magniCalls', calls)
    Reflect.set(window, 'magniDeclineInstall', false)
    Reflect.set(window, 'fixturePackages', {
      list: async () => installed ? [{ uri: 'https:magni.fkn.app' }] : [],
      install: async (uri: string, options?: { noConfirm?: boolean, signal?: AbortSignal }) => {
        calls.push({ kind: 'install', uri, noConfirm: options?.noConfirm })
        if (options?.signal && Reflect.get(window, 'holdManualInstall')) {
          const signal = options.signal
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
          Reflect.set(window, 'installAborted', true)
          return null
        }
        if (Reflect.get(window, 'magniDeclineInstall')) return null
        installed = true
        return { uri }
      },
      connect: async (uri: string, options: { protocol: string }) => {
        calls.push({ kind: 'connect', uri, protocol: options.protocol })
        if (!installed) throw Object.assign(Error('Missing'), { code: 'not-installed' })
        return {
          closed: new Promise<void>(() => {}),
          remote: {
            identify: async (samples: Float32Array, provider: string, sourceUrl?: string) => {
              calls.push({ kind: 'identify', provider, samples: samples.length, sourceUrl })
              if (Reflect.get(window, 'magniHold')) {
                await new Promise(resolve => Reflect.set(window, 'magniRelease', resolve))
              }
              if (provider === 'google') return {
                status: 'match',
                track: { provider, title: 'Night #2', artist: 'R&B + Co', url: 'https://www.youtube.com/results?search_query=old' },
              }
              return {
                status: 'match',
                track: {
                  provider,
                  title: 'Night Drive',
                  artist: 'Solstice',
                  album: 'Dusk',
                  year: '2025',
                  url: 'https://www.shazam.com/track/42',
                },
              }
            },
            identifyAll: async (samples: Float32Array, sourceUrl?: string) => {
              calls.push({ kind: 'identifyAll', samples: samples.length, sourceUrl })
              return {
                shazam: {
                  status: 'match',
                  track: { provider: 'shazam', title: 'Echoes', artist: 'Dawn', url: 'https://www.shazam.com/track/77',
                    artwork: 'https://is1-ssl.mzstatic.com/cover.jpg' },
                },
                google: {
                  status: 'match',
                  track: { provider: 'google', title: 'Echoes', artist: 'Dawn', youtubeId: 'abcDEF123_-',
                    artwork: 'https://encrypted-tbn0.gstatic.com/echoes' },
                },
                audd: { status: 'error', reason: 'limit' },
              }
            },
          },
        }
      },
    })
  }, preinstalled)
  const dirPath = 'tests/fixtures/media/continuity/primary'
  await page.route('https://tally.test/fixture/tiles.m3u8', route => route.fulfill({
    body: readFileSync(dirPath + '.m3u8', 'utf8').replaceAll('primary.mp4', 'tiles.mp4'),
  }))
  await page.route('https://tally.test/fixture/tiles.mp4', route => {
    const bytes = readFileSync(dirPath + '.mp4')
    const range = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? '')
    if (!range) return route.fulfill({ body: bytes })
    const end = Math.min(Number(range[2]), bytes.length - 1)
    return route.fulfill({
      status: 206,
      body: bytes.subarray(Number(range[1]), end + 1),
      headers: { 'Content-Range': 'bytes ' + range[1] + '-' + end + '/' + bytes.length },
    })
  })
}

const openChannel = async (page: Page, dir?: string, muted?: boolean, preinstalled?: boolean) => {
  await prepare(page, dir, muted, preinstalled)
  await page.goto('/#/live/twitchdev')
  const video = page.locator('video.main-video')
  await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(0.1)
  return video
}

test('defaults to All services and waits for Listen before sending one sample', async ({ page }) => {
  const video = await openChannel(page, 'dist')
  const covers: string[] = []
  await page.route(/^https:\/\/(is1-ssl\.mzstatic\.com|encrypted-tbn0\.gstatic\.com)\//, route => {
    expect(route.request().headers().referer).toBeUndefined()
    covers.push(new URL(route.request().url()).hostname)
    if (covers.length === 1) return route.fulfill({ status: 404, body: '' })
    return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>' })
  })
  await button(page, 'Identify music').click()
  const panel = page.getByRole('group', { name: 'Identify music' })
  await expect(panel).toBeVisible()
  await expect(panel.getByLabel('Recognition service')).toHaveValue('all')
  await expect(panel).toContainText('Shazam (fingerprint), Google and AudD (audio clip)')
  expect(await page.evaluate(() => Reflect.get(window, 'magniCalls'))).toEqual([])
  await panel.getByRole('button', { name: 'Listen', exact: true }).click()
  await expect(panel.getByText('Listening…')).toBeVisible()
  await expect(panel.getByText('Echoes')).toBeVisible({ timeout: 14_000 })
  await expect(panel.getByText('Dawn')).toBeVisible()
  const cover = panel.locator('.music-match img')
  await expect(cover).toBeVisible({ timeout: 1200 })
  await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(100)
  expect(covers).toEqual(['is1-ssl.mzstatic.com', 'encrypted-tbn0.gstatic.com'])
  await expect(panel.getByRole('link', { name: 'Shazam', exact: true })).toHaveAttribute('href', 'https://www.shazam.com/track/77')
  await expect(panel.getByRole('link', { name: 'FTube', exact: true })).toHaveAttribute('href', 'https://ftube.fkn.app/watch?v=abcDEF123_-')
  // Firefox can give the video its menu even when the link receives contextmenu through a translucent panel.
  await expect(panel).toHaveCSS('background-color', /^rgb\(/)
  await expect(panel).toHaveCSS('opacity', '1')
  for (const link of await panel.getByRole('link').all()) {
    await link.evaluate(node => {
      node.addEventListener('contextmenu', event => Reflect.set(node, 'menuEvent', event), { once: true })
    })
    await link.click({ button: 'right' })
    expect(await link.evaluate(node => {
      const event = Reflect.get(node, 'menuEvent') as MouseEvent
      return !event.defaultPrevented && document.elementsFromPoint(event.clientX, event.clientY).some(el => el instanceof HTMLVideoElement)
    })).toBe(true)
  }
  await expect(panel.getByText('AudD · Search limit reached. Try again later.')).toBeVisible()
  const calls = await magniCalls(page)
  expect(calls[0]).toEqual({ kind: 'connect', uri: 'https:magni.fkn.app', protocol: 'magni@1' })
  expect(calls[1]).toMatchObject({ kind: 'install', uri: 'https:magni.fkn.app', noConfirm: true })
  expect(calls[2]).toEqual({ kind: 'connect', uri: 'https:magni.fkn.app', protocol: 'magni@1' })
  expect(calls).toHaveLength(4)
  expect(calls[3]).toMatchObject({ kind: 'identifyAll', sourceUrl: 'https://tally.fkn.app/twitchdev' })
  expect(calls[3]?.samples).toBeGreaterThan(16_000 * 3)
  expect(await video.evaluate(el => (el as HTMLVideoElement).paused)).toBe(false)
})

test('a viewer can still choose Shazam alone before capturing audio', async ({ page }) => {
  await openChannel(page)
  await button(page, 'Identify music').click()
  const panel = page.getByRole('group', { name: 'Identify music' })
  await panel.getByLabel('Recognition service').selectOption('shazam')
  await expect(panel).toContainText('audio fingerprint to Shazam')
  await panel.getByRole('button', { name: 'Listen', exact: true }).click()
  await expect(panel.getByText('Night Drive')).toBeVisible({ timeout: 14_000 })
  await expect(panel.locator('.music-match img')).toHaveCount(0)
  await expect(panel.getByRole('link', { name: 'Shazam', exact: true })).toHaveAttribute('href', 'https://www.shazam.com/track/42')
  const calls = await magniCalls(page)
  expect(calls.at(-1)).toMatchObject({ kind: 'identify', provider: 'shazam', sourceUrl: 'https://tally.fkn.app/twitchdev' })
  expect(calls).toHaveLength(4)
})

for (const media of ['clip', 'public recording', 'subscriber recording']) {
  test('Magni gets only a public broadcaster when identifying a ' + media, async ({ page }) => {
    const restricted = media === 'subscriber recording'
    await prepare(page)
    await page.addInitScript(restricted => {
      Reflect.set(window, 'catalogPage', true)
      if (restricted) {
        localStorage.setItem('tally.reconnect', '1')
        Object.assign(window, { fixtureReturning: true, recordingStatus: 403, recordingAllowed: true })
      }
    }, restricted)
    await page.route('https://gql.twitch.tv/gql', route => {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      const { query } = route.request().postDataJSON()
      const owner = { id: '77', login: 'Painter_1', displayName: 'Painter' }
      const data = query.includes('query TallyClip(') ? { clip: { broadcaster: owner, curator: { login: 'editor' } } }
        : query.includes('query TallyVideo(') ? { video: { owner } } : {}
      return route.fulfill({ headers, json: { data } })
    })
    await page.goto(media === 'clip' ? '/#/clip/Demo' : '/#/video/123')
    await expect(page.getByRole('link', { name: 'Painter', exact: true })).toHaveAttribute('href', '#/channel/painter_1')
    await expect.poll(() => page.locator('video.main-video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.1)
    if (restricted) expect(await page.evaluate(() => Reflect.get(window, 'recordingChecks'))).toMatchObject([{ id: '123' }])
    await button(page, 'Identify music').click()
    await button(page, 'Listen').click()
    await expect(page.getByText('Echoes', { exact: true })).toBeVisible({ timeout: 14_000 })
    expect((await magniCalls(page)).at(-1)).toMatchObject({
      kind: 'identifyAll', sourceUrl: restricted ? undefined : 'https://tally.fkn.app/painter_1',
    })
  })
}

for (const from of ['Search', 'Search suggestion', 'Watch with live chat']) {
  test(from + ' keeps the public channel when recording details are missing', async ({ page }) => {
    await prepare(page)
    await page.addInitScript(() => Reflect.set(window, 'catalogPage', true))
    await page.route('https://gql.twitch.tv/gql', route => {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      const { query } = route.request().postDataJSON()
      const video = { id: '321', title: 'Evening sketch', lengthSeconds: 30, resourceRestriction: null }
      const user = { login: 'twitchdev', displayName: 'TwitchDev' }
      const data = query.includes('query TallySearch') ? { searchUsers: { edges: [{ node: user }] } }
        : query.includes('query TallyBroadcasts') ? { user: { ...user, videos: { edges: [{ node: video }] } } } : {}
      return route.fulfill({ headers, json: { data } })
    })
    if (from === 'Watch with live chat') {
      await page.goto('/#/live/twitchdev')
      await button(page, 'Recent broadcasts').click()
      await button(page, 'Watch with live chat').click()
      await expect(page.getByText('Recording · Evening sketch')).toBeVisible()
    } else {
      await page.goto('/#/search?term=twitchdev')
      await page.getByRole('link', { name: 'Evening sketch', exact: true }).click()
      await expect(page).toHaveURL(/#\/video\/321$/)
    }
    if (from === 'Search suggestion') {
      await expect.poll(() => page.evaluate(() => localStorage.getItem('tally.library'))).toContain('history/video/321')
      await page.goto('/')
      await page.getByRole('combobox', { name: /Channel or Twitch link/ }).fill('Evening')
      await page.getByRole('option', { name: /Evening sketch/ }).click()
      await expect(page).toHaveURL(/#\/video\/321(?:\?t=\d+s)?$/)
    }
    await expect.poll(() => page.locator('video.main-video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.1)
    await button(page, 'Identify music').click()
    await button(page, 'Listen').click()
    await expect(page.getByText('Echoes', { exact: true })).toBeVisible({ timeout: 14_000 })
    expect((await magniCalls(page)).at(-1)).toMatchObject({ kind: 'identifyAll', sourceUrl: 'https://tally.fkn.app/twitchdev' })
  })
}

test('a direct stream keeps its address and the previous channel out of a Google search', async ({ page }) => {
  const video = await openChannel(page)
  const field = page.getByRole('combobox', { name: /Channel or Twitch link/ })
  await field.fill('https://media.test/master.m3u8?private=example')
  await field.press('Enter')
  await expect(page.getByRole('heading', { name: 'HLS stream' })).toBeVisible()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.1)
  await button(page, 'Identify music').click()
  const panel = page.getByRole('group', { name: 'Identify music' })
  await expect(panel.getByLabel('Auto-identify songs')).toHaveCount(0)
  await panel.getByLabel('Recognition service').selectOption('google')
  await expect(panel).toContainText('Google Sound Search')
  await button(page, 'Listen').click()
  await expect(panel.getByText('Night #2')).toBeVisible({ timeout: 14_000 })
  expect((await magniCalls(page)).at(-1)).toMatchObject({ kind: 'identify', provider: 'google', sourceUrl: undefined })
  await expect(panel.getByRole('link', { name: 'Search FTube', exact: true })).toHaveAttribute('href',
    'https://ftube.fkn.app/results?search_query=R%26B+%2B+Co+Night+%232')
})

const startParty = async (page: Page) => {
  await page.route(/\/assets\/rooms-[\w-]{8}\.js$/, route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      const self = { id: 'host', maxMessageBytes: 4096, permissions: {} }
      export const create = async () => ({
        id: 'test', self, owner: 'host', invite: ${JSON.stringify(invite)}, members: async () => [self],
        on: async () => () => {}, send: async () => {}, leave: async () => {}, closed: new Promise(() => {}),
      })
    `,
  }))
  await button(page, 'Watch together').click()
  await button(page, 'Start a party').click()
  await expect(button(page, 'Leave party')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
}

test('a search during Watch Together sends no channel or party link to Magni', async ({ page }) => {
  await openChannel(page)
  await startParty(page)
  await button(page, 'Identify music').click()
  await button(page, 'Listen').click()
  await expect(page.getByText('Echoes', { exact: true })).toBeVisible({ timeout: 14_000 })
  expect((await magniCalls(page)).at(-1)).toMatchObject({ kind: 'identifyAll', sourceUrl: undefined })
})

test('phone viewers can see the disclosure and the automatic option, and press Listen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openChannel(page)
  await button(page, 'Identify music').click()
  const panel = page.getByRole('group', { name: 'Identify music' })
  for (const [width, height] of [[390, 844], [320, 568]] as const) {
    await page.setViewportSize({ width, height })
    await expect(panel.getByText(/Shazam \(fingerprint\)/)).toBeInViewport({ ratio: 1 })
    await expect(panel.getByRole('checkbox')).toBeInViewport({ ratio: 1 })
    // In view it was under the bar at the bottom too.
    await button(page, 'Listen').click({ trial: true })
  }
  // An iPhone held sideways, with Safari's own bars.
  await page.setViewportSize({ width: 750, height: 292 })
  await button(page, 'Listen').click({ trial: true })
  const [top, header] = await Promise.all([panel, page.locator('.topbar')].map(node => node.boundingBox()))
  expect(top!.y).toBeGreaterThan(header!.y + header!.height)
  expect(await page.evaluate(() => Reflect.get(window, 'magniCalls'))).toEqual([])
})

test('automatic music starts with an installed Magni and remembers an explicit off across reloads', async ({ page }) => {
  await openChannel(page, 'dist', true, true)
  await expect(page.locator('.now-playing')).toHaveText('Auto', { timeout: 1800 })
  await button(page, 'Identify music').click()
  const auto = page.getByLabel('Auto-identify songs')
  await expect(auto).toBeChecked()
  expect(await page.evaluate(() => Reflect.get(window, 'magniCalls'))).toEqual([])
  await auto.uncheck()
  await page.reload()
  await button(page, 'Identify music').click()
  await expect(auto).not.toBeChecked()
  await expect(page.locator('.now-playing')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'magniCalls'))).toEqual([])
})

test('a browser that could only silence the player never listens to it, not even with Magni installed', async ({ page }) => {
  const silenced = await olderFirefox(page)
  const video = await openChannel(page, 'dist', false, true)
  // The automatic search starts by itself, as soon as something plays with sound.
  await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(3)
  expect(silenced).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'magniCalls'))).toEqual([])
  expect(await video.evaluate(el => [(el as HTMLVideoElement).muted, (el as HTMLVideoElement).paused])).toEqual([false, false])
  await expect(button(page, 'Identify music')).toHaveCount(0)
  await button(page, 'Player settings').click()
  await expect(page.locator('.player-settings')).toBeVisible()
  await expect(page.locator('.player-settings').getByText('Identify music')).toHaveCount(0)
})

const feedMusic = async (page: Page, toneFirst = false) => {
  const video = page.locator('video.main-video')
  await video.evaluate(async (node, toneFirst) => {
    const player = node as HTMLVideoElement & { captureStream: () => MediaStream }
    const capture = player.captureStream.bind(player)
    const context = new AudioContext()
    const sink = context.createMediaStreamDestination()
    const gain = context.createGain()
    gain.gain.value = 0.12
    gain.connect(sink)
    for (const frequency of [220, 329.63, 440, 554.37, 659.25]) {
      const source = context.createOscillator()
      source.frequency.value = frequency
      source.connect(gain)
      source.start()
    }
    await context.resume()
    const windows: MediaStreamTrack[][] = []
    Reflect.set(window, 'musicWindows', windows)
    Reflect.set(window, 'closeMusic', () => context.close())
    player.captureStream = () => {
      const stream = toneFirst && !windows.length ? capture() : sink.stream.clone()
      windows.push(stream.getTracks())
      return stream
    }
  }, toneFirst)
}

test('starting a party during automatic capture keeps the solo channel out of Magni', async ({ page }) => {
  await openChannel(page)
  await button(page, 'Identify music').click()
  await feedMusic(page)
  await page.getByLabel('Auto-identify songs').check()
  await button(page, 'Close identify music').click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'musicWindows').length)).toBe(1)
  await startParty(page)
  expect((await magniCalls(page)).some(call => call.kind === 'identifyAll')).toBe(false)
  await expect(page.locator('.now-playing')).toHaveText('Echoes · Dawn', { timeout: 13_000 })
  expect((await magniCalls(page)).at(-1)).toMatchObject({ kind: 'identifyAll', sourceUrl: undefined })
  await page.evaluate(() => Reflect.get(window, 'closeMusic')())
})

test('automatic identification waits for music, follows a reused player, and stops on request', async ({ page }) => {
  test.setTimeout(50_000)
  const video = await openChannel(page)
  const music = button(page, 'Identify music')
  await music.click()
  const panel = page.getByRole('group', { name: 'Identify music' })
  const auto = panel.getByRole('checkbox', { name: 'Auto-identify songs' })
  await expect(auto).not.toBeChecked()
  await expect(panel.getByLabel('Recognition service')).toHaveValue('all')
  // The fixture's single tone must be ignored before the first search.
  await feedMusic(page, true)
  const calls = () => magniCalls(page)
  const channels = async () => (await calls()).filter(call => call.kind === 'identifyAll').map(call => call.sourceUrl)
  expect(await calls()).toEqual([])
  await auto.check()
  await expect.poll(calls).toEqual([{ kind: 'install', uri: 'https:magni.fkn.app', noConfirm: true }])
  await expect(panel.getByLabel('Recognition service')).toBeDisabled()
  await button(page, 'Close identify music').click()
  await expect(page.locator('.now-playing')).toHaveText('Auto')
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'musicWindows').length), { timeout: 16_000 }).toBe(2)
  expect((await calls()).map(call => call.kind)).toEqual(['install'])
  await expect(page.locator('.now-playing')).toHaveText('Echoes · Dawn', { timeout: 13_000 })
  await expect(music).toHaveAttribute('title', 'Echoes · Dawn')
  expect((await calls()).map(call => call.kind)).toEqual(['install', 'connect', 'identifyAll'])
  expect(await channels()).toEqual(['https://tally.fkn.app/twitchdev'])
  const playing = await video.elementHandle()
  await page.evaluate(() => { location.hash = '#/live/studio' })
  await expect.poll(channels, { timeout: 15_000 }).toEqual(['https://tally.fkn.app/twitchdev', 'https://tally.fkn.app/studio'])
  expect(await playing!.evaluate(node => node.isConnected)).toBe(true)
  await page.locator('.player').hover()
  await music.click()
  await expect(auto).toBeChecked()
  await expect(panel.getByText('Echoes', { exact: true })).toBeVisible()
  await auto.uncheck()
  await expect(page.locator('.now-playing')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (Reflect.get(window, 'musicWindows') as MediaStreamTrack[][])
    .flat().every(track => track.readyState === 'ended'))).toBe(true)
  await page.evaluate(() => Reflect.get(window, 'closeMusic')())
})

test('automatic listening stops the old capture and restores the saved service after channel changes', async ({ page }) => {
  const video = await openChannel(page, 'dist', true)
  await video.evaluate(node => {
    const player = node as HTMLVideoElement & { captureStream: () => MediaStream }
    const capture = player.captureStream.bind(player)
    player.captureStream = () => {
      const stream = capture()
      if (!Reflect.has(window, 'autoTracks')) {
        const tracks = stream.getTracks()
        Reflect.set(window, 'autoTracks', tracks)
        stream.addEventListener('addtrack', ({ track }) => tracks.push(track))
        Reflect.set(window, 'autoStream', stream)
      }
      return stream
    }
  })
  await button(page, 'Identify music').click()
  await page.getByLabel('Auto-identify songs').check()
  await button(page, 'Close identify music').click()
  await expect(page.locator('.now-playing')).toHaveText('Auto')
  expect(await page.evaluate(() => Reflect.has(window, 'autoTracks'))).toBe(false)
  await button(page, 'Unmute').click()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'autoTracks'))).toBe(true)
  const tracks = () => page.evaluate(() => (Reflect.get(window, 'autoTracks') as MediaStreamTrack[]).map(track => track.readyState))
  const captured = (await tracks()).length
  await page.evaluate(() => { location.hash = '#/live/studio' })
  // The old capture gets new tracks from the next channel, which plays in the same video.
  await expect.poll(async () => (await tracks()).length).toBeGreaterThan(captured)
  expect(new Set(await tracks())).toEqual(new Set(['ended']))
  await expect(page.locator('.now-playing')).toHaveText('Auto')
  await button(page, 'Identify music').click()
  await expect(page.getByLabel('Auto-identify songs')).toBeChecked()
  await page.getByLabel('Auto-identify songs').uncheck()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tally.prefs')!).autoMusic)).toBe(false)
  expect(await page.evaluate(() => Reflect.get(window, 'magniCalls'))).toEqual([
    { kind: 'install', uri: 'https:magni.fkn.app', noConfirm: true },
  ])
})

test('only enabling automatic recognition installs Magni without a second confirmation, and a refusal stops it', async ({ page }) => {
  await openChannel(page, 'dist', true)
  await page.evaluate(() => Reflect.set(window, 'magniDeclineInstall', true))
  await button(page, 'Identify music').click()
  const calls = () => page.evaluate(() => Reflect.get(window, 'magniCalls'))
  expect(await calls()).toEqual([])
  const auto = page.getByLabel('Auto-identify songs')
  await auto.click()
  await expect.poll(calls).toEqual([{ kind: 'install', uri: 'https:magni.fkn.app', noConfirm: true }])
  await expect(auto).not.toBeChecked()
  await expect(page.getByText('Automatic recognition stopped.')).toBeVisible()
  await button(page, 'Close identify music').click()
  await button(page, 'Unmute').click()
  expect(await calls()).toHaveLength(1)
})

test('muted playback, cancellation and a declined install keep audio local and release capture tracks', async ({ page }) => {
  await openChannel(page, 'build', true)
  await button(page, 'Identify music').click()
  const panel = page.getByRole('group', { name: 'Identify music' })
  await panel.getByRole('button', { name: 'Listen', exact: true }).click()
  await expect(panel.getByText('Unmute playback to identify music.')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'magniCalls'))).toEqual([])

  await button(page, 'Unmute').click()
  await button(page, 'Identify music').click()
  await expect(panel).toBeVisible()
  await page.evaluate(() => {
    Reflect.set(window, 'magniDeclineInstall', true)
    Reflect.set(window, 'holdManualInstall', true)
    const video = document.querySelector<HTMLVideoElement & { captureStream?: () => MediaStream }>('video.main-video')!
    const orig = video.captureStream!.bind(video)
    video.captureStream = () => {
      const stream = orig()
      Reflect.set(window, 'capturedMusicTracks', stream.getTracks())
      return stream
    }
  })
  await panel.getByRole('button', { name: 'Listen', exact: true }).click()
  await expect(panel.getByText('Listening…')).toBeVisible()
  await expect.poll(async () => (await magniCalls(page)).map(call => call.kind)).toEqual(['connect', 'install'])
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'installAborted'))).toBe(true)
  await page.evaluate(() => Reflect.deleteProperty(window, 'holdManualInstall'))
  await expect(panel.getByRole('button', { name: 'Listen', exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() =>
    (Reflect.get(window, 'capturedMusicTracks') as MediaStreamTrack[]).every(t => t.readyState === 'ended'))).toBe(true)

  await panel.getByRole('button', { name: 'Listen', exact: true }).click()
  await expect.poll(async () => (await magniCalls(page)).length).toBe(4)
  await expect(panel.getByRole('button', { name: 'Listen', exact: true })).toBeVisible({ timeout: 14_000 })
  await expect(panel.locator('.music-match')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'magniCalls').map((call: { kind: string }) => call.kind)))
    .toEqual(['connect', 'install', 'connect', 'install'])
  expect(await page.evaluate(() => (Reflect.get(window, 'capturedMusicTracks') as MediaStreamTrack[])
    .every(track => track.readyState === 'ended'))).toBe(true)
})

test('a late recognition result cannot reach a different channel', async ({ page }) => {
  // Start with the full audio fixture. A previous eight-second recording and
  // install flow should not consume the sample needed for this request.
  const video = await openChannel(page)
  await page.evaluate(() => Reflect.set(window, 'magniHold', true))
  await button(page, 'Identify music').click()
  const panel = page.getByRole('group', { name: 'Identify music' })
  await panel.getByLabel('Recognition service').selectOption('shazam')
  await panel.getByRole('button', { name: 'Listen', exact: true }).click()
  await expect(panel.getByText('Listening…')).toBeVisible()
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'magniRelease')), { timeout: 14_000 }).toBe(true)
  await page.evaluate(() => { location.hash = '#/live/lake' })
  await expect(panel).toHaveCount(0)
  await expect(video).toHaveJSProperty('paused', false)
  await page.evaluate(() => Reflect.get(window, 'magniRelease')())
  await button(page, 'Identify music').click()
  // The first manual request installed Magni, so the next channel starts in automatic mode.
  const automatic = panel.getByLabel('Auto-identify songs')
  await expect(automatic).toBeChecked()
  await expect(panel.getByText('Waiting for music…')).toBeVisible()
  await expect(page.getByText('Night Drive')).toHaveCount(0)
  await automatic.uncheck()
  await expect(panel.getByRole('button', { name: 'Listen', exact: true })).toBeVisible()
  await expect(page.getByText('Night Drive')).toHaveCount(0)
})
