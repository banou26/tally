import Hls, { type HlsConfig, type LoaderCallbacks, type LoaderContext } from 'hls.js'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { LiveHls } from '../../../src/player/live-hls'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('self', globalThis)
  vi.stubGlobal('location', { href: 'https://tally.test/' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** The real hls.js with playlists as Twitch writes them. The broadcast began eight seconds ago, and the viewer never stops. */
const watch = (commercial: { start: number, end: number }, lowLatencyMode = true) => {
  const began = Date.now()
  const elapsed = () => (Date.now() - began) / 1000
  const date = (seconds: number) => new Date(began + seconds * 1000).toISOString()
  let skipped = 0
  const playlist = () => {
    // A piece of two seconds is listed one second after its end, and one of a commercial four seconds sooner.
    const usual = Math.floor((elapsed() - 1) / 2) * 2
    const end = usual >= commercial.start && usual < commercial.end ? Math.min(usual + 4, commercial.end) : usual
    const start = Math.max(-8, end - 30)
    return '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:' + (start / 2 + 4 + skipped) +
      '\n#EXT-X-DATERANGE:ID="pod",CLASS="twitch-stitched-ad",START-DATE="' + date(commercial.start) + '",DURATION=' + (commercial.end - commercial.start) + '\n' +
      Array.from({ length: (end - start) / 2 }, (_, i) => start + 2 * i).map(at => '#EXT-X-PROGRAM-DATE-TIME:' + date(at) +
        '\n#EXTINF:2.000,' + (at >= commercial.start && at < commercial.end ? 'commercial' : 'live') + '\n' + at + '.ts\n').join('')
  }
  class Loader {
    load(context: LoaderContext, _: unknown, { onSuccess }: LoaderCallbacks<LoaderContext>) {
      const now = performance.now()
      const data = context.type === 'manifest' ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nlist.m3u8' : playlist()
      // Without these times hls.js asks again at once, for ever.
      queueMicrotask(() => onSuccess({ url: context.url, data }, { loading: { start: now, first: now, end: now }, parsing: {} } as never, context, null))
    }
    abort() {}
    destroy() {}
  }
  const hls = new LiveHls({ loader: Loader as unknown as HlsConfig['loader'], lowLatencyMode })
  const media = Object.assign(new EventTarget(), { currentTime: 0, buffered: { length: 0 } })
  Object.defineProperty(hls, 'media', { value: media })
  hls['latencyController']['onMediaAttached'](null as never, { media } as never)
  hls.loadSource('https://media.test/master.m3u8')
  const second = async () => {
    await vi.advanceTimersByTimeAsync(1000)
    media.currentTime = elapsed()
    media.dispatchEvent(new Event('timeupdate'))
  }
  /** The computer sleeps. Pieces that are shorter than most make the numbers in the playlist run ahead of its time. */
  const sleep = (seconds: number) => {
    vi.setSystemTime(Date.now() + seconds * 1000)
    skipped = 20
  }
  return { hls, elapsed, second, sleep }
}

for (const lowLatencyMode of [true, false]) it('a commercial that is listed before its time does not move the live point, low latency ' + lowLatencyMode, async () => {
  const { hls, elapsed, second } = watch({ start: 20, end: 40 }, lowLatencyMode)
  const own = Object.getOwnPropertyDescriptor(Hls.prototype, 'liveSyncPosition')!.get!
  const seen = []
  while (elapsed() < 60) {
    await second()
    const list = hls.latestLevelDetails!
    const live = hls.liveSyncPosition!
    seen.push({ at: elapsed(), commercial: list.fragments.at(-1)!.title === 'commercial', listed: list.edge - elapsed(),
      ahead: live + hls.targetLatency! - elapsed(), latency: hls.latency, live, own: own.call(hls), even: hls.livePoint - elapsed() })
  }
  hls.destroy()
  // The first playlist counts from zero and has six seconds, so a piece that has just ended lies five to seven seconds ahead of the time here.
  expect(Math.max(...seen.map(one => one.listed))).toBe(10)
  expect(seen.filter(one => one.at > 5 && (one.ahead < 5 || one.ahead > 7 || one.latency < 6 || one.latency > 7))).toEqual([])
  expect(seen.filter(one => !one.commercial && one.live !== one.own)).toEqual([])
  // Once, where the playlist stood still at the end of the commercial, hls.js begins to ask for it at another moment.
  expect(seen.filter((one, i, all) => one.at > 5 && Math.abs(one.even - all[i - 1]!.even) > .1).length).toBeLessThan(2)
})

it('a computer that wakes in a commercial finds the live point within the playlist', async () => {
  const { hls, elapsed, second, sleep } = watch({ start: 3620, end: 3680 })
  while (elapsed() < 20) await second()
  sleep(3620)
  for (let i = 0; i < 20; i++) await second()
  const { fragments, fragmentStart, edge } = hls.latestLevelDetails!
  expect(fragments.at(-1)!.title).toBe('commercial')
  expect(hls.liveSyncPosition).toBeGreaterThan(fragmentStart + 6)
  expect(hls.liveSyncPosition).toBeLessThan(edge - 6)
  hls.destroy()
})
