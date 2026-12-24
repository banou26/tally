import type { MediaFetch } from './request'
import type { Source } from './source'
import type { ProgramClock } from './program'
import type { BreakReport } from './breaks'
import type { ViewerPlayback } from './subscriber'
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
export type PlaybackFailure = 'offline' | 'refused' | 'recording-denied' | 'subscriber-timeline' | { stalledAt: string }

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
  /** The fragment at the playhead. At the exhausted edge there is no new broadcast time to compare. */
  readonly broadcast?: {
    kind: 'live' | 'break' | 'edge' | 'unknown', segment: string, time?: number, upcoming?: boolean, pendingEdge?: number
  }
  breakReport?: BreakReport
  /** A presenting live feed with little media left must be able to hold automatic catch-up. */
  previewLow?: boolean
  pictureRetryAt?: number
  /** The playing and the newest moment, in seconds since the broadcast began. Its recording counts from the same start. */
  readonly elapsed?: { now: number, end: number }
  program?: ProgramClock
  window: () => { start: number, end: number } | undefined
  onChange?: (refresh: () => void) => () => void
  settings?: () => TrackSetting[]
  readonly lowLatency?: boolean
  setLowLatency?: (enabled: boolean) => void
  metrics?: () => StreamMetrics
}

/** Pick the best matching rendition for a preferred height, falling back to the highest rendition at or below it. */
export const preferredLevelIndex = (levels: readonly { height?: number, bitrate?: number }[], preferredHeight?: number): number => {
  if (!preferredHeight || levels.length <= 1) return -1
  let exactIndex = -1
  let exactBitrate = -1
  let fallbackIndex = -1
  let fallbackHeight = -1
  let fallbackBitrate = -1
  for (let i = 0; i < levels.length; i++) {
    const height = levels[i]?.height ?? 0
    const bitrate = levels[i]?.bitrate ?? 0
    if (!height) continue
    if (height === preferredHeight && bitrate >= exactBitrate) {
      exactIndex = i
      exactBitrate = bitrate
    } else if (height <= preferredHeight && (height > fallbackHeight || (height === fallbackHeight && bitrate >= fallbackBitrate))) {
      fallbackIndex = i
      fallbackHeight = height
      fallbackBitrate = bitrate
    }
  }
  return exactIndex >= 0 ? exactIndex : fallbackIndex
}

/** No browser asks again for a part of the page that failed to load once, as after a new release. Only a reload helps then. */
export let incomplete = false
export const needed = <T>(part: Promise<T>) => part.catch((error: unknown) => {
  incomplete = true
  throw error
})

// One function per decoder. In a single condition the bundler joins both imports, and a clip fetches the HLS files too.
const decoders = { mp4: () => needed(import('./mp4')), hls: () => needed(import('./hls')) }

/** Load the decoder while Twitch answers, so neither waits for the other. A failure is reported once playback starts. */
export const prepareDecoder = (type: Source['type']) => {
  void decoders[type]().catch(() => {})
}

/** Only a temporary blob or MediaSource reaches the video element. The caller owns cancellation. */
export const startPlayback = async (
  video: HTMLVideoElement, source: Source, send: MediaFetch, position: number, signal: AbortSignal,
  ready: (stream: StreamControls) => void, fail: (reason?: PlaybackFailure) => void, stalledAt?: string, lowLatency = true,
  preferredQuality?: number, onQuality?: (height?: number) => void, viewer?: ViewerPlayback,
) => {
  signal.throwIfAborted()
  const request = sourceRequest(send, source)
  if (source.type === 'hls') {
    const { startHls } = await decoders.hls()
    signal.throwIfAborted()
    startHls(video, source.url, request, position, signal, ready, fail, stalledAt, lowLatency, preferredQuality, onQuality, viewer)
    return
  }
  const { attachMp4 } = await decoders.mp4()
  signal.throwIfAborted()
  video.addEventListener('loadedmetadata', () => {
    ready({ live: false, window: () => undefined })
  }, { once: true, signal })
  await attachMp4(video, source.url, request, position, signal, fail)
}
