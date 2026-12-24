import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { choose, serve } from './fixture'

const media = 'tests/fixtures/media/continuity/'
const picture = (page: Page) => page.locator('video.break-preview[data-size="large"]')
const main = (page: Page) => page.locator('video.main-video')
const position = (page: Page) => main(page).evaluate(v => (v as HTMLVideoElement).currentTime)
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const reads = (page: Page) => page.evaluate(() => Reflect.get(window, 'previewLookups') ?? [])
const status = (page: Page) => page.locator('[data-break-state]').first()
const advanced = async (page: Page) => {
  await page.locator('.player').hover({ position: { x: 12, y: 72 } })
  await button(page, 'Player settings').click()
  await button(page, 'Advanced').click()
  return page.getByLabel('Live during breaks', { exact: true })
}

type Scenario = {
  start?: number, end?: number, again?: [number, number], breakTail?: 'queued' | 'later', skew?: number, failure?: number, missingClock?: boolean, anotherBreak?: boolean,
  rejectFirst?: boolean, pending?: boolean, windowSegments?: 13 | 15, lateClock?: boolean, refresh?: 'normal' | 'late',
  omitMarker?: number[], firstEnd?: number, liveParts?: number[], resumePrimary?: Promise<void>, nextLive?: Promise<void>, shiftLiveTarget?: boolean,
  recording?: 'public' | 'refused' | 'limited' | 'finished' | 'interrupted' | 'silent',
}

const play = async (page: Page, {
  start = 0, end = 26, again, skew = 0, failure, missingClock, anotherBreak, rejectFirst, pending, windowSegments, lateClock,
  omitMarker, firstEnd, liveParts, resumePrimary, nextLive, shiftLiveTarget, breakTail, refresh, recording,
}: Scenario = {}) => {
  await serve(page)
  await page.route(/\/assets\/platform-[\w-]+\.js$/, r => r.fulfill({
    path: 'tests/browser/continuity-media.mjs', contentType: 'text/javascript',
  }))
  await page.route('https://tally.test/assets/twitch-frames.mjs', r => r.fulfill({
    path: 'tests/browser/twitch-frames.mjs', contentType: 'text/javascript',
  }))
  await page.addInitScript(({ failure, pending }) => {
    Object.assign(window, { mediaPage: true, liveQualities: true, clockFailure: failure, previewCase: pending ? 'pending' : 'ok' })
    const stats = { first: 0, stalls: 0, wait: 0, presented: 0, longestGap: 0 }
    const tracked = new WeakSet<HTMLVideoElement>()
    let lastFrame = 0
    const countFrames = (video: HTMLVideoElement) => {
      if (tracked.has(video)) return
      tracked.add(video)
      const record = (time: number) => {
        if (!video.isConnected) return
        const surface = video.parentElement
        const displayed = surface?.querySelector('.break-preview[data-size="large"]') ?? surface?.querySelector('.main-video')
        if (video === displayed && time > lastFrame) {
          if (lastFrame) stats.longestGap = Math.max(stats.longestGap, Math.round(time - lastFrame))
          lastFrame = time
          stats.presented++
        }
        video.requestVideoFrameCallback(record)
      }
      video.requestVideoFrameCallback(record)
    }
    let buffer = 0
    Reflect.set(window, 'clockStats', stats)
    for (const type of ['playing', 'waiting']) document.addEventListener(type, event => {
      if (!(event.target instanceof HTMLVideoElement)) return
      if (event.type === 'playing') countFrames(event.target)
      if (!event.target.classList.contains('main-video')) return
      if (event.type === 'playing') {
        stats.first ||= Math.round(performance.now())
        if (buffer) stats.wait += Math.round(performance.now() - buffer)
        buffer = 0
      } else if (!buffer && stats.first) {
        stats.stalls++
        buffer = performance.now()
      }
    }, true)
  }, { failure, pending })
  let origin = 0
  let primaryUpdates = 0
  const size = windowSegments ?? 8
  const breaks = again ? [[start, end], again] : [[start, end]]
  if (recording) {
    let interrupted = false
    await page.addInitScript(status => Reflect.set(window, 'recordingStatus', status),
      recording === 'refused' ? 403 : recording === 'limited' ? 429 : 0)
    await page.route('https://gql.twitch.tv/gql', route => {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID, Content-Type' }
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      const { query } = route.request().postDataJSON()
      if (!query.includes('archiveVideo')) return route.fallback()
      if (query.includes('TallyRunningRecording')) {
        if (recording === 'silent') return
        if (recording === 'interrupted' && !interrupted) {
          interrupted = true
          return route.abort()
        }
      }
      const createdAt = '2026-01-01T12:00:00Z'
      return route.fulfill({ headers, json: { data: { user: { login: 'twitchdev', stream: { createdAt, type: 'live', archiveVideo: {
        id: '42', createdAt, status: 'RECORDING', broadcastType: 'ARCHIVE', lengthSeconds: 10, restriction: null, owner: { login: 'twitchdev' },
      } } } } } })
    })
    // Ten seconds at a time, as Twitch does it, five of the two-second fragments in each segment.
    const [header, ...parts] = readFileSync(media + 'live.m3u8', 'utf8').replace('#EXT-X-ENDLIST', '').split(/(?=#EXTINF:)/)
    const ranges = parts.map(part => /BYTERANGE:(\d+)@(\d+)/.exec(part)!.slice(1).map(Number))
    await page.route('**/fixture/clock/recording.m3u8*', route => {
      const elapsed = Math.min(32, 2 * size + 2 * Math.floor((Date.now() - origin) / 2000))
      const segments = Array.from({ length: Math.floor(elapsed / 10) }, (_, i) => {
        const group = ranges.slice(i * 5, i * 5 + 5)
        return '#EXTINF:10.000,\n#EXT-X-BYTERANGE:' + group.reduce((sum, [length]) => sum + length!, 0) + '@' + group[0]![1] + '\nlive.mp4\n'
      })
      return route.fulfill({ body: header!.replace('TARGETDURATION:2', 'TARGETDURATION:12\n#EXT-X-PLAYLIST-TYPE:EVENT') +
        segments.join('') + (recording === 'finished' ? '#EXT-X-ENDLIST\n' : '') })
    })
  }
  for (const which of ['primary', 'live']) {
    const other = which === 'live'
    const [header, ...parts] = readFileSync(media + which + '.m3u8', 'utf8').replace('#EXT-X-ENDLIST', '').split(/(?=#EXTINF:)/)
    const bytes = readFileSync(media + which + '.mp4')
    const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 12) + s * 1000).toISOString()
    await page.route('**/fixture/clock/' + which + '.m3u8*', async route => {
      const primaryRefresh = !other && origin !== 0
      if (primaryRefresh && resumePrimary) {
        if (++primaryUpdates === 1) await resumePrimary
        else if (nextLive) await nextLive
      }
      origin ||= Date.now()
      // Allow a small margin for timer rounding near 2s/6s reload boundaries.
      let first = Math.min(16 - size, Math.floor((Date.now() - origin + 50) / 2000))
      // Publish just the first returning fragment, then let the test release its successor.
      if (!other && nextLive && primaryUpdates === 1) first = 1
      // A six-second reload can arrive at 5999 ms. Shift the target with all
      // three new segments, or the jump never crosses the six-second boundary.
      if (primaryRefresh && shiftLiveTarget) first = 16 - size
      const sequence = first + (other ? 700 : 100)
      const commercial = !other || anotherBreak || (rejectFirst && route.request().url().endsWith('?medium'))
      const marker = commercial && !omitMarker?.includes(first) ? breaks.map(([start, end]) =>
        '#EXT-X-DATERANGE:ID="message-' + start + '",CLASS="twitch-stitched-ad",START-DATE="' + at(start!) + '",DURATION=' + ((first ? end! : firstEnd ?? end!) - start!) + '\n').join('') : ''
      const clock = other && missingClock ? '' : '#EXT-X-TWITCH-ELAPSED-SECS:' + first * 2 + '.000\n#EXT-X-PROGRAM-DATE-TIME:' +
        at(first * 2 + (other ? skew : 0)) + '\n'
      let top = windowSegments ? header!.replace('TARGETDURATION:2', 'TARGETDURATION:6') : header!
      // With the normal six-second lead, the fragment at 18s is published just as playback reaches 14s.
      if (breakTail === 'queued') top += '#EXT-X-SERVER-CONTROL:HOLD-BACK=8\n'
      if (breakTail === 'later' && !other && first === 2) {
        await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.main-video')?.currentTime ?? 0) > 14.4,
          undefined, { timeout: 3500 })
      }
      if (refresh === 'late' && other && first === 2) {
        // At 24.8s the corresponding preview timestamp is 28s, the end of
        // its first update. Time this response from observed playback.
        await page.waitForFunction(() => {
          if ((document.querySelector<HTMLVideoElement>('.main-video')?.currentTime ?? 0) <= 24.8) return false
          const stats = Reflect.get(window, 'previewStats') as { rateAtLateRefresh?: number } | undefined
          if (stats) stats.rateAtLateRefresh = document.querySelector<HTMLVideoElement>('video.break-preview')?.playbackRate
          return true
        }, undefined, { timeout: 3200 })
      }
      if (shiftLiveTarget) {
        const holdBack = !other && first > 0 ? 6 : 13
        top += '#EXT-X-SERVER-CONTROL:HOLD-BACK=' + holdBack + '\n'
      }
      const body = top.replace('SEQUENCE:0', 'SEQUENCE:' + sequence) + (lateClock && !first ? '' : marker + clock) +
        parts.slice(first, first + size).map((segment, i) => {
          const time = (i + first) * 2
          const title = commercial && breaks.some(([start, end]) => time >= start! && time < end!) && !liveParts?.includes(time) ? '' : 'live'
          return segment.replace('2.000000,', '2.000000,' + title)
        }).join('')
      return route.fulfill({ body: other ? body.replaceAll('live.mp4', 'live.mp4?fixture=1') : body })
    })
    let primed = false
    await page.route('**/fixture/clock/' + which + '.mp4', async route => {
      // The refresh cases start with 2.8s of preview media after alignment. If the
      // final two seconds are still loading, catch-up is correctly held from the outset.
      if (refresh && !other && !primed) {
        await page.waitForFunction(end => {
          const buffered = document.querySelector<HTMLVideoElement>('video.break-preview')?.buffered
          return buffered?.length && buffered.end(buffered.length - 1) >= end - 0.1
        }, size * 2, { timeout: 3200 })
        primed = true
      }
      const match = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? '')
      if (!match) return route.abort()
      const from = Number(match[1])
      const to = Number(match[2])
      return route.fulfill({ body: bytes.subarray(from, to + 1), status: 206, headers: {
        'content-range': 'bytes ' + from + '-' + to + '/' + bytes.byteLength,
      } })
    })
  }
  await page.goto('/#/live/twitchdev')
  await expect(main(page)).toHaveJSProperty('paused', false)
  await expect.poll(() => position(page), { timeout: 8000 }).toBeGreaterThan(8)
}

