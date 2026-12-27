import Hls from 'hls.js'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import type { StreamControls } from '../../../src/player/engine'
import { RecordingHls } from '../../../src/player/live-hls'
import { startPreview, startRecording } from '../../../src/player/picture-hls'
import { liveRoot, recordingRoot } from '../../../src/player/twitch'

// Supply a single, continuous live rendition. The production player still owns alignment,
// the audio handoff, rate changes and the decision to stay on the preview or release it.
vi.mock('../../../src/player/live-hls', async original => {
  const { EventEmitter } = await import('node:events')
  const { default: Hls } = await import('hls.js')
  const actual = await original<typeof import('../../../src/player/live-hls')>()
  class Decoder extends EventEmitter {
    levels = [{ width: 320, height: 180, bitrate: 150000 }]
    currentLevel = 0
    latestLevelDetails = { live: true, edge: 1000, fragments: [{ start: 0, duration: 60, programDateTime: 0, title: 'live' }] }
    tracks: object = { audiovideo: { codec: 'mp4a.40.2,avc1.4d400a' } }
    attachMedia() {}
    startLoad() {}
    loadSource() {
      this.emit(Hls.Events.MANIFEST_PARSED)
      this.emit(Hls.Events.BUFFER_CODECS, null, this.tracks)
    }
    destroy() { this.removeAllListeners() }
  }
  class Recording extends Decoder {
    static last?: Recording
    static heights = [180]
    static silent = false
    config = Hls.DefaultConfig
    override levels = Recording.heights.map(height => ({ width: 2 * height, height, bitrate: 1000 * height }))
    startLevel = -1
    constructor() {
      super()
      Recording.last = this
      if (Recording.silent) this.tracks = { video: { codec: 'avc1.4d400a' } }
    }
    removeLevel(index: number) { this.levels.splice(index, 1) }
  }
  return { ...actual, LiveHls: Decoder, RecordingHls: Recording }
})
const mocked = RecordingHls as unknown as {
  heights: number[], silent: boolean, last: { levels: { height: number }[], startLevel: number, emit: (name: string, ...args: unknown[]) => void },
}

afterEach(() => { vi.restoreAllMocks() })

const media = () => Object.assign(new EventTarget(), {
  muted: true, volume: 0.6, currentTime: 10, playbackRate: 1, paused: false, readyState: 4, seeking: false,
  played: { length: 1 }, videoWidth: 320, videoHeight: 180,
  buffered: { length: 1, start: () => 0, end: () => 60 }, getVideoPlaybackQuality: () => ({ totalVideoFrames: 24 }),
}) as unknown as HTMLVideoElement

