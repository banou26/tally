import Hls from 'hls.js'
import workerPath from 'hls.js/dist/hls.worker.js?url'
import { streamLoader } from './loader'
import { sourceRequest, type Source } from './source'
import { liveRoot } from './twitch'
import { LiveHls } from './live-hls'
import type { MediaFetch } from './request'

/** The simultaneous picture never owns audio, watch history, controls or automatic recovery. */
export const startPreview = (
  video: HTMLVideoElement, source: Source, send: MediaFetch, signal: AbortSignal, show: () => void, fail: () => void,
) => {
  signal.throwIfAborted()
  if (!source.url.startsWith(liveRoot) || source.type !== 'hls') return fail()
  video.muted = true
  video.defaultMuted = true
  video.disablePictureInPicture = true
  const hls = new LiveHls({
    loader: streamLoader(sourceRequest(send, source)), workerPath,
    autoStartLoad: false, lowLatencyMode: true, liveDurationInfinity: true,
    backBufferLength: 0, maxBufferLength: 6, maxMaxBufferLength: 10, maxBufferSize: 2 * 1024 * 1024,
  })
  signal.addEventListener('abort', () => hls.destroy(), { once: true })
  hls.once(Hls.Events.MANIFEST_PARSED, () => {
    if (signal.aborted) return
    // Drop larger renditions before loading, including for recovery after a failed segment.
    const levels = hls.levels
    const best = levels.filter(l => l.height > 0 && l.height <= 360 && l.width > 0 && l.width <= 640)
      .sort((a, b) => b.height - a.height || a.bitrate - b.bitrate)[0]
    if (!best) return fail()
    for (let i = levels.length - 1; i >= 0; i--) {
      if (levels[i] !== best) hls.removeLevel(i)
    }
    hls.startLevel = 0
    hls.startLoad(-1)
  })
  hls.on(Hls.Events.LEVEL_UPDATED, (_, { details }) => {
    if (!details.live) fail()
  })
  let live = false
  const reveal = () => {
    if (signal.aborted || !live || video.paused || video.readyState < 2 || !video.videoWidth) return
    if (video.videoHeight > 360 || video.videoWidth > 640 || !video.muted) return fail()
    show()
  }
  hls.on(Hls.Events.FRAG_CHANGED, (_, { frag }) => {
    if (frag.title?.trim().toLowerCase() !== 'live') return fail()
    live = true
    reveal()
  })
  hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) fail() })
  for (const name of ['playing', 'resize', 'volumechange']) video.addEventListener(name, reveal, { signal })
  for (const name of ['ended', 'error']) video.addEventListener(name, fail, { signal })
  video.addEventListener('loadedmetadata', () => { void video.play().catch(fail) }, { signal, once: true })
  hls.attachMedia(video)
  hls.loadSource(source.url)
}