const sample = (page: Page) => page.locator('.player').evaluate(root =>
  Array.from(root.querySelectorAll('video'), video => ({
    time: video.currentTime, frames: video.getVideoPlaybackQuality().totalVideoFrames, volume: video.volume,
    muted: video.muted, paused: video.paused, ready: video.readyState, width: video.videoWidth,
  })))

// A decoder started mid-roll numbers its first segment from zero. Read the visible clocks
// instead of comparing two HTMLMediaElement.currentTime values with different origins.
const clocks = (page: Page) => page.locator('.player').evaluate(root =>
  Array.from(root.querySelectorAll('video'), video => {
    const canvas = document.createElement('canvas')
    const paint = canvas.getContext('2d')!
    paint.drawImage(video, 0, 0)
    const pixels = paint.getImageData(0, 0, 192, 108).data
    const lit = (x: number, y: number) => pixels[4 * (y * 192 + x) + 1]! > 180
    const digit = (x: number) => {
      const points = [[13, 3], [23, 12], [23, 35], [13, 45], [3, 35], [3, 12], [13, 23]] as const
      const mask = points.reduce((value, [dx, dy], i) => value + (lit(x + dx, 26 + dy) ? 1 << i : 0), 0)
      const number = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f].indexOf(mask)
      if (number < 0) throw Error('Missing clock digit')
      return number
    }
    let tick = 0
    while (tick < 11 && lit(41 + tick * 12, 88)) tick++
    return digit(108) * 10 + digit(142) + tick / 12
  }))

