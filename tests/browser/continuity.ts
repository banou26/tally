import { expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { serve } from './fixture'

const media = 'tests/fixtures/media/continuity/'
export const picture = (page: Page) => page.locator('video.break-preview[data-size="large"]')
export const main = (page: Page) => page.locator('video.main-video')
export const position = (page: Page) => main(page).evaluate(v => (v as HTMLVideoElement).currentTime)
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
export const reads = (page: Page) => page.evaluate(() => Reflect.get(window, 'previewLookups') ?? [])
export const status = (page: Page) => page.locator('[data-break-state]').first()
/** Tally held the sound of the main picture while the live one was still loading. It does so for a second and a half at most. */
export const soundHeld = (page: Page) => expect.poll(() => page.evaluate(() => Reflect.has(window, 'soundHeld'))).toBe(true)
/** Tally seeks a live picture once and takes it when it is less than 0.65 seconds off, which is the time its decoder needed for that.
 * The clocks drawn into the pictures add a step of a twelfth. */
export const inStep = 0.8

type Scenario = {
  host?: string
  start?: number, end?: number, again?: [number, number], lateTail?: boolean, skew?: number, failure?: number, missingClock?: boolean, anotherBreak?: boolean,
  rejectFirst?: boolean, pending?: boolean, windowSegments?: 13 | 15, lateClock?: boolean, refresh?: 'normal' | 'late',
  omitMarker?: number[], firstEnd?: number, liveParts?: number[], resumePrimary?: Promise<void>, nextLive?: Promise<void>, shiftLiveTarget?: boolean,
  recording?: 'public' | 'refused' | 'limited' | 'finished' | 'interrupted' | 'silent' | 'muted',
}

export const play = async (page: Page, {
  start = 0, end = 26, again, skew = 0, failure, missingClock, anotherBreak, rejectFirst, pending, windowSegments, lateClock,
  omitMarker, firstEnd, liveParts, resumePrimary, nextLive, shiftLiveTarget, lateTail, refresh, recording, host,
}: Scenario = {}, open: () => Promise<unknown> = () => page.goto((host ? 'http://' + host : '') + '/#/live/twitchdev')) => {
  await serve(page, 'build', false, undefined, host)
  await page.route(/\/assets\/platform-[\w-]+\.js$/, r => r.fulfill({
    path: 'tests/browser/continuity-media.mjs', contentType: 'text/javascript',
  }))
  await page.route('**/assets/twitch-frames.mjs', r => r.fulfill({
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
    document.addEventListener('volumechange', event => {
      const video = event.target as HTMLVideoElement
      if (video.muted && video.matches('.main-video') && !document.querySelector('.break-preview[data-size]')) Reflect.set(window, 'soundHeld', true)
    }, true)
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
  let kept = false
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
      const files = segments.join('')
      return route.fulfill({ body: header!.replace('TARGETDURATION:2', 'TARGETDURATION:12\n#EXT-X-PLAYLIST-TYPE:EVENT') +
        (recording === 'muted' ? files.replaceAll('live.mp4', 'live-muted.mp4') : files) +
        (recording === 'finished' ? '#EXT-X-ENDLIST\n' : '') })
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
      if (primaryRefresh && shiftLiveTarget) {
        // The player keeps what it has of the first list, and gets no more of it afterwards.
        if (!kept) await page.waitForFunction(end => {
          const buffered = document.querySelector<HTMLVideoElement>('.main-video')?.buffered
          return buffered?.length && buffered.end(buffered.length - 1) >= end - 0.1
        }, size * 2)
        kept = true
        first = 16 - size
      }
      const sequence = first + (other ? 700 : 100)
      const commercial = !other || anotherBreak || (rejectFirst && route.request().url().endsWith('?medium'))
      const marker = commercial && !omitMarker?.includes(first) ? breaks.map(([start, end]) =>
        '#EXT-X-DATERANGE:ID="message-' + start + '",CLASS="twitch-stitched-ad",START-DATE="' + at(start!) + '",DURATION=' + ((first ? end! : firstEnd ?? end!) - start!) + '\n').join('') : ''
      const clock = other && missingClock ? '' : '#EXT-X-TWITCH-ELAPSED-SECS:' + first * 2 + '.000\n#EXT-X-PROGRAM-DATE-TIME:' +
        at(first * 2 + (other ? skew : 0)) + '\n'
      let top = windowSegments ? header!.replace('TARGETDURATION:2', 'TARGETDURATION:6') : header!
      // The list with the break segment at 18s comes only after playback has gone into the live one at 14s.
      if (lateTail && !other && first === 2) {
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
  await open()
  await expect(main(page)).toHaveJSProperty('paused', false)
  await expect.poll(() => position(page), { timeout: 8000 }).toBeGreaterThan(8)
}

// A decoder started mid-roll numbers its first segment from zero. Read the visible clocks
// instead of comparing two HTMLMediaElement.currentTime values with different origins.
export const clocks = (page: Page) => page.locator('.player').evaluate(root =>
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
