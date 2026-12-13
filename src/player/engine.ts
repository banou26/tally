import type { MediaFetch } from './request'
import type { Source } from './source'
import type { ProgramClock } from './program'
import type { BreakReport } from './breaks'
import { sourceRequest } from './source'

/** Choices currently provided by the active playlist. A default option, when present, has value -1. */
export type TrackSetting = {
  label: 'Quality' | 'Audio track' | 'Captions'
  names: string[]
  defaultName?: string
  selected: number
  choose: (index: number) => void
}

/** A live playlist can stop advancing even while every network request succeeds. */
export type PlaybackFailure = 'offline' | { stalledAt: string }

/** Optional engine measurements in seconds and bits per second. No media addresses cross this boundary. */
export type StreamMetrics = {
  latency?: number
  targetLatency?: number
  bitrate?: number
  download?: number
  codecs?: string
  fps?: number
}

/** Controls that require the media engine rather than the video element. */
export type StreamControls = {
  readonly live: boolean
  readonly broadcast?: { kind: 'live' | 'break' | 'unknown', update: string, time?: number }
  breakReport?: BreakReport
  pictureRetryAt?: number
  program?: ProgramClock
  window: () => { start: number, end: number } | undefined
  onChange?: (refresh: () => void) => () => void
  settings?: () => TrackSetting[]
  readonly lowLatency?: boolean
  setLowLatency?: (enabled: boolean) => void
  metrics?: () => StreamMetrics
}

/** Only a temporary blob or MediaSource reaches the video element. The caller owns cancellation. */
export const startPlayback = async (
  video: HTMLVideoElement, source: Source, send: MediaFetch, position: number, signal: AbortSignal,
  ready: (stream: StreamControls) => void, fail: (reason?: PlaybackFailure) => void, stalledAt?: string, lowLatency = true,
) => {
  signal.throwIfAborted()
  const request = sourceRequest(send, source)
  if (source.type === 'hls') {
    const { startHls } = await import('./hls')
    signal.throwIfAborted()
    startHls(video, source.url, request, position, signal, ready, fail, stalledAt, lowLatency)
    return
  }
  const { attachMp4 } = await import('./mp4')
  signal.throwIfAborted()
  video.addEventListener('loadedmetadata', () => {
    ready({ live: false, window: () => undefined })
  }, { once: true, signal })
  await attachMp4(video, source.url, request, position, signal, fail)
}