// Sample the generated corner and strongest tone. Prefer a passive capture. A routed element
// stays connected at unity gain to the muted test device for the rest of its lifetime.
const tone = (locator: ReturnType<typeof main>) => locator.evaluate(async (video: HTMLVideoElement) => {
  const context = Reflect.get(window, 'testMeter') as AudioContext
  const meter = context.createAnalyser()
  const capture = (video as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream?.()
  const source = capture ? context.createMediaStreamSource(capture) : context.createMediaElementSource(video)
  source.connect(meter)
  if (!capture) meter.connect(context.destination)
  try {
    meter.fftSize = 4096
    const bins = new Float32Array(meter.frequencyBinCount)
    let hz = 0
    for (let step = 0; step < 16; step++) {
      await new Promise(resolve => setTimeout(resolve, 50))
      meter.getFloatFrequencyData(bins)
      const peak = Math.max(...bins)
      if (peak > -78) {
        hz = bins.indexOf(peak) * context.sampleRate / meter.fftSize
        break
      }
    }
    const canvas = document.createElement('canvas')
    const paint = canvas.getContext('2d')!
    paint.drawImage(video, 0, 0)
    const pixel = paint.getImageData(4, 4, 1, 1).data
    return { color: pixel[0]! > pixel[2]! ? 'red' : 'blue', hz: Math.round(hz), muted: video.muted,
      context: context.state, clock: context.currentTime, volume: video.volume }
  } finally {
    if (capture) {
      source.disconnect()
      capture.getTracks().forEach(track => track.stop())
    }
  }
}, undefined, { timeout: 2800 })

const background = (page: Page, hidden: boolean) => page.evaluate(hidden => {
  // Playwright forces its Firefox documents active even when a second tab is in front.
  if (hidden) Object.defineProperty(document, 'hidden', { value: true, configurable: true })
  else Reflect.deleteProperty(document, 'hidden')
  document.dispatchEvent(new Event('visibilitychange'))
}, hidden)

test('an audible break starting in the background hands sound to live and restores the primary while hidden', async ({ page }) => {
  await play(page, { start: 16, end: 20 })
  const original = await main(page).elementHandle()
  await page.getByLabel('Volume', { exact: true }).fill('0.55')
  await background(page, true)
  expect(await reads(page)).toEqual([])
  await expect.poll(() => position(page), { timeout: 12_000, intervals: [200] }).toBeGreaterThan(16.5)
  await expect(picture(page)).toHaveJSProperty('muted', false, { timeout: 1800 })
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect((await sample(page))[1]!.volume).toBeCloseTo(0.55, 3)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 8500 })
  await expect(main(page)).toHaveJSProperty('muted', false)
  await expect(page.locator('.break-preview')).toHaveCount(0)
  expect(await original!.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
  await background(page, false)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('changing visibility keeps the same audible preview and one request until pause', async ({ page }) => {
  await play(page)
  await page.getByLabel('Volume', { exact: true }).fill('0.45')
  await expect(picture(page)).toHaveJSProperty('muted', false)
  const first = await picture(page).elementHandle()
  for (const hidden of [true, false, true]) {
    const at = await position(page)
    await background(page, hidden)
    await expect.poll(() => position(page)).toBeGreaterThan(at + 0.35)
    expect(await first!.evaluate((v: HTMLVideoElement) => v.isConnected && !v.muted && !v.paused)).toBe(true)
    await expect(main(page)).toHaveJSProperty('muted', true)
  }
  expect(await reads(page)).toEqual(['twitchdev'])
  await main(page).evaluate((v: HTMLVideoElement) => v.pause())
  await expect(page.locator('.break-preview')).toHaveCount(0)
  expect(await first!.evaluate((v: HTMLVideoElement) => v.paused && !v.getAttribute('src'))).toBe(true)
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect((await sample(page))[0]!.volume).toBeCloseTo(0.45, 3)
})

for (const when of ['on handoff', 'after unmuting']) {
  test('a background preview keeps playing with sound ' + when, async ({ page }) => {
    const muted = when === 'after unmuting'
    if (muted) await choose(page, { muted: true })
    await play(page, { end: 30 })
    if (muted) {
      await expect(picture(page)).toHaveJSProperty('muted', true)
      // A slow decoder can take over six seconds to play the muted interval.
      // Require both clocks and the visible picture to advance before enabling sound.
      const [start, silent] = await sample(page)
      await expect.poll(async () => {
        const [primary, preview] = await sample(page)
        if (!preview?.muted || preview.paused || preview.frames <= silent!.frames) return 0
        return Math.min(primary!.time - start!.time, preview.time - silent!.time)
      }, { timeout: 10_000, intervals: [150] }).toBeGreaterThan(3.25)
    }
    await page.getByLabel('Volume', { exact: true }).fill('0.6')
    await expect(picture(page)).toHaveJSProperty('muted', false)
    const preview = await picture(page).elementHandle()
    const [initial, live] = await sample(page)
    await background(page, true)
    await expect.poll(() => position(page), { timeout: 8000, intervals: [150] }).toBeGreaterThan(initial!.time + 3.5)
    expect(await preview!.evaluate((v: HTMLVideoElement) => v.isConnected && !v.muted && !v.paused)).toBe(true)
    const [primary, current] = await sample(page)
    expect(primary!.muted).toBe(true)
    expect(current!.volume).toBeCloseTo(0.6, 3)
    expect(current!.time).toBeGreaterThan(live!.time + 0.3)
    expect(current!.frames).toBeGreaterThan(live!.frames)
    const [red, blue] = await clocks(page)
    expect(Math.abs(red! - blue!)).toBeLessThan(2.5)
    await background(page, false)
    expect(await preview!.evaluate(node => node.isConnected)).toBe(true)
    expect(await reads(page)).toEqual(['twitchdev'])
  })
}

test('a hidden muted tab waits for audible playback before requesting the live feed', async ({ page }) => {
  await play(page, { start: 14 })
  await page.getByLabel('Volume', { exact: true }).fill('0')
  await background(page, true)
  // Default polling eventually skips a full second, including the last
  // fraction of the muted interval when playback starts just past 8s.
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.main-video')?.currentTime ?? 0) > 14.3,
    undefined, { polling: 40, timeout: 12_000 })
  expect(await reads(page)).toEqual([])
  await page.getByLabel('Volume', { exact: true }).fill('0.65')
  await expect(picture(page)).toHaveJSProperty('muted', false, { timeout: 3500 })
  await expect(main(page)).toHaveJSProperty('muted', true)
  await page.getByLabel('Volume', { exact: true }).fill('0')
  await expect(page.locator('.break-preview')).toHaveCount(0)
  await expect(main(page)).toHaveJSProperty('muted', true)
  await expect(main(page)).toHaveJSProperty('volume', 0)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a delayed preview is ready before the break but swaps picture and audio only at its boundary', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.set(window, 'previewDelay', 900)
    const marks = { warm: 0, picture: 0, audio: 0, earlyMute: false, reused: false }
    Reflect.set(window, 'handoff', marks)
    let warmed: HTMLVideoElement | undefined
    document.addEventListener('playing', event => {
      const el = event.target
      if (!(el instanceof HTMLVideoElement) || !el.matches('.break-preview')) return
      const main = document.querySelector<HTMLVideoElement>('.main-video')!
      if (el.muted && !el.dataset.size && !main.muted) {
        marks.warm ||= main.currentTime
        warmed = el
      }
    }, true)
    document.addEventListener('volumechange', () => {
      const main = document.querySelector<HTMLVideoElement>('.main-video')
      const preview = document.querySelector<HTMLVideoElement>('.break-preview')
      if (!main || !preview) return
      if (main.currentTime < 13.98 && main.muted) marks.earlyMute = true
      if (main.muted && !preview.muted) marks.audio ||= main.currentTime
    }, true)
    new MutationObserver(() => {
      const preview = document.querySelector<HTMLVideoElement>('.break-preview[data-size="large"]')
      if (!preview || marks.picture) return
      marks.picture = document.querySelector<HTMLVideoElement>('.main-video')!.currentTime
      marks.reused = preview === warmed
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-size'] })
  })
  await play(page, { start: 14, end: 22 })
  await page.getByLabel('Volume', { exact: true }).fill('0.6')
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'handoff').audio)).toBeGreaterThan(0)
  const marks = await page.evaluate(() => ({ ...Reflect.get(window, 'handoff'), request: Reflect.get(window, 'previewRequestTime') }))
  console.log('Break starts at 14s', marks)
  expect(marks.request).toBeGreaterThanOrEqual(11.49)
  expect(marks.request).toBeLessThan(13)
  expect(marks.warm).toBeGreaterThan(marks.request)
  expect(marks.warm).toBeLessThan(14)
  expect(marks.earlyMute).toBe(false)
  expect(marks.reused).toBe(true)
  for (const at of [marks.picture, marks.audio]) {
    expect(at).toBeGreaterThanOrEqual(13.98)
    expect(at).toBeLessThan(14.4)
  }
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('pausing before an announced break cancels its pending preview without touching audio', async ({ page }) => {
  await play(page, { start: 14, pending: true })
  await expect.poll(() => reads(page), { intervals: [100] }).toHaveLength(1)
  expect(await position(page)).toBeLessThan(14)
  const before = (await sample(page))[0]!.muted
  await main(page).evaluate(v => (v as HTMLVideoElement).pause())
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'previewCancelled'))).toBe(true)
  await expect(page.locator('.break-preview')).toHaveCount(0)
  await expect(main(page)).toHaveJSProperty('muted', before)
  await expect(status(page)).toHaveCount(0)
})

test('a refused early lookup stays refused as the break starts', async ({ page }) => {
  await play(page, { start: 14, failure: 403 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  expect(await position(page)).toBeLessThan(14)
  await expect.poll(() => position(page), { timeout: 7500 }).toBeGreaterThan(16)
  await expect(page.locator('.break-preview')).toHaveCount(0)
  expect(await reads(page)).toEqual(['twitchdev'])
  await expect(main(page)).toHaveJSProperty('paused', false)
})

test('a cold break holds sound only while loading and hands the chosen volume to the live picture', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'previewDelay', 800))
  await play(page)
  await expect(status(page)).toHaveAttribute('data-break-state', 'ad_detected')
  await page.getByLabel('Volume', { exact: true }).fill('0.53')
  await expect(main(page)).toHaveJSProperty('muted', true, { timeout: 300 })
  await expect(button(page, 'Mute')).toBeVisible()
  await expect(picture(page)).toBeVisible()
  const [primary, preview] = await sample(page)
  expect(primary!.muted).toBe(true)
  expect(preview!.muted).toBe(false)
  expect(preview!.volume).toBeCloseTo(0.53, 4)
})

