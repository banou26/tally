import { afterEach, expect, it, vi } from 'vite-plus/test'
import type { StreamControls } from '../../../src/player/engine'
import { startPreview } from '../../../src/player/picture-hls'
import { liveRoot } from '../../../src/player/twitch'

// Supply a single, continuous live rendition. The production player still owns alignment,
// the audio handoff, rate changes and the decision to stay on the preview or release it.
vi.mock('../../../src/player/live-hls', async original => {
  const { EventEmitter } = await import('node:events')
  const { default: Hls } = await import('hls.js')
  const actual = await original<typeof import('../../../src/player/live-hls')>()
  return {
    ...actual,
    LiveHls: class extends EventEmitter {
      levels = [{ width: 320, height: 180, bitrate: 150000 }]
      currentLevel = 0
      latestLevelDetails = { live: true, fragments: [{ start: 0, duration: 60, programDateTime: 0, title: 'live' }] }
      attachMedia() {}
      startLoad() {}
      loadSource() {
        this.emit(Hls.Events.MANIFEST_PARSED)
        this.emit(Hls.Events.BUFFER_CODECS, null, { audiovideo: { codec: 'mp4a.40.2,avc1.4d400a' } })
      }
      destroy() { this.removeAllListeners() }
    },
  }
})

afterEach(() => { vi.restoreAllMocks() })

const setup = (initialDelay = 0) => {
  let now = 100
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const stop = new AbortController()
  const media = () => Object.assign(new EventTarget(), {
    muted: true, volume: 0.6, currentTime: 10, playbackRate: 1, paused: false, readyState: 4, seeking: false,
    played: { length: 1 }, videoWidth: 320, videoHeight: 180,
    buffered: { length: 1, start: () => 0, end: () => 60 }, getVideoPlaybackQuality: () => ({ totalVideoFrames: 24 }),
  }) as unknown as HTMLVideoElement
  const main = media()
  const preview = media()
  main.currentTime += initialDelay
  const show = vi.fn(() => true)
  const fail = vi.fn()
  const stream: StreamControls = {
    live: true, window: () => ({ start: 0, end: 60 }),
    get broadcast() { return { kind: 'break' as const, time: main.currentTime, segment: '1' } },
  }
  startPreview(preview, { type: 'hls', url: liveRoot + 'lake.m3u8' }, vi.fn(), stop.signal,
    { channel: 'lake', main, stream, show, fail })
  const advance = (ms: number, pictureMs = ms, primaryMs = ms) => {
    now += ms
    main.currentTime += primaryMs / 1000
    preview.currentTime += pictureMs / 1000
    preview.dispatchEvent(new Event('timeupdate'))
  }
  const unmute = () => {
    preview.muted = false
    preview.dispatchEvent(new Event('volumechange'))
  }
  advance(100)
  advance(100)
  expect(show).toHaveBeenCalledExactlyOnceWith(true, expect.closeTo(-initialDelay))
  return { main, preview, advance, unmute, show, fail, stop, stream }
}

it('waits for an exhausted primary playlist without bridging an unknown broadcast clock', () => {
  const { advance, stream, fail, stop } = setup()
  const broadcast = vi.spyOn(stream, 'broadcast', 'get')
  broadcast.mockReturnValue({ kind: 'edge', segment: '1' })
  advance(170)
  expect(fail).not.toHaveBeenCalled()
  broadcast.mockReturnValue({ kind: 'unknown', segment: '1' })
  advance(100)
  expect(fail).toHaveBeenCalledExactlyOnceWith('Clock mismatch')
  stop.abort()
})

it('allows the last stalled frame to advance on resume but still rejects ongoing drift', () => {
  for (const returns of [true, false]) {
    const { main, advance, stream, fail, stop } = setup()
    Object.assign(main, { readyState: 2 })
    advance(1700, 1700, 0)
    Object.assign(main, { readyState: 3 })
    // The first playing event can precede the playhead crossing into the new fragment.
    advance(0)
    expect(fail).not.toHaveBeenCalled()
    if (returns) vi.spyOn(stream, 'broadcast', 'get').mockImplementation(() =>
      ({ kind: 'live', time: main.currentTime, segment: '2' }))
    advance(600)
    if (returns) expect(fail).not.toHaveBeenCalled()
    else expect(fail).toHaveBeenCalledExactlyOnceWith('Clock drift')
    stop.abort()
  }
})

for (const [wait, initialDelay] of [[0, 0.27], [4250, 0], [4250, 0.27]] as const) {
  it('measures the first audio delay after ' + wait + ' ms muted and ' + initialDelay + ' s behind without seeking', () => {
    const { main, preview, advance, unmute, show, fail, stop } = setup(initialDelay)
    advance(wait)
    unmute()
    const at = preview.currentTime
    advance(1900, 0)
    expect(fail).not.toHaveBeenCalled()
    expect(preview.currentTime).toBe(at)
    expect(main.currentTime - preview.currentTime).toBeCloseTo(1.9 + initialDelay)
    expect(preview.playbackRate).toBe(1.05)
    expect(main.playbackRate).toBe(1)
    advance(41000, 43050)
    expect(preview.playbackRate).toBe(1)
    expect(fail).not.toHaveBeenCalled()
    unmute()
    advance(1700, 0)
    expect(fail).toHaveBeenCalledExactlyOnceWith('Clock drift')
    expect(show).toHaveBeenCalledTimes(1)
    stop.abort()
  })
}

it('a late stall, a sudden clock jump or a growing delay still ends the preview', () => {
  for (const [wait, elapsed, motion] of [[4000, 1800, 0], [0, 100, -1700], [0, 1600, 0]] as const) {
    const { advance, unmute, fail, stop } = setup()
    unmute()
    advance(wait)
    advance(elapsed, motion)
    if (elapsed === 1600) {
      expect(fail).not.toHaveBeenCalled()
      advance(600, 0)
    }
    expect(fail).toHaveBeenCalledExactlyOnceWith('Clock drift')
    stop.abort()
  }
})
