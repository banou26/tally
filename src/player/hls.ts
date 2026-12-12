import Hls from 'hls.js'
import workerPath from 'hls.js/dist/hls.worker.js?url'
import type { StreamControls, TrackSetting } from './engine'
import type { mediaRequest } from './request'
import { streamLoader } from './loader'
import { resumeTarget } from '../replay'

// Audio and subtitle groups can change when switching rendition.
const settings = (hls: Hls) => {
  const tracks: TrackSetting[] = []
  if (hls.levels.length > 1) {
    const names = hls.levels.map(level => {
      if (!level.height) return Math.round(level.bitrate / 1000) + ' kbps'
      return level.height + 'p' + (level.frameRate >= 48 ? Math.round(level.frameRate) : '')
    })
    const current = names[hls.currentLevel]
    tracks.push({
      label: 'Quality', names, defaultName: current ? 'Auto (' + current + ')' : 'Auto',
      selected: hls.manualLevel, choose: index => { hls.nextLevel = index },
    })
  }
  if (hls.audioTracks.length > 1) tracks.push({
    label: 'Audio track', names: hls.audioTracks.map(t => t.name || t.lang || 'Audio'),
    selected: hls.audioTrack, choose: index => { hls.audioTrack = index },
  })
  return tracks
}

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
  // Keep live playlists current while paused. Only a seek or Play needs more media.
  const buffer = () => {
    if (video.paused && !video.seeking && video.readyState >= 2) hls.pauseBuffering()
    else hls.resumeBuffering()
  }
  for (const event of ['play', 'pause', 'seeking', 'seeked', 'loadeddata']) {
    video.addEventListener(event, buffer, { signal })
  }
  // hls.js schedules the next segment before the browser emits seeked.
  hls.on(Hls.Events.BUFFER_APPENDED, () => {
    if (!video.paused || !video.seeking) return
    const spans = video.buffered
    for (let i = 0; i < spans.length; i++) {
      if (spans.start(i) <= video.currentTime && spans.end(i) >= video.currentTime + 0.2) hls.pauseBuffering()
    }
  })
  hls.on(Hls.Events.ERROR, (_, data) => {
    if (data.fatal && !signal.aborted) fail()
  })
  hls.once(Hls.Events.LEVEL_UPDATED, (_, { details }) => {
    if (signal.aborted) return
    const startedLive = details.live
    // MediaSource's seekable range can include EXT-X-GAP. Keep the final contiguous run only.
    const lastGap = () => startedLive ? hls.latestLevelDetails?.fragments.findLast(fragment => fragment?.gap) : undefined
    let gap = lastGap()
    const stream: StreamControls = {
      get live() { return hls.latestLevelDetails?.live ?? startedLive },
      window: () => {
        const level = hls.latestLevelDetails
        if (!level) return
        const start = Math.max(level.fragmentStart, gap?.end ?? 0)
        // A rolling broadcast's final playlist can still start well past zero.
        if (!level.live) return startedLive ? { start, end: level.edge } : undefined
        const end = hls.liveSyncPosition ?? level.edge - level.targetduration
        return { start, end: Math.min(end, level.edge) }
      },
      onChange: refresh => {
        const update = () => {
          gap = lastGap()
          refresh()
        }
        const events = [Hls.Events.LEVEL_SWITCHED, Hls.Events.AUDIO_TRACK_SWITCHED, Hls.Events.SUBTITLE_TRACK_SWITCH,
          Hls.Events.SUBTITLE_TRACKS_UPDATED, Hls.Events.AUDIO_TRACKS_UPDATED]
        hls.on(Hls.Events.LEVEL_UPDATED, update)
        for (const event of events) hls.on(event, refresh)
        return () => {
          hls.off(Hls.Events.LEVEL_UPDATED, update)
          for (const event of events) hls.off(event, refresh)
        }
      },
      settings: () => settings(hls),
    }
    if (startedLive) video.addEventListener('play', () => {
      if (!hls.hasEnoughToStart) return
      const position = resumeTarget(video, stream.window())
      if (position !== undefined) video.currentTime = position
    }, { signal })
    ready(stream)
  })
  hls.attachMedia(video)
  hls.loadSource(url)
}
