import Hls from 'hls.js'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { LiveHls } from '../../../src/player/live-hls'
import { streamLoader } from '../../../src/player/loader'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('self', globalThis)
  vi.stubGlobal('location', { href: 'https://tally.test/' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Span = { start: number, end: number }

/** The real hls.js with playlists as Twitch writes them. The broadcast began eight seconds ago, and the viewer never stops.
 * Pieces last two seconds, within `short` only one. */
const watch = (commercial: Span, lowLatencyMode = true, short: Span = { start: 0, end: 0 }) => {
  const began = Date.now()
  const elapsed = () => (Date.now() - began) / 1000
  const date = (seconds: number) => new Date(began + seconds * 1000).toISOString()
  const pieces: number[] = []
  for (let at = -8; at < 4000; at += at >= short.start && at < short.end ? 1 : 2) pieces.push(at)
  const kind = (at?: number) => at! >= commercial.start && at! < commercial.end ? 'commercial' : 'live'
  const playlist = () => {
    // A piece of two seconds is listed one second after its end, and one of a commercial four seconds sooner.
    const usual = Math.floor((elapsed() - 1) / 2) * 2
    const end = pieces.indexOf(kind(usual) === 'commercial' ? Math.min(usual + 4, commercial.end) : usual)
    const start = Math.max(0, end - 15)
    return '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:' + start +
      '\n#EXT-X-DATERANGE:ID="pod",CLASS="twitch-stitched-ad",START-DATE="' + date(commercial.start) + '",DURATION=' + (commercial.end - commercial.start) + '\n' +
      pieces.slice(start, end).map((at, i) => (kind(at) === kind(pieces[start + i - 1]) ? '' : '#EXT-X-DISCONTINUITY\n') +
        '#EXT-X-PROGRAM-DATE-TIME:' + date(at) + '\n#EXTINF:' + (pieces[start + i + 1]! - at) + '.000,' + kind(at) + '\n' + at + '.ts\n').join('')
  }
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nsmall.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2000\nlarge.m3u8'
  const loader = streamLoader(async url => ({ url, response: new Response(url.endsWith('master.m3u8') ? master : playlist()) }))
  const hls = new LiveHls({ loader, lowLatencyMode })
  const media = Object.assign(new EventTarget(), { currentTime: 0, buffered: { length: 0 } })
  Object.defineProperty(hls, 'media', { value: media })
  hls['latencyController']['onMediaAttached'](null as never, { media } as never)
  hls.loadSource('https://media.test/master.m3u8')
  const second = async () => {
    await vi.advanceTimersByTimeAsync(1000)
    media.currentTime = elapsed()
    media.dispatchEvent(new Event('timeupdate'))
  }
  return { hls, elapsed, second }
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
  const { hls, elapsed, second } = watch({ start: 3620, end: 3680 }, true, { start: 100, end: 140 })
  while (elapsed() < 20) await second()
  vi.setSystemTime(Date.now() + 3_620_000)
  for (let i = 0; i < 20; i++) await second()
  const { fragments, fragmentStart, edge } = hls.latestLevelDetails!
  expect(fragments.at(-1)!.title).toBe('commercial')
  expect(hls.liveSyncPosition).toBeGreaterThan(fragmentStart + 6)
  expect(hls.liveSyncPosition).toBeLessThan(edge - 6)
  hls.destroy()
})

it('a piece has the same place and the same clock in every quality', async () => {
  const commercial = { start: 40, end: 60 }
  const { hls, elapsed, second } = watch(commercial, true, commercial)
  // The last change is taken back before anything has come of it.
  for (const [level, until] of [[0, 20], [1, 56], [0, 70], [1, 110], [0, 130], [1, 130], [0, 140]] as const) {
    hls.loadLevel = level
    while (elapsed() < until) {
      await second()
      expect(hls.latestLevelDetails!.fragments.filter(({ start, cc, relurl }) => {
        const at = Number(relurl!.slice(0, -3))
        return start !== at + 8 || cc !== (at < commercial.start ? 0 : at < commercial.end ? 1 : 2)
      })).toEqual([])
    }
    expect(hls.loadLevel).toBe(level)
  }
  hls.destroy()
})
