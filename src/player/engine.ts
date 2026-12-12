import type { MediaFetch } from './request'
import type { Source } from './source'
import type { ProgramClock } from './program'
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

/** Controls that require the media engine rather than the video element. */
export type StreamControls = {
  readonly live: boolean
  program?: ProgramClock
  window: () => { start: number, end: number } | undefined
  onChange?: (refresh: () => void) => () => void
  settings?: () => TrackSetting[]
}

/** Only a temporary blob or MediaSource reaches the video element. The caller owns cancellation. */
export const startPlayback = async (
  video: HTMLVideoElement, source: Source, send: MediaFetch, position: number, signal: AbortSignal,
  ready: (stream: StreamControls) => void, fail: (reason?: PlaybackFailure) => void, stalledAt?: string,
) => {
  signal.throwIfAborted()
  const request = sourceRequest(send, source)
  if (source.type === 'hls') {
    const { startHls } = await import('./hls')
    signal.throwIfAborted()
    startHls(video, source.url, request, position, signal, ready, fail, stalledAt)
    return
  }
  const { attachMp4 } = await import('./mp4')
  signal.throwIfAborted()
  video.addEventListener('loadedmetadata', () => {
    ready({ live: false, window: () => undefined })
  }, { once: true, signal })
  await attachMp4(video, source.url, request, position, signal, fail)
}