const setup = (initialDelay = 0) => {
  let now = 100
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const stop = new AbortController()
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

const recordingStart = (elapsed?: StreamControls['elapsed']) => {
  const stop = new AbortController()
  const main = media()
  const video = media()
  if (elapsed) Object.assign(video, { currentTime: elapsed.now, buffered: { length: 1, start: () => 900, end: () => 1000 } })
  const show = vi.fn(() => true)
  const fail = vi.fn()
  startRecording(video, { type: 'hls', url: recordingRoot + '42.m3u8' }, vi.fn(), stop.signal,
    { channel: 'lake', main, stream: { live: true, elapsed, window: () => undefined }, show, fail })
  const stall = () => mocked.last.emit(Hls.Events.ERROR, null, { details: Hls.ErrorDetails.BUFFER_STALLED_ERROR, fatal: false })
  video.dispatchEvent(new Event('playing'))
  return { stop, main, video, show, fail, stall }
}

it('the small recovery seek cannot count as playback or move the main stream', () => {
  const { video, main, stall, show, fail, stop } = recordingStart()
  stall()
  expect(video.currentTime).toBeCloseTo(10.1)
  expect(main.currentTime).toBe(10)
  video.dispatchEvent(new Event('seeked'))
  video.dispatchEvent(new Event('timeupdate'))
  expect(show).not.toHaveBeenCalled()
  video.currentTime += 0.2
  video.dispatchEvent(new Event('timeupdate'))
  expect(show).toHaveBeenCalledExactlyOnceWith(true)
  stall()
  expect(video.currentTime).toBeCloseTo(10.3)
  expect(fail).not.toHaveBeenCalled()
  stop.abort()
})

it('a recording that stays stuck after its one seek gives the next source a turn', () => {
  const { video, stall, fail, show, stop } = recordingStart()
  stall()
  video.dispatchEvent(new Event('seeked'))
  stall()
  expect(video.currentTime).toBeCloseTo(10.1)
  expect(fail).toHaveBeenCalledExactlyOnceWith('Playback interrupted')
  expect(show).not.toHaveBeenCalled()
  stop.abort()
})

it('a stalled first frame catches up only by what the main picture played, leaving room to continue', () => {
  for (const [position, ahead, moved, expected] of [
    [940, 20, 1.8, 1.8],
    [940, 2, 1.8, 1],
    [981.5, 10, 1.8, 0.5],
    [982, 10, 1.8, 0.1],
    [940, 20, 0, 0.1],
  ] as const) {
    const elapsed = { now: position, end: 1000 }
    const { video, main, stall, show, stop } = recordingStart(elapsed)
    main.currentTime += moved
    elapsed.now += moved
    // A refreshed playlist must not give a viewer at live the whole next step in a single jump.
    elapsed.end += 10
    Object.assign(video, { buffered: { length: 1, start: () => position - 1, end: () => position + ahead } })
    stall()
    expect(video.currentTime - position).toBeCloseTo(expected)
    expect(main.currentTime).toBeCloseTo(10 + moved)
    video.dispatchEvent(new Event('seeked'))
    expect(show).not.toHaveBeenCalled()
    video.currentTime += 0.2
    video.dispatchEvent(new Event('timeupdate'))
    expect(show).toHaveBeenCalledExactlyOnceWith(true)
    stop.abort()
  }
})

it('without a broadcast clock a stuck recording gets only the small decoder seek', () => {
  const { video, main, stall, stop } = recordingStart()
  main.currentTime += 2
  stall()
  expect(video.currentTime).toBeCloseTo(10.1)
  stop.abort()
})

it('a pause, seek, gap or empty buffer leaves the preview position alone', () => {
  for (const [mainState, pictureState] of [
    [{ paused: true }, {}], [{ seeking: true }, {}], [{}, { paused: true }], [{}, { seeking: true }],
    [{}, { readyState: 2 }], [{}, { buffered: { length: 0 } }], [{}, { buffered: { length: 2 } }],
    [{}, { buffered: { length: 1, start: () => 11, end: () => 20 } }],
    [{}, { buffered: { length: 1, start: () => 4, end: () => 10.05 } }],
  ]) {
    const { main, video, stall, show, fail, stop } = recordingStart()
    Object.assign(main, mainState)
    Object.assign(video, pictureState)
    stall()
    expect(video.currentTime).toBe(10)
    expect(fail).not.toHaveBeenCalled()
    expect(show).not.toHaveBeenCalled()
    stop.abort()
  }
})

it('a recording on the screen may wait ten seconds for its next step', () => {
  vi.stubGlobal('window', globalThis)
  vi.useFakeTimers()
  const stop = new AbortController()
  try {
    const video = media()
    const show = vi.fn(() => true)
    const fail = vi.fn()
    startRecording(video, { type: 'hls', url: recordingRoot + '42.m3u8' }, vi.fn(), stop.signal,
      { channel: 'lake', main: media(), stream: { live: true, window: () => undefined }, show, fail })
    const say = (name: string) => video.dispatchEvent(new Event(name))
    say('waiting')
    vi.advanceTimersByTime(20_000)
    say('playing')
    video.currentTime += 0.2
    say('timeupdate')
    expect(show).toHaveBeenCalledExactlyOnceWith(true)
    for (const next of ['playing', '']) {
      say('waiting')
      vi.advanceTimersByTime(9900)
      expect(fail).not.toHaveBeenCalled()
      if (next) say(next)
      vi.advanceTimersByTime(200)
    }
    expect(fail).toHaveBeenCalledExactlyOnceWith('Playback interrupted')
  } finally {
    stop.abort()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('a recording starts small, up to 720p or the quality the viewer chose, and at full size where there is no other', () => {
  const sizes = (heights: number[], selected = -1, mini = false) => {
    mocked.heights = heights
    const stop = new AbortController()
    const names = ['1080p60', '360p', 'Audio only', '160p']
    const settings = () => [{ label: 'Quality' as const, names, selected, choose: () => {} }]
    startRecording(media(), { type: 'hls', url: recordingRoot + '42.m3u8' }, vi.fn(), stop.signal,
      { channel: 'lake', mini, main: media(), stream: { live: true, settings, window: () => undefined }, show: () => true, fail: vi.fn() })
    stop.abort()
    const { levels, startLevel } = mocked.last
    return [levels.map(level => level.height), levels[startLevel]!.height]
  }
  const all = [0, 160, 360, 480, 720, 1080]
  expect(sizes(all)).toEqual([[160, 360, 480, 720], 480])
  expect(sizes(all, 0)).toEqual([[160, 360, 480, 720], 480])
  expect(sizes(all, 1)).toEqual([[160, 360], 360])
  expect(sizes(all, 2)).toEqual([[160, 360, 480, 720], 480])
  expect(sizes([1080])).toEqual([[1080], 1080])
  expect(sizes([1080], 1)).toEqual([[1080], 1080])
  expect(sizes(all, -1, true)).toEqual([[160, 360], 360])
  expect(sizes(all, 3, true)).toEqual([[160], 160])
  expect(sizes([0, 480, 720], -1, true)).toEqual([[480], 480])
})

it('a recording moves as far as the viewer does, and stays when the main video skips a gap by itself', () => {
  const stop = new AbortController()
  const main = media()
  const video = media()
  startRecording(video, { type: 'hls', url: recordingRoot + '42.m3u8' }, vi.fn(), stop.signal,
    { channel: 'lake', main, stream: { live: true, elapsed: { now: 1000, end: 1006 }, window: () => undefined }, show: () => true, fail: vi.fn() })
  const seek = (from: number, by: number) => {
    // The main video played on before the viewer moved it, and reports its new time while it still seeks.
    main.currentTime += 30
    main.dispatchEvent(new Event('timeupdate'))
    main.currentTime += by
    Object.assign(main, { seeking: true })
    main.dispatchEvent(new Event('timeupdate'))
    video.currentTime = from
    main.dispatchEvent(new Event('seeking'))
    Object.assign(main, { seeking: false })
    return video.currentTime
  }
  // Eighteen seconds behind the live point is as near as a recording can play on.
  expect(seek(988, -10)).toBe(978)
  expect(seek(978, -10)).toBe(968)
  expect(seek(968, 10)).toBe(978)
  expect(seek(958, 60)).toBe(988)
  expect(seek(980, 5)).toBe(980)
  expect(seek(990, 0.2)).toBe(990)
  expect(seek(990, -0.2)).toBe(990)
  stop.abort()
})

it('a recording waits with playing until its first segment is there', () => {
  const stop = new AbortController()
  const play = vi.fn(async () => {})
  const video = Object.assign(media(), { play })
  startRecording(video, { type: 'hls', url: recordingRoot + '42.m3u8' }, vi.fn(), stop.signal,
    { channel: 'lake', main: media(), stream: { live: true, window: () => undefined }, show: () => true, fail: vi.fn() })
  video.dispatchEvent(new Event('loadedmetadata'))
  expect(play).not.toHaveBeenCalled()
  mocked.last.emit(Hls.Events.FRAG_BUFFERED)
  expect(play).toHaveBeenCalledOnce()
  stop.abort()
})

it('a recording without the sound of its stream is no picture for a break', () => {
  mocked.silent = true
  const start = (codecs: string) => {
    const stop = new AbortController()
    const video = media()
    const show = vi.fn(() => true)
    const fail = vi.fn()
    startRecording(video, { type: 'hls', url: recordingRoot + '42.m3u8' }, vi.fn(), stop.signal,
      { channel: 'lake', main: media(), stream: { live: true, metrics: () => ({ codecs }), window: () => undefined }, show, fail })
    for (let i = 0; i < 2; i++) {
      video.currentTime++
      video.dispatchEvent(new Event('timeupdate'))
    }
    stop.abort()
    return [show.mock.calls, fail.mock.calls]
  }
  expect(start('avc1.64002a, mp4a.40.2')).toEqual([[], [['Missing sound']]])
  expect(start('avc1.64002a')).toEqual([[[false]], []])
})

it('protects a short continuous preview buffer without chasing each refill or changing user speed', () => {
  const { main, preview, advance, stream, stop } = setup()
  const speed = (rate: number) => {
    main.playbackRate = rate
    main.dispatchEvent(new Event('ratechange'))
    return preview.playbackRate
  }
  expect(speed(1.05)).toBe(1.05)
  let ahead = 1.2
  Object.assign(preview, { buffered: {
    length: 2, start: (i: number) => i ? 40 : 0, end: (i: number) => i ? 60 : preview.currentTime + ahead,
  } })
  advance(200)
  expect(preview.playbackRate).toBe(1)
  expect(stream.previewLow).toBe(true)
  ahead = 2.3
  advance(200, 0)
  expect(preview.playbackRate).toBe(1)
  expect(speed(1.5)).toBe(1.5)
  expect(speed(1.05)).toBe(1)
  ahead = 3.2
  advance(200)
  expect(preview.playbackRate).toBe(1.05)
  ahead = 0.8
  advance(200)
  expect(stream.previewLow).toBe(true)
  stop.abort()
  expect(stream.previewLow).toBeUndefined()
})

it('keeps an independently controlled main clock in range while the preview buffer is short', () => {
  const { main, preview, advance, stream, stop } = setup(0.27)
  main.playbackRate = 1.05
  main.dispatchEvent(new Event('ratechange'))
  Object.assign(preview, { buffered: { length: 1, start: () => 0, end: () => preview.currentTime + 1 } })
  advance(100)
  expect(preview.playbackRate).toBe(1.05)
  advance(100, 0)
  expect(stream.previewLow).toBe(true)
  expect(main.currentTime - preview.currentTime).toBeCloseTo(0.37)
  expect(preview.playbackRate).toBe(1.05)
  stop.abort()
})

it('re-engages buffer hold after recovery even if difference stayed slightly behind', () => {
  const { main, preview, advance, stream, stop } = setup()
  main.playbackRate = 1.05
  main.dispatchEvent(new Event('ratechange'))
  let ahead = 1.5
  Object.assign(preview, { buffered: { length: 1, start: () => 0, end: () => preview.currentTime + ahead } })
  advance(200)
  expect(preview.playbackRate).toBe(1)
  expect(stream.previewLow).toBe(true)
  // Drift behind slightly while holding so difference lands around -0.18s.
  ahead = 3.2
  advance(1800, 1620, 1800)
  expect(stream.previewLow).toBe(false)
  expect(preview.playbackRate).toBe(1.05)
  // Next cycle drops back under 2s while difference is still -0.18s.
  ahead = 1.6
  advance(200)
  expect(stream.previewLow).toBe(true)
  expect(preview.playbackRate).toBe(1)
  stop.abort()
})

it('holds catch-up when buffer is critically low until nearing drift limit', () => {
  const { main, preview, advance, stream, stop } = setup()
  let ahead = 0.6
  Object.assign(preview, { buffered: { length: 1, start: () => 0, end: () => preview.currentTime + ahead } })
  advance(350, 0, 350)
  main.playbackRate = 1.05
  main.dispatchEvent(new Event('ratechange'))
  advance(100)
  expect(stream.previewLow).toBe(true)
  expect(preview.playbackRate).toBe(1)
  // Once behind past -0.75s, resume catch-up to avoid hitting the drift limit.
  advance(450, 0, 450)
  expect(preview.playbackRate).toBe(1.05)
  stop.abort()
})

it('initializes preview buffer hold immediately at handoff before next timeupdate', () => {
  let now = 100
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const stop = new AbortController()
  const media = () => Object.assign(new EventTarget(), {
    muted: true, volume: 0.6, currentTime: 10, playbackRate: 1, paused: false, readyState: 4, seeking: false,
    played: { length: 1 }, videoWidth: 320, videoHeight: 180,
    buffered: { length: 1, start: () => 0, end: () => 11.2 }, getVideoPlaybackQuality: () => ({ totalVideoFrames: 24 }),
  }) as unknown as HTMLVideoElement
  const main = media()
  const preview = media()
  const show = vi.fn(() => {
    main.playbackRate = 1.05
    main.dispatchEvent(new Event('ratechange'))
    return true
  })
  const fail = vi.fn()
  const stream: StreamControls = {
    live: true, window: () => ({ start: 0, end: 60 }),
    get broadcast() { return { kind: 'break' as const, time: main.currentTime, segment: '1' } },
  }
  startPreview(preview, { type: 'hls', url: liveRoot + 'lake.m3u8' }, vi.fn(), stop.signal,
    { channel: 'lake', main, stream, show, fail })
  now += 100; main.currentTime += 0.1; preview.currentTime += 0.1; preview.dispatchEvent(new Event('timeupdate'))
  now += 100; main.currentTime += 0.1; preview.currentTime += 0.1; preview.dispatchEvent(new Event('timeupdate'))
  expect(show).toHaveBeenCalledTimes(1)
  expect(stream.previewLow).toBe(true)
  expect(preview.playbackRate).toBe(1)
  stop.abort()
})

it('waits for more buffer before catching up a measured audio delay', () => {
  const { preview, advance, unmute, fail, stop } = setup()
  let ahead = 1.95
  Object.assign(preview, { buffered: { length: 1, start: () => 0, end: () => preview.currentTime + ahead } })
  unmute()
  advance(1900, 0)
  expect(preview.playbackRate).toBe(1)
  ahead = 3.1
  advance(200)
  expect(preview.playbackRate).toBe(1.05)
  expect(fail).not.toHaveBeenCalled()
  stop.abort()
})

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