test('leaving during a break stops the commercial before its sound could return', async ({ page }) => {
  await page.addInitScript(() => {
    const muted = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted')!
    Object.defineProperty(HTMLMediaElement.prototype, 'muted', { ...muted, set(this: HTMLMediaElement, value: boolean) {
      if (!value && this.muted && !this.paused && this.matches('.main-video')) Reflect.set(window, 'commercialHeard', true)
      muted.set!.call(this, value)
    } })
  })
  await play(page)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(main(page)).toHaveJSProperty('muted', true)
  await expect(main(page)).toHaveJSProperty('paused', false)
  await page.evaluate(() => Reflect.deleteProperty(window, 'commercialHeard'))
  await page.getByRole('link', { name: 'Tally home' }).click()
  await expect(main(page)).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'commercialHeard'))).toBeUndefined()
})

test('a slow first preview keeps its single lookup and hands over both picture and audio when ready', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'previewDelay', 2200))
  await play(page)
  const original = await main(page).elementHandle()
  await page.getByLabel('Volume', { exact: true }).fill('0.53')
  await expect(main(page)).toHaveJSProperty('muted', true, { timeout: 350 })
  await expect(picture(page)).toBeVisible({ timeout: 4800 })
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(picture(page)).toHaveJSProperty('volume', 0.53)
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect(await reads(page)).toEqual(['twitchdev'])
  expect(await original!.evaluate((v: HTMLVideoElement) => v.isConnected && !v.paused)).toBe(true)
  const [red, blue] = await clocks(page)
  expect(Math.abs(red! - blue!)).toBeLessThan(0.8)
})

test('a transient preview playlist failure preserves the same large picture and audio', async ({ page }) => {
  await play(page)
  await page.getByLabel('Volume', { exact: true }).fill('0.42')
  await expect(picture(page)).toHaveJSProperty('muted', false)
  const visible = await picture(page).elementHandle()
  await page.evaluate(() => Reflect.set(window, 'failOnePreviewRead', true))
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'failOnePreviewRead'))).toBe(false)
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'recoveredPreviewRead'))).toBe(true)
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  expect(await visible!.evaluate((v: HTMLVideoElement) => v.isConnected && !v.paused && !v.muted && v.volume === 0.42)).toBe(true)
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a timed-out cold preview restores sound without saving an automatic mute', async ({ page }) => {
  await play(page, { pending: true })
  await page.getByLabel('Volume', { exact: true }).fill('0.62')
  await expect(main(page)).toHaveJSProperty('muted', true, { timeout: 350 })
  await expect(main(page)).toHaveJSProperty('muted', false, { timeout: 2600 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback', { timeout: 4500 })
  expect((await sample(page))[0]!.volume).toBeCloseTo(0.62, 4)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tally.prefs') || '{}').muted)).not.toBe(true)
})

test('a moving mid-roll plays the blue 880 Hz programme and returns to the red 440 Hz source', async ({ page }) => {
  await play(page, { start: 14, end: 20 })
  const original = await main(page).elementHandle()
  // Firefox and WebKit require a trusted gesture to start an audio context.
  await page.evaluate(() => document.addEventListener('click', () => {
    const context = new AudioContext()
    Reflect.set(window, 'testMeter', context)
    void context.resume()
  }, { once: true }))
  await page.getByLabel('Volume', { exact: true }).click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'testMeter')?.state)).toBe('running')
  await page.getByLabel('Volume', { exact: true }).fill('0.65')
  expect(await reads(page)).toEqual([])
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  // Sample alignment before routing an element through Web Audio, which has its own output clock.
  const [red, blue] = await clocks(page)
  expect(Math.abs(blue! - red!)).toBeLessThan(0.6)
  const live = await tone(picture(page))
  expect(live).toMatchObject({ color: 'blue', muted: false })
  expect(Math.abs(live.hz - 880)).toBeLessThan(24)
  await advanced(page)
  await page.getByRole('checkbox', { name: 'Video Stats' }).click()
  const stats = page.getByRole('region', { name: 'Video Stats' })
  await expect(stats).toContainText('Live video and audio')
  await expect(stats).toContainText('Switch time')
  await expect(stats).toContainText('Clock difference')
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 10_000 })
  await expect(page.locator('.break-preview')).toHaveCount(0)
  const back = await tone(main(page))
  expect(back).toMatchObject({ color: 'red', muted: false })
  expect(Math.abs(back.hz - 440)).toBeLessThan(24)
  expect(back.volume).toBeCloseTo(0.65, 3)
  expect(await original!.evaluate(node => node.isConnected && (node as HTMLVideoElement).currentTime >= 20)).toBe(true)
  expect(await reads(page)).toEqual(['twitchdev'])
  const metrics = await page.evaluate(() => Reflect.get(window, 'clockStats'))
  console.log('Synthetic handoff', { live, back, red, blue, metrics })
  expect(metrics.wait).toBe(0)
  expect(metrics.presented).toBeGreaterThan(30)
  expect(metrics.longestGap).toBeLessThan(1000)
  await page.evaluate(() => Reflect.get(window, 'testMeter').close())
})

for (const start of [0, 14]) {
  test('a break ' + (start ? 'in the middle' : 'before the first frame') + ' goes on from the recording, which gets no break', async ({ page }) => {
    const asked: number[] = []
    page.on('request', request => { if (request.url().includes('/clock/recording.m3u8')) asked.push(Date.now()) })
    await play(page, { start, end: 24, recording: 'public', anotherBreak: true })
    await page.getByLabel('Volume', { exact: true }).fill('0.6')
    await expect(picture(page)).toBeVisible({ timeout: 7500 })
    await expect(picture(page)).toHaveJSProperty('muted', false)
    await expect(main(page)).toHaveJSProperty('muted', true)
    const [red, blue] = await clocks(page)
    expect(red! - blue!).toBeGreaterThan(8)
    expect(red! - blue!).toBeLessThan(15)
    await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 19_000 })
    await expect(main(page)).toHaveJSProperty('muted', false)
    expect(await page.evaluate(() => Reflect.get(window, 'clockStats').longestGap)).toBeLessThan(1500)
    // The playlist grows by ten seconds and names twelve as its target duration. Waiting that long would miss its next step.
    expect(asked.length).toBeGreaterThan(2)
    expect(Math.max(...asked.slice(1).map((at, i) => at - asked[i]!))).toBeLessThan(6000)
    expect(await reads(page)).toEqual([])
  })
}

test('the recording goes back as far as the viewer, past the reach of a simultaneous stream', async ({ page }) => {
  await play(page, { windowSegments: 15, start: 4, recording: 'public', anotherBreak: true })
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  // Six seconds from the live edge for the viewer, eighteen for the recording.
  const [red, blue] = await clocks(page)
  expect(red! - blue!).toBeGreaterThan(11)
  expect(red! - blue!).toBeLessThan(13)
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime -= 8 })
  await expect.poll(async () => {
    const [back, live] = await clocks(page).catch(() => [])
    return red! - back! > 4 && Math.abs(back! - live! - (red! - blue!)) < 1
  }).toBe(true)
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  expect(await reads(page)).toEqual([])
})

test('a viewer who already watches further back gets the recording at their own moment', async ({ page }) => {
  await play(page, { windowSegments: 15, start: 8, end: 16, recording: 'public', anotherBreak: true })
  await expect.poll(() => position(page)).toBeGreaterThan(22)
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 5 })
  await expect(picture(page)).toBeVisible({ timeout: 9000 })
  const [red, blue] = await clocks(page)
  expect(Math.abs(red! - blue!)).toBeLessThan(1.5)
})

