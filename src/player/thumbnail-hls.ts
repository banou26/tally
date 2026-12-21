import Hls, { type LevelDetails } from 'hls.js'
import workerPath from 'hls.js/dist/hls.worker.js?url'
import { pictureLevels } from './breaks'
import { LiveHls } from './live-hls'
import { streamLoader } from './loader'
import { MediaError, type MediaFetch } from './request'
import { sourceRequest, type Source } from './source'

/** A resolution alone cannot identify a live picture. Check the whole playable
 * window on every refresh, before the stream controller schedules its fragments. */
const liveThumbnail = (details: Pick<LevelDetails, 'live' | 'fragments' | 'dateRanges'>) =>
  details.live && details.fragments.length > 0 &&
  details.fragments.every(part => part && !part.gap && part.title?.trim().toLowerCase() === 'live') &&
  !Object.values(details.dateRanges).some(range => range?.class === 'twitch-stitched-ad')

/** Pick the least expensive size that fills the card at up to double density.
 * Never fetch an HD, audio-only or unknown-size rendition to fill a small tile. */
export const recordingLevels = <T extends { width: number, height: number, bitrate: number }>(
  levels: readonly T[], width: number, height: number, density: number,
) => {
  const scale = Math.min(2, Math.max(1, density))
  const covers = (level: T) => level.width >= width * scale && level.height >= height * scale
  return levels.filter(level => level.width > 0 && level.height > 0 &&
    Math.max(level.width, level.height) <= 854 && Math.min(level.width, level.height) <= 480)
    .sort((a, b) => Number(covers(b)) - Number(covers(a)) ||
      (covers(a) ? 1 : -1) * (a.width * a.height - b.width * b.height) || a.bitrate - b.bitrate)
}

/** A thumbnail has no watch history, account playlist or automatic quality upgrades.
 * Use only the small video levels from its own public playback decision. */
export const startThumbnail = (
  video: HTMLVideoElement, source: Source, send: MediaFetch, signal: AbortSignal, fail: () => void, recordingAt?: number,
) => {
  signal.throwIfAborted()
  if (!Hls.isSupported() || source.type !== 'hls') return fail()
  const request = sourceRequest(send, source)
  const read: typeof request = async (address, stop, range) => {
    try { return await request(address, stop, range) } catch (error) {
      // The default HLS network handler can start a different quality before
      // notifying the UI. Only a missing playlist warrants another selection.
      if (!stop.aborted && !signal.aborted) {
        const missing = error instanceof MediaError && (error.status === 404 || error.status === 410)
        if (missing && selected >= 0 && hls.levels[selected]?.uri === address) retryLevel()
        else {
          hls.stopLoad()
          fail()
        }
      }
      throw error
    }
  }
  const hls = new LiveHls({
    loader: streamLoader(read), workerPath,
    autoStartLoad: false, lowLatencyMode: false, liveDurationInfinity: recordingAt == null,
    backBufferLength: 0, maxBufferLength: 6, maxMaxBufferLength: 10, maxBufferSize: 2 * 1024 * 1024,
  })
  signal.addEventListener('abort', () => hls.destroy(), { once: true })
  let remaining: number[] = []
  let selected = -1
  let started = false
  const next = () => {
    if (signal.aborted) return
    const level = remaining.shift()
    if (level === undefined) return fail()
    selected = level
    hls.loadLevel = level
    hls.startLevel = level
    hls.startLoad(recordingAt ?? -1)
  }
  const retryLevel = () => {
    // Stop before hls.js ticks. Leave the current callback before trying
    // the next quality, and never cycle back during a hover.
    selected = -1
    hls.stopLoad()
    queueMicrotask(next)
  }
  hls.once(Hls.Events.MANIFEST_PARSED, () => {
    const choices = recordingAt == null ? pictureLevels(hls.levels)
      : recordingLevels(hls.levels, video.clientWidth, video.clientHeight, window.devicePixelRatio)
    if (!choices.length) return fail()
    for (let i = hls.levels.length - 1; i >= 0; i--) {
      if (!choices.includes(hls.levels[i]!)) hls.removeLevel(i)
    }
    remaining = choices.map(level => hls.levels.indexOf(level))
    next()
  })
  hls.on(Hls.Events.LEVEL_UPDATED, (_, { details, level }) => {
    if (signal.aborted) return
    if (level !== selected) {
      hls.stopLoad()
      return fail()
    }
    // A recording has an independent VOD grant and normally has no live labels.
    if (recordingAt == null && !liveThumbnail(details)) return retryLevel()
    if (started) return
    started = true
    void video.play().catch(fail)
  })
  hls.on(Hls.Events.ERROR, (_, data) => {
    if (!signal.aborted && (data.fatal || data.type === Hls.ErrorTypes.NETWORK_ERROR)) fail()
  })
  hls.attachMedia(video)
  hls.loadSource(source.url)
}
