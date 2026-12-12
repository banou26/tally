import Hls from 'hls.js'
import workerPath from 'hls.js/dist/hls.worker.js?url'
import type { StreamControls } from './engine'
import type { mediaRequest } from './request'
import { streamLoader } from './loader'

/** Start HLS through FKN, including secondary playlists, initialization data and fragments. */
export const startHls = (
  video: HTMLVideoElement, url: string, request: ReturnType<typeof mediaRequest>, position: number, signal: AbortSignal,
  ready: (stream: StreamControls) => void, fail: () => void,
) => {
  if (!Hls.isSupported()) throw Error('MediaSource unavailable.')
  const hls = new Hls({
    loader: streamLoader(request),
    workerPath,
    enableWorker: true,
    lowLatencyMode: true,
    liveDurationInfinity: true,
    capLevelToPlayerSize: true,
    startPosition: position || -1,
    maxBufferLength: 18,
    maxMaxBufferLength: 32,
    maxBufferSize: 24 * 1024 * 1024,
    backBufferLength: 60,
  })
  signal.addEventListener('abort', () => hls.destroy(), { once: true })
  hls.on(Hls.Events.ERROR, (_, data) => {
    if (data.fatal && !signal.aborted) fail()
  })
  hls.once(Hls.Events.LEVEL_LOADED, (_, { details }) => {
    if (signal.aborted) return
    ready({
      live: details.live,
      window: () => {
        const level = hls.latestLevelDetails
        if (!level?.live) return
        const end = hls.liveSyncPosition ?? level.edge - level.targetduration
        return { start: level.fragmentStart, end: Math.min(end, level.edge) }
      },
      levels: hls.levels.map(level => level.height ? level.height + 'p' : Math.round(level.bitrate / 1000) + ' kbps'),
      quality: index => { hls.nextLevel = index },
    })
  })
  hls.attachMedia(video)
  hls.loadSource(url)
}