test('a viewer behind the listed segments gets the main video back right after the break', async ({ page }) => {
  // The second list already begins at 16 seconds.
  await play(page, { end: 12, shiftLiveTarget: true, recording: 'public', anotherBreak: true })
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  await main(page).evaluate((v: HTMLVideoElement) => {
    // More updates than a browser sends, so that one always lands between two segments.
    setInterval(() => v.dispatchEvent(new Event('timeupdate')), 10)
    new MutationObserver(() => { if (v.dataset.breakState === 'original_restored') Reflect.set(window, 'restoredAt', v.currentTime) })
      .observe(v, { attributeFilter: ['data-break-state'] })
  })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'restoredAt')), { timeout: 12_000 }).toBeGreaterThan(13.9)
  expect(await page.evaluate(() => Reflect.get(window, 'restoredAt'))).toBeLessThan(14.5)
})

test('the next break asks for the recording again', async ({ page }) => {
  await play(page, { start: 12, end: 16, again: [24, 32], recording: 'refused' })
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 9000 })
  await page.evaluate(() => Reflect.set(window, 'recordingStatus', 0))
  await expect(picture(page)).toBeVisible({ timeout: 9000 })
  const [red, blue] = await clocks(page)
  expect(red! - blue!).toBeGreaterThan(8)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('the recording stays as small as the quality the viewer chose', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'recordingLevels', [160, 360, 480, 720, 1080]))
  await choose(page, { quality: 160 })
  await play(page, { start: 14, recording: 'public', anotherBreak: true })
  await expect(picture(page)).toBeVisible({ timeout: 9000 })
  expect(await page.evaluate(() => [...new Set((Reflect.get(window, 'recordingReads') as string[]).map(path => path.split('/')[2]))])).toEqual(['160'])
})

test('a server that asks for a pause gets one, for both pictures', async ({ page }) => {
  await play(page, { recording: 'limited' })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  expect(await reads(page)).toEqual([])
})

test('one interrupted request does not cost the recording', async ({ page }) => {
  await play(page, { start: 14, recording: 'interrupted', anotherBreak: true })
  await expect(picture(page)).toBeVisible({ timeout: 9000 })
  expect(await reads(page)).toEqual([])
})

test('the recording goes on while the main video waits for data', async ({ page }) => {
  const resume = Promise.withResolvers<void>()
  page.once('close', () => resume.resolve())
  await play(page, { end: 18, recording: 'public', anotherBreak: true, resumePrimary: resume.promise })
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 9000 }).toBeLessThan(3)
  // A simultaneous stream gets four seconds, since it cannot stay in step with a video that stands still.
  await page.waitForTimeout(5000)
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  await expect(picture(page)).toHaveJSProperty('paused', false)
  resume.resolve()
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 7000 })
  expect(await reads(page)).toEqual([])
})

test('a viewer who comes back to the live point gets the simultaneous stream again where the recording is refused', async ({ page }) => {
  await play(page, { windowSegments: 15, start: 4, recording: 'refused' })
  await expect(picture(page)).toBeVisible({ timeout: 9000 })
  const live = await position(page)
  await main(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 8 })
  await expect(page.locator('.break-preview')).toHaveCount(0)
  await main(page).evaluate((v: HTMLVideoElement, live) => { v.currentTime = live }, live)
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
})

test('a swap lasts when the simultaneous stream takes over from the recording', async ({ page }) => {
  await play(page, { recording: 'public' })
  await expect(picture(page)).toBeVisible({ timeout: 7500 })
  await button(page, 'Swap pictures').click()
  const inset = page.locator('.break-preview[data-size="small"]')
  await expect(main(page)).toHaveJSProperty('muted', false)
  await main(page).evaluate(video => video.addEventListener('volumechange', () => {
    if ((video as HTMLVideoElement).muted) Reflect.set(window, 'silenced', true)
  }))
  await inset.evaluate(video => video.dispatchEvent(new Event('error')))
  await expect.poll(() => reads(page)).toEqual(['twitchdev'])
  await expect(inset).toBeVisible({ timeout: 7500 })
  await expect(inset).toHaveJSProperty('muted', true)
  expect(await page.evaluate(() => Reflect.get(window, 'silenced'))).toBeUndefined()
})

for (const recording of ['refused', 'finished', 'silent'] as const) {
  test('the simultaneous stream takes over from a recording that is ' + recording, async ({ page }) => {
    await play(page, { start: 14, recording })
    // The first picture on the screen is already the simultaneous one.
    await expect(picture(page)).toBeVisible({ timeout: 12_000 })
    const [red, blue] = await clocks(page)
    expect(Math.abs(red! - blue!)).toBeLessThan(1)
    expect(await reads(page)).toEqual(['twitchdev'])
    await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  })
}

test('a small clock offset is aligned before switching and a pause releases the second decoder', async ({ page }) => {
  await play(page, { skew: -1.2 })
  await expect(picture(page)).toBeVisible({ timeout: 3700 })
  const [a, b] = await sample(page)
  expect(Math.abs(b!.time - 1.2 - a!.time)).toBeLessThan(0.55)
  await page.locator('.player').hover()
  await button(page, 'Pause').click()
  await expect(page.locator('.break-preview')).toHaveCount(0)
  await expect(main(page)).toHaveJSProperty('paused', true)
  await expect(status(page)).toHaveCount(0)
  const previous = (await sample(page))[0]!.time
  await advanced(page)
  await page.getByLabel('Live during breaks').uncheck()
  await page.keyboard.press('Escape')
  expect((await sample(page))[0]!.time).toBeCloseTo(previous, 2)
  expect(await reads(page)).toHaveLength(1)
})

test('timestamps first seen in a later window are sufficient to align a live picture', async ({ page }) => {
  // The entire break is in the initial, undated buffer. Waiting for a newly loaded
  // fragment would miss it even when the next playlist dates that same media.
  await play(page, { start: 12, end: 16, lateClock: true })
  await expect(picture(page)).toBeVisible({ timeout: 7800 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  // When the stream breaks off now, the large picture is the one that stays.
  await main(page).evaluate(video => { video.dispatchEvent(new Event('error')) })
  const still = page.locator('.player .handoff-frame')
  await expect(still).toBeVisible()
  const [red, , blue] = await still.evaluate((canvas: HTMLCanvasElement) => Array.from(canvas.getContext('2d')!.getImageData(4, 4, 1, 1).data))
  expect(blue).toBeGreaterThan(red!)
})

test('a moving break keeps one preview and its audio across missing markers until the programme returns', async ({ page }) => {
  await play(page, { end: 20, omitMarker: [1, 3] })
  await expect(picture(page)).toBeVisible()
  const first = await picture(page).elementHandle()
  await page.getByLabel('Volume', { exact: true }).fill('0.4')
  await expect.poll(() => position(page), { timeout: 12_000 }).toBeGreaterThan(18.25)
  expect(await reads(page)).toEqual(['twitchdev'])
  expect(await first!.evaluate(v => v.isConnected && v.getAttribute('data-size') === 'large')).toBe(true)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await expect(main(page)).toHaveJSProperty('muted', true)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 7500 })
  await expect(page.locator('.break-preview')).toHaveCount(0)
  expect((await sample(page))[0]!.volume).toBeCloseTo(0.4, 5)
  await expect(main(page)).toHaveJSProperty('muted', false)
})

