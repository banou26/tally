import { afterEach, expect, it, vi } from 'vite-plus/test'
import { attachMediaSession } from '../../../src/player/media-session'
import type { StreamControls } from '../../../src/player/engine'

const makeRanges = (start: number, end: number): TimeRanges => ({
  length: 1,
  start: () => start,
  end: () => end,
})

const makeVideo = (initialTime = 30, duration = 120) => {
  const listeners = new Map<string, Set<() => void>>()
  const video = {
    currentTime: initialTime,
    duration,
    paused: false,
    ended: false,
    readyState: 4,
    error: null,
    seekable: makeRanges(0, duration),
    buffered: makeRanges(0, duration),
    play: vi.fn(async () => {
      video.paused = false
      for (const fn of listeners.get('play') ?? []) fn()
    }),
    pause: vi.fn(() => {
      video.paused = true
      for (const fn of listeners.get('pause') ?? []) fn()
    }),
    addEventListener: (name: string, fn: () => void) => {
      const set = listeners.get(name) ?? new Set()
      set.add(fn)
      listeners.set(name, set)
    },
    removeEventListener: (name: string, fn: () => void) => {
      listeners.get(name)?.delete(fn)
    },
    emit: (name: string) => {
      for (const fn of listeners.get(name) ?? []) fn()
    },
  }
  return video
}

const makeMediaSession = () => {
  const handlers = new Map<string, MediaSessionActionHandler | null>()
  const session = {
    metadata: null as unknown,
    playbackState: 'none' as MediaSessionPlaybackState,
    setActionHandler: vi.fn((action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      handlers.set(action, handler)
    }),
  }
  return { session, handlers }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('populates metadata with safe artwork, syncs playback state, and cleans up handlers', async () => {
  const { session, handlers } = makeMediaSession()
  vi.stubGlobal('navigator', { mediaSession: session })
  vi.stubGlobal('MediaMetadata', class MockMetadata {
    constructor(readonly data: MediaMetadataInit) { Object.assign(this, data) }
  })

  const video = makeVideo(40, 100)
  const stream: StreamControls = { live: false, window: () => ({ start: 0, end: 100 }) }
  const stop = attachMediaSession(video as unknown as HTMLVideoElement, stream, {
    title: 'Watercolor session',
    artist: 'Studio',
    album: 'Art',
    artwork: 'https://static-cdn.jtvnw.net/avatar.jpg',
  })

  expect(session.metadata).toMatchObject({
    title: 'Watercolor session',
    artist: 'Studio',
    album: 'Art',
    artwork: [{ src: 'https://static-cdn.jtvnw.net/avatar.jpg' }],
  })
  expect(session.playbackState).toBe('playing')

  handlers.get('pause')?.({ action: 'pause' })
  expect(video.pause).toHaveBeenCalledTimes(1)
  expect(session.playbackState).toBe('paused')

  await handlers.get('play')?.({ action: 'play' })
  expect(video.play).toHaveBeenCalledTimes(1)
  expect(session.playbackState).toBe('playing')

  handlers.get('seekbackward')?.({ action: 'seekbackward', seekOffset: 10 })
  expect(video.currentTime).toBe(30)
  handlers.get('seekforward')?.({ action: 'seekforward', seekOffset: 15 })
  expect(video.currentTime).toBe(45)
  handlers.get('seekto')?.({ action: 'seekto', seekTime: 85 })
  expect(video.currentTime).toBe(85)

  video.ended = true
  video.emit('ended')
  expect(session.playbackState).toBe('none')

  stop()
  expect(session.metadata).toBeNull()
  expect(session.playbackState).toBe('none')
  expect(handlers.get('play')).toBeNull()
  expect(handlers.get('seekto')).toBeNull()
})

it('clears metadata for direct URLs, drops unsafe artwork URLs, and omits seekto on live streams', () => {
  const { session, handlers } = makeMediaSession()
  vi.stubGlobal('navigator', { mediaSession: session })
  vi.stubGlobal('MediaMetadata', class MockMetadata {
    constructor(readonly data: MediaMetadataInit) { Object.assign(this, data) }
  })

  const video = makeVideo(20, 60)
  const liveStream: StreamControls = { live: true, window: () => ({ start: 5, end: 30 }) }
  const stop = attachMediaSession(video as unknown as HTMLVideoElement, liveStream, {
    title: 'Live sketch',
    artist: 'Studio',
    artwork: 'https://private.test/avatar.jpg',
  })
  expect(session.metadata).toMatchObject({ title: 'Live sketch', artist: 'Studio', album: 'Twitch' })
  expect((session.metadata as { artwork?: unknown }).artwork).toBeUndefined()
  expect(handlers.get('seekto')).toBeNull()

  stop()
  attachMediaSession(video as unknown as HTMLVideoElement, liveStream, undefined)
  expect(session.metadata).toBeNull()
  expect(session.playbackState).toBe('none')
})