const stalledReturn = async (page: Page, nextLive?: Promise<void>) => {
  const resume = Promise.withResolvers<void>()
  page.once('close', () => resume.resolve())
  await play(page, { end: 16, resumePrimary: resume.promise, nextLive })
  await expect(picture(page)).toBeVisible()
  await page.getByLabel('Volume', { exact: true }).fill('0.4')
  // Headless runtimes can advertise PiP yet reject even a plain video with NotSupportedError.
  // Require the real button and a working window in the Chromium gate in all cases.
  let pip = true
  if (test.info().project.use.browserName === 'chromium') {
    await button(page, 'Picture in picture').click()
    await expect.poll(() => picture(page).evaluate(v => v === document.pictureInPictureElement)).toBe(true)
  } else {
    pip = await picture(page).evaluate(async (video: HTMLVideoElement) => {
      if (!document.pictureInPictureEnabled) return false
      try {
        await video.requestPictureInPicture()
        return true
      } catch (error) {
        if (error instanceof DOMException && error.name === 'NotSupportedError') return false
        throw error
      }
    })
  }
  await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.currentTime > 15.8 && v.readyState < 3),
    { timeout: 8500, intervals: [100] }).toBe(true)
  return { pip, resume: resume.resolve }
}

test('a stalled last break frame never takes the floating window from a moving live preview', async ({ page }) => {
  const { pip, resume } = await stalledReturn(page)
  // Playback resumes before the 4s stall deadline, but the next two-second
  // segment cannot confirm the live return until after that deadline.
  await page.waitForTimeout(2300)
  const [original, live] = await sample(page)
  expect(original!.ready).toBeLessThan(3)
  expect(live).toMatchObject({ paused: false, muted: false })
  expect(live!.time).toBeGreaterThan(original!.time + 2)
  if (pip) expect(await picture(page).evaluate(v => v === document.pictureInPictureElement)).toBe(true)
  resume()
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 5500 })
  await expect(main(page)).toHaveJSProperty('muted', false)
  await expect(page.locator('.break-preview')).toHaveCount(0)
  if (pip) {
    await expect.poll(() => main(page).evaluate(v => v === document.pictureInPictureElement)).toBe(true)
    await page.evaluate(() => document.exitPictureInPicture())
  }
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a refill between two live fragments preserves the first confirmation and restores PiP on the second', async ({ page }) => {
  const next = Promise.withResolvers<void>()
  page.once('close', () => next.resolve())
  const { pip, resume } = await stalledReturn(page, next.promise)
  const original = await main(page).elementHandle()
  await expect.poll(async () => {
    const [original, preview] = await sample(page)
    return preview!.time - original!.time
  }, { timeout: 2900, intervals: [100] }).toBeGreaterThan(1.5)
  await main(page).evaluate(node => node.addEventListener('playing', () => {
    document.querySelector('video.break-preview')?.dispatchEvent(new Event('timeupdate'))
  }, { once: true }))
  resume()
  await expect.poll(() => main(page).evaluate((v: HTMLVideoElement) => v.currentTime > 17.8 && v.readyState < 3),
    { timeout: 6000, intervals: [80] }).toBe(true)
  await expect(picture(page)).toHaveJSProperty('muted', false)
  if (pip) expect(await picture(page).evaluate(v => v === document.pictureInPictureElement)).toBe(true)
  // Keep the first live fragment exhausted through a preview clock update.
  const before = (await sample(page))[1]!.time
  await expect.poll(async () => (await sample(page))[1]?.time, { timeout: 1200, intervals: [80] }).toBeGreaterThan(before + 0.28)
  next.resolve()
  await expect.poll(() => position(page), { timeout: 3500, intervals: [80] }).toBeGreaterThan(18.35)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 1000 })
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect(await original!.evaluate(node => node.isConnected)).toBe(true)
  if (pip) {
    await expect.poll(() => main(page).evaluate(v => v === document.pictureInPictureElement)).toBe(true)
    await page.evaluate(() => document.exitPictureInPicture())
  }
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a sustained primary stall still releases the preview at the confirmation deadline', async ({ page }) => {
  const { pip, resume } = await stalledReturn(page)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback', { timeout: 5200 })
  await expect(page.locator('.break-preview')).toHaveCount(0)
  resume()
  await expect.poll(() => position(page)).toBeGreaterThan(16.5)
  if (pip) await page.evaluate(() => document.exitPictureInPicture())
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a small seek in the same break preserves a manual swap without another lookup', async ({ page }) => {
  await play(page)
  await expect(picture(page)).toBeVisible()
  const first = await picture(page).elementHandle()
  await button(page, 'Swap pictures').click()
  const inset = page.locator('.break-preview[data-size="small"]')
  await expect(inset).toBeVisible()
  await main(page).evaluate(v => { (v as HTMLVideoElement).currentTime += 0.1 })
  await expect.poll(() => position(page)).toBeGreaterThan(12)
  expect(await reads(page)).toEqual(['twitchdev'])
  expect(await first!.evaluate(v => v.isConnected && v.getAttribute('data-size') === 'small')).toBe(true)
  await expect(inset).toHaveJSProperty('muted', true)
  await expect(main(page)).toHaveJSProperty('muted', false)
})

test('one live fragment across multiple playlist reloads cannot displace a working preview', async ({ page }) => {
  await play(page, { liveParts: [12] })
  await expect(picture(page)).toBeVisible()
  const first = await picture(page).elementHandle()
  // Keep the same live-labelled fragment under the playhead across a playlist refresh.
  await main(page).evaluate(v => { (v as HTMLVideoElement).playbackRate = 0.75 })
  await expect.poll(() => position(page), { timeout: 9500 }).toBeGreaterThan(15)
  expect(await reads(page)).toEqual(['twitchdev'])
  expect(await first!.evaluate(v => v.isConnected && v.getAttribute('data-size') === 'large')).toBe(true)
})

test('short runs of live labels and missing markers keep the same preview and sound', async ({ page }) => {
  await play(page, { end: 24, liveParts: [12, 14, 18, 20], omitMarker: [1, 2, 4, 5] })
  await expect(picture(page)).toBeVisible()
  const preview = await picture(page).elementHandle()
  await page.getByLabel('Volume', { exact: true }).fill('0.45')
  await expect.poll(() => position(page), { timeout: 16500 }).toBeGreaterThan(22.5)
  expect(await reads(page)).toEqual(['twitchdev'])
  expect(await preview!.evaluate(node => node.isConnected && node.getAttribute('data-size') === 'large')).toBe(true)
  const [primary, live] = await sample(page)
  expect(primary!.muted).toBe(true)
  expect(live!.muted).toBe(false)
  expect(live!.volume).toBeCloseTo(0.45, 4)
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 7500 })
  expect(await reads(page)).toHaveLength(1)
  await expect(main(page)).toHaveJSProperty('muted', false)
})

for (const timing of ['queued', 'later'] as const) {
  test('a manual swap survives three live labels with the next break segment ' + timing, async ({ page }) => {
    await play(page, { end: 24, liveParts: [12, 14, 16], breakTail: timing })
    await expect(picture(page)).toBeVisible()
    const preview = await picture(page).elementHandle()
    await button(page, 'Swap pictures').click()
    await expect.poll(() => position(page), { timeout: 15_000 }).toBeGreaterThan(19)
    expect(await reads(page)).toHaveLength(1)
    expect(await preview!.evaluate(node => node.isConnected && node.getAttribute('data-size') === 'small')).toBe(true)
    await expect(main(page)).toHaveJSProperty('muted', false)
    await expect(page.locator('.break-preview')).toHaveJSProperty('muted', true)
  })
}

test('the next all-live playlist releases the preview even before the advertised break end', async ({ page }) => {
  await play(page, { end: 24, liveParts: [12, 14, 16, 18, 20, 22], breakTail: 'later' })
  await expect(picture(page)).toBeVisible()
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 9500 })
  const returned = await position(page)
  expect(returned).toBeGreaterThanOrEqual(14)
  expect(returned).toBeLessThan(18)
  await expect(page.locator('.break-preview')).toHaveCount(0)
  await expect(main(page)).toHaveJSProperty('paused', false)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a failed live picture stays on the primary through another spot in the same break', async ({ page }) => {
  await play(page, { end: 24, liveParts: [12, 14], omitMarker: [1, 2] })
  await expect(picture(page)).toBeVisible()
  await picture(page).evaluate(video => video.dispatchEvent(new Event('error')))
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  await expect.poll(() => position(page), { timeout: 10500 }).toBeGreaterThan(17)
  expect(await reads(page)).toHaveLength(1)
  await expect(page.locator('.break-preview')).toHaveCount(0)
  await expect(main(page)).toHaveJSProperty('muted', false)
})

test('a moving live target keeps an aligned preview but an intentional rewind releases it', async ({ page }) => {
  await play(page, { windowSegments: 13, end: 30, shiftLiveTarget: true })
  await expect(picture(page)).toBeVisible()
  const preview = await picture(page).elementHandle()
  const delay = () => page.getByLabel('Playback position').evaluate((bar: HTMLInputElement) =>
    Number(bar.max) - document.querySelector<HTMLVideoElement>('.main-video')!.currentTime)
  await expect.poll(delay, { intervals: [80], timeout: 8500 }).toBeGreaterThan(6)
  await expect.poll(delay, { intervals: [100] }).toBeLessThan(5.5)
  expect(await preview!.evaluate(node => node.isConnected && node.getAttribute('data-size') === 'large')).toBe(true)
  expect(await reads(page)).toHaveLength(1)
  await page.locator('.player').hover({ position: { x: 10, y: 68 } })
  await button(page, 'Rewind up to 10 seconds').click()
  await expect(page.locator('.break-preview')).toHaveCount(0, { timeout: 1500 })
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect(await reads(page)).toHaveLength(1)
})

test('one live segment cannot retry a refused preview but a later break can', async ({ page }) => {
  await play(page, { failure: 403, liveParts: [12, 16, 18] })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  await expect.poll(() => position(page), { timeout: 8000 }).toBeGreaterThan(15)
  expect(await reads(page)).toEqual(['twitchdev'])
  await expect.poll(() => reads(page), { timeout: 8500 }).toEqual(['twitchdev', 'twitchdev'])
  await expect(main(page)).toHaveJSProperty('paused', false)
})

test('a break that is only listed at its start keeps the live picture to its end', async ({ page }) => {
  await play(page, { end: 20, omitMarker: [1, 2, 3, 4, 5, 6, 7, 8] })
  await expect(picture(page)).toBeVisible()
  await expect.poll(() => position(page), { timeout: 14_000 }).toBeGreaterThan(18.5)
  await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing')
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_restored', { timeout: 7500 })
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a long unmarked stretch falls back once and ignores the same break when the range reappears', async ({ page }) => {
  await play(page, { omitMarker: [1, 2, 3, 4], firstEnd: 14 })
  await expect(picture(page)).toBeVisible()
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback', { timeout: 9000 })
  await expect(page.locator('.break-preview')).toHaveCount(0)
  await expect.poll(() => position(page), { timeout: 8500 }).toBeGreaterThan(21)
  await expect(main(page)).toHaveJSProperty('paused', false)
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('turning on captions during a break restores the original without losing the caption choice', async ({ page }) => {
  await play(page)
  await expect(picture(page)).toBeVisible()
  await main(page).evaluate((video: HTMLVideoElement) => { video.addTextTrack('captions', 'English', 'en').mode = 'showing' })
  await expect(page.locator('.break-preview')).toHaveCount(0)
  await expect(status(page)).toHaveCount(0)
  expect(await main(page).evaluate((v: HTMLVideoElement) => Array.from(v.textTracks).some(t => t.mode === 'showing'))).toBe(true)
})

test('the first audio language is preserved when a second feed cannot confirm the same track', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'clockChoices', true))
  await play(page)
  await button(page, 'Player settings').click()
  const language = page.getByRole('combobox', { name: 'Audio track' })
  await expect(language).toHaveValue('0')
  const position = (await sample(page))[0]!.time
  await expect.poll(async () => (await sample(page))[0]!.time).toBeGreaterThan(position + 1)
  await expect(language).toHaveValue('0')
  expect(await reads(page)).toEqual([])
  await expect(page.locator('.break-preview')).toHaveCount(0)
})

test('a second permitted low variant can recover when the first carries another break', async ({ page }) => {
  await play(page, { rejectFirst: true })
  await expect(picture(page)).toBeVisible({ timeout: 4300 })
  await expect(main(page)).toHaveJSProperty('muted', true)
  const variants = await page.evaluate(() => (Reflect.get(window, 'clockReads') as string[][])
    .map(r => r[2]).filter(p => p?.startsWith('/preview/')))
  expect([...new Set(variants)]).toEqual(['/preview/medium.m3u8', '/preview/low.m3u8'])
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a 30 second preview refreshes at the actual two second cadence before the first buffer expires', async ({ page }) => {
  await play(page, { windowSegments: 15, end: 32, skew: -1.1 })
  await expect(picture(page)).toBeVisible()
  const updates = () => page.evaluate(() => (Reflect.get(window, 'clockReads') as string[][])
    .filter(r => r[2]?.startsWith('/preview/')).length)
  await expect.poll(updates, { timeout: 4200 }).toBeGreaterThan(1)
  await expect(picture(page)).toBeVisible()
  expect(await updates()).toBeLessThanOrEqual(3)
})

for (const refresh of ['normal', 'late'] as const) {
  test('the second preview refresh keeps a short aligned buffer playing through the break' + (refresh === 'late' ? ' when late' : ''),
    async ({ page }) => {
      // Ask for catch-up at the handoff. By the time the test driver sees
      // the picture there may already be too little buffered video to accelerate.
      await page.addInitScript(() => {
        const observer = new MutationObserver(() => {
          const live = document.querySelector<HTMLVideoElement>('video.break-preview[data-size=large]')
          if (!live) return
          observer.disconnect()
          const boosted = () => Math.abs(live.playbackRate - 1.05) < 0.00001
          const normal = () => Math.abs(live.playbackRate - 1) < 0.00001
          const ahead = () => live.buffered.length ? live.buffered.end(live.buffered.length - 1) - live.currentTime : 0
          let waitStart: number | null = null
          const stats = {
            start: live.currentTime,
            accelerated: boosted(),
            eased: false,
            waited: false,
            waitMs: 0,
            rateAtWait: null as number | null,
            aheadAtWait: null as number | null,
            rateAtLateRefresh: undefined as number | undefined,
          }
          const finishWait = () => {
            if (waitStart === null) return
            stats.waitMs += performance.now() - waitStart
            waitStart = null
          }
          Reflect.set(window, 'previewStats', stats)
          Reflect.set(window, 'readPreviewStats', () => ({
            ...stats,
            waitMs: stats.waitMs + (waitStart === null ? 0 : performance.now() - waitStart),
          }))
          live.addEventListener('waiting', () => {
            stats.waited = true
            if (stats.rateAtWait === null) {
              stats.rateAtWait = live.playbackRate
              stats.aheadAtWait = ahead()
            }
            if (waitStart === null) waitStart = performance.now()
          })
          live.addEventListener('playing', finishWait)
          live.addEventListener('ratechange', () => {
            if (boosted()) stats.accelerated = true
            else if (stats.accelerated && normal()) stats.eased = true
          })
          document.querySelector<HTMLVideoElement>('video.main-video')!.playbackRate = 1.05
        })
        observer.observe(document, { subtree: true, attributes: true, attributeFilter: ['data-size'] })
      })
      await play(page, { windowSegments: 13, end: 32, skew: -3.2, refresh })
      await expect(picture(page)).toBeVisible()
      const live = await picture(page).elementHandle()
      await expect.poll(() => position(page), { timeout: 9500 }).toBeGreaterThan(26)
      await expect(status(page)).toHaveAttribute('data-break-state', 'alternate_playing', { timeout: 1000 })
      const stats = await page.evaluate(() => (Reflect.get(window, 'readPreviewStats') as () => {
        start: number
        accelerated: boolean
        eased: boolean
        waited: boolean
        waitMs: number
        rateAtWait: number | null
        aheadAtWait: number | null
        rateAtLateRefresh?: number
      })())
      if (refresh === 'normal') {
        expect(stats).toMatchObject({ accelerated: true, eased: true, waited: false })
      } else {
        expect(stats).toMatchObject({ accelerated: true, eased: true, rateAtLateRefresh: 1 })
        expect(stats.waitMs, JSON.stringify(stats)).toBeLessThan(500)
      }
      expect(await live!.evaluate(v => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(stats.start + 5)
      const [primary, preview] = await sample(page)
      expect(Math.abs(preview!.time - 3.2 - primary!.time)).toBeLessThan(0.6)
      expect(await reads(page)).toEqual(['twitchdev'])
    })
}

test('a slow lookup times out without stopping the primary or reusing another player’s result', async ({ page, context }) => {
  const other = await context.newPage()
  try {
    await Promise.all([play(page, { pending: true }), play(other)])
    await expect(picture(other)).toBeVisible()
    await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback', { timeout: 5500 })
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'previewCancelled'))).toBe(true)
    await expect(page.locator('.break-preview')).toHaveCount(0)
    await expect(main(page)).toHaveJSProperty('paused', false)
    expect(await reads(page)).toEqual(['twitchdev'])
    expect(await reads(other)).toEqual(['twitchdev'])
  } finally { await other.close() }
})

test('a pre-roll can prepare the simultaneous stream before the first frame and resolve only once', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'delayFirstPart', true))
  await play(page)
  await expect(picture(page)).toBeVisible({ timeout: 4200 })
  expect(await page.evaluate(() => Reflect.get(window, 'earlyCheck'))).toBe(true)
  expect(await reads(page)).toEqual(['twitchdev'])
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['twitchdev'])
})

test('a pre-roll hands sound and picture to the matching clock and restores the latest volume', async ({ page }) => {
  await play(page)
  const saved = await main(page).elementHandle()
  await expect(picture(page)).toBeVisible({ timeout: 3900 })
  await page.getByLabel('Volume', { exact: true }).fill('0.37')
  await expect(picture(page)).toHaveJSProperty('muted', false, { timeout: 1600 })
  await expect(main(page)).toHaveJSProperty('muted', true)
  expect((await sample(page))[1]!.volume).toBeCloseTo(0.37, 3)
  const first = await sample(page)
  expect(first).toHaveLength(2)
  expect(Math.abs(first[1]!.time - first[0]!.time)).toBeLessThan(0.6)
  await expect.poll(async () => {
    const moving = await sample(page)
    return moving.length === 2 && moving.every((item, i) =>
      item.frames > first[i]!.frames + 6 && item.time > first[i]!.time + 0.45 && !item.paused)
  }).toBe(true)
  await button(page, 'Swap pictures').click()
  await expect(main(page)).toHaveJSProperty('muted', false)
  await advanced(page)
  await page.getByRole('checkbox', { name: 'Video Stats' }).click()
  await expect(page.getByRole('region', { name: 'Video Stats' })).toContainText('Original with live inset')
  await button(page, 'Close video stats').click()
  await button(page, 'Swap pictures').click()
  await expect(picture(page)).toHaveJSProperty('muted', false)
  await button(page, 'Mute').click()
  await expect(picture(page)).toHaveJSProperty('muted', true)
  await button(page, 'Unmute').click()
  const toggle = await advanced(page)
  await expect(toggle).toBeChecked()
  await toggle.uncheck()
  await expect(page.locator('.break-preview')).toHaveCount(0)
  await expect(main(page)).toHaveJSProperty('muted', false)
  expect((await sample(page))[0]!.volume).toBeCloseTo(0.37, 3)
  expect(await saved!.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('a disabled preview never requests the future break and leaves playback uninterrupted', async ({ page }) => {
  await play(page, { start: 14 })
  const toggle = await advanced(page)
  await toggle.uncheck()
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await sample(page))[0]!.time, { timeout: 8000 }).toBeGreaterThan(15)
  expect(await reads(page)).toEqual([])
  await expect(page.locator('.break-preview')).toHaveCount(0)
  await expect(main(page)).toHaveJSProperty('paused', false)
  const metrics = await page.evaluate(() => Reflect.get(window, 'clockStats'))
  console.log('Original only', metrics)
  expect(metrics.wait).toBe(0)
})

test('a manual quality change during a break survives a failed picture without an extra lookup', async ({ page }) => {
  await play(page)
  await expect(picture(page)).toBeVisible()
  await button(page, 'Player settings').click()
  const quality = page.getByRole('combobox', { name: 'Quality' })
  await quality.selectOption('0')
  await expect(quality).toHaveValue('0')
  await page.keyboard.press('Escape')
  await expect(picture(page)).toBeVisible()
  await picture(page).evaluate(video => video.dispatchEvent(new Event('error')))
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  await expect(main(page)).toHaveJSProperty('paused', false)
  await page.locator('.player').hover()
  await button(page, 'Player settings').click()
  await expect(quality).toHaveValue('0')
  expect(await reads(page)).toEqual(['twitchdev'])
})

test('the server cooldown survives disabling and re-enabling the feature', async ({ page }) => {
  await play(page, { failure: 429 })
  await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback')
  const toggle = await advanced(page)
  await toggle.uncheck()
  await expect(status(page)).toHaveCount(0)
  await toggle.check()
  const time = (await sample(page))[0]!.time
  await expect.poll(async () => (await sample(page))[0]!.time).toBeGreaterThan(time + 2)
  expect(await reads(page)).toEqual(['twitchdev'])
  const playlistCalls = await page.evaluate(() => (Reflect.get(window, 'clockReads') as string[][])
    .filter(r => r[2]?.startsWith('/preview/')).length)
  expect(playlistCalls).toBe(1)
})

test('turning off a pending preview cancels the outstanding lookup before any handoff', async ({ page }) => {
  await play(page, { pending: true })
  await expect.poll(() => reads(page)).toHaveLength(1)
  const toggle = await advanced(page)
  await toggle.uncheck()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'previewCancelled'))).toBe(true)
  await expect(status(page)).toHaveCount(0)
  await expect(page.locator('.break-preview')).toHaveCount(0)
  const first = (await sample(page))[0]!
  await expect.poll(async () => (await sample(page))[0]!.frames).toBeGreaterThan(first.frames + 4)
  expect(await reads(page)).toHaveLength(1)
})

for (const [reason, scenario] of [
  ['an unrelated clock', { skew: 40 }],
  ['no broadcast clock', { missingClock: true }],
  ['another active break', { anotherBreak: true }],
  ['a rate limit', { failure: 429 }],
  ['a declined media request', { failure: 403 }],
] as const) {
  test(reason + ' leaves the original picture and sound alone', async ({ page }) => {
    await play(page, scenario)
    await expect.poll(() => reads(page)).toEqual(['twitchdev'])
    await expect(status(page)).toHaveAttribute('data-break-state', 'original_fallback', { timeout: 4300 })
    await expect(page.locator('.break-preview')).toHaveCount(0)
    const original = (await sample(page))[0]!
    await expect.poll(async () => (await sample(page))[0]!.frames).toBeGreaterThan(original.frames + 8)
    expect((await sample(page))[0]!.muted).toBe(original.muted)
    expect(await reads(page)).toHaveLength(1)
  })
}
