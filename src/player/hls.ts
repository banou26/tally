import Hls, { CapLevelController, type Bufferable, type BufferInfo, type Fragment, type LevelDetails, type PlaylistLevelType } from 'hls.js'
import workerPath from 'hls.js/dist/hls.worker.js?url'
import type { PlaybackFailure, StreamControls, TrackSetting } from './engine'
import { preferredLevelIndex } from './engine'
import { MediaError, refused, type mediaRequest } from './request'
import { streamLoader } from './loader'
import { LIVE_EDGE_MARGIN_SEC, retainedStart, resumeTarget, seekWindow, smallHole, wentBack } from '../replay'
import { programClock } from './program'
import { bufferLimits, liveHistory, shareBuffer } from './history'
import { liveRoot, recordingRoot } from './twitch'
import { breakAhead, breakRange, keepBreakChoice, pendingLiveEdge, refillingAtEdge } from './breaks'
import { bufferCodecs, LiveHls } from './live-hls'
import { viewerLevels } from './viewer-levels'
import type { ViewerPlayback } from './subscriber'

// hls.js can move a paused, short buffer on each playlist update. Keep the sync point available
// to Go live while suspending automatic jumps with the rest of media buffering.
class PausableHls extends LiveHls {
  get liveTarget() { return super.liveSyncPosition }
  override get liveSyncPosition() {
    const video = this.media
    if (video?.paused && !this.bufferingEnabled) return null
    const level = this.latestLevelDetails
    if (video && level?.live && video.currentTime < level.fragmentStart &&
      retainedStart(video, level.fragmentStart) !== undefined) return null
    return this.liveTarget
  }
}

// hls.js reads nothing behind a hole until the playhead has passed it. For a viewer further back
// the rest has left the playlist by then, and hls.js moves them to the live point.
class SteadyReader extends Hls.DefaultConfig.streamController {
  protected override getFwdBufferInfoAtPos(media: Bufferable | null, position: number, type: PlaylistLevelType, hole: number) {
    return super.getFwdBufferInfoAtPos(media, position, type, hole && smallHole)
  }
  // hls.js looks for the end of a stream from the start of that span, and takes a hole that has passed for one to come.
  protected override _streamEnded(buffer: BufferInfo, details: LevelDetails) {
    const start = buffer.buffered?.findLast(range => range.start <= (this.media?.currentTime ?? 0))?.start ?? buffer.start
    return super._streamEnded({ ...buffer, start }, details)
  }
}

// Audio and subtitle groups can change when switching rendition.
const settings = (hls: Hls, onQuality?: (height?: number) => void) => {
  const tracks: TrackSetting[] = []
  if (hls.levels.length > 1) {
    const names = hls.levels.map(level => {
      if (level.attrs?.VIDEO === 'audio_only') return 'Audio only'
      if (!level.height) return level.attrs?.VIDEO === 'chunked' ? 'Source' : Math.round(level.bitrate / 1000) + ' kbps'
      return level.height + 'p' + (level.frameRate >= 48 ? Math.round(level.frameRate) : '')
    })
    const current = names[hls.currentLevel]
    tracks.push({
      label: 'Quality', names, defaultName: current ? 'Auto (' + current + ')' : 'Auto',
      selected: hls.manualLevel,
      choose: index => {
        hls.nextLevel = index
        const height = index < 0 ? undefined : hls.levels[index]?.height
        onQuality?.(height && height > 0 ? height : undefined)
      },
    })
  }
  if (hls.audioTracks.length > 1) tracks.push({
    label: 'Audio track', names: hls.audioTracks.map(t => t.name || t.lang || 'Audio'),
    selected: hls.audioTrack, choose: index => { hls.audioTrack = index },
  })
  return tracks
}

// Playlist-local times move when MediaSource is recreated. Compare the publisher's sequence instead.
const lastMedia = (details: LevelDetails) =>
  [details.endSN, details.lastPartSn, details.lastPartIndex, details.fragments.at(-1)?.programDateTime].join('/')

/** Start HLS through FKN, including secondary playlists, initialization data and fragments. */
export const startHls = (
  video: HTMLVideoElement, url: string, request: ReturnType<typeof mediaRequest>, position: number, signal: AbortSignal,
  ready: (stream: StreamControls) => void, fail: (reason?: PlaybackFailure) => void, stalledAt?: string, lowLatency = true,
  preferredQuality?: number, onQuality?: (height?: number) => void, playback?: ViewerPlayback,
) => {
  if (!Hls.isSupported()) throw Error('MediaSource unavailable.')
  const viewer = playback && url.startsWith(liveRoot) ? viewerLevels(request, playback) : undefined
  // A fresh decoder can use Twitch's entire approved master, even when its qualities differ from the public feed.
  const member = viewer && playback?.current
  const read: typeof request = member ? async (address, stop, range) => {
    member.signal.throwIfAborted()
    if (address === url) return { url, response: new Response(member.master) }
    try {
      return await request(address, stop, range)
    } catch (error) {
      // A refusal retires this feed. Network interruptions still retry on the subscriber timeline.
      if (!stop.aborted && playback?.current === member && error instanceof MediaError && !error.temporary) {
        playback.update(undefined)
      }
      throw error
    }
  } : viewer?.read ?? request
  const hls = new PausableHls({
    loader: streamLoader(read),
    workerPath,
    enableWorker: true,
    lowLatencyMode: lowLatency,
    // A stall should not permanently move the point we are trying to catch up to.
    liveSyncOnStallIncrease: 0,
    liveDurationInfinity: true,
    capLevelToPlayerSize: true,
    streamController: SteadyReader,
    // Keep Auto sized to the watch surface during a break. The inset would otherwise
    // prime the next full-size live segments at thumbnail resolution.
    capLevelController: class extends CapLevelController {
      override getDimensions() {
        const surface = video.parentElement
        return surface?.classList.contains('player') ? surface.getBoundingClientRect() : super.getDimensions()
      }
    },
    // A recording in progress can lack ENDLIST. Its zero is the first frame, never the live sync point.
    startPosition: url.startsWith(recordingRoot) ? position : position || -1,
    ...bufferLimits,
    maxBufferSize: 24 * 1024 * 1024,
  })
  signal.addEventListener('abort', () => hls.destroy(), { once: true })
  if (member && playback) {
    // No public URLs are left in this decoder. Release its buffer on sign-out as well as on a new grant.
    playback.addEventListener('change', () => {
      if (playback.current !== member) fail('subscriber-timeline')
    }, { signal })
  } else if (viewer && playback) hls.once(Hls.Events.MANIFEST_PARSED, (_, { levels }) => {
    const select = () => {
      const offer = playback.current
      if (!offer || signal.aborted) return
      const current = hls.latestLevelDetails
      // A public break inserts its own files and discontinuity numbers at
      // sequence IDs occupied by live video on the subscriber timeline.
      // Merging them can strand HLS on buffered ads or fail every level.
      const separate = current?.live && current.fragments.some(part => part && breakRange(part, current.dateRanges))
      // A delayed startup can be well behind the advertised edge without
      // a rewind. Only defer for a pause or a return to video already seen.
      const behind = () => video.paused || wentBack(video) && (hls.liveTarget ?? 0) - video.currentTime > 6
      // A partial match would switch back to public video as soon as Auto picked an unmatched quality.
      if (!separate && viewer.use(levels, offer.master, offer.signal)) return
      if (video.played.length && behind()) {
        const deferred = new AbortController()
        const until = AbortSignal.any([deferred.signal, signal, offer.signal])
        const resume = () => {
          if (behind()) return
          deferred.abort()
          if (playback.current === offer) select()
        }
        for (const event of ['playing', 'timeupdate', 'seeked', 'waiting']) video.addEventListener(event, resume, { signal: until })
        return
      }
      fail('subscriber-timeline')
    }
    playback.addEventListener('change', select, { signal })
    select()
  })
  if (preferredQuality) {
    hls.once(Hls.Events.MANIFEST_PARSED, (_, data) => {
      if (signal.aborted) return
      const index = preferredLevelIndex(data.levels, preferredQuality)
      if (index >= 0) {
        hls.currentLevel = index
        hls.nextLevel = index
      }
    })
  }
  let playing: Fragment | undefined
  if (url.startsWith(liveRoot)) hls.on(Hls.Events.FRAG_CHANGED, (_, { frag }) => { playing = frag })
  let download: number | undefined
  let videoCodec: string | undefined
  let audioCodec: string | undefined
  hls.on(Hls.Events.FRAG_BUFFERED, (_, { frag, part }) => {
    if (frag.type !== 'main' || frag.sn === 'initSegment') return
    const { loaded, loading } = part?.stats ?? frag.stats
    const elapsed = loading.end - loading.start
    if (elapsed > 0 && loaded > 0) download = loaded * 8000 / elapsed
  })
  hls.on(Hls.Events.BUFFER_CODECS, (_, data) => {
    const tracks = bufferCodecs(data)
    if (tracks.video) videoCodec = tracks.video
    if (tracks.audio) audioCodec = tracks.audio
  })
  const balance = shareBuffer(hls.config)
  const history = liveHistory()
  const buffered = (time: number) => {
    const spans = video.buffered
    for (let i = 0; i < spans.length; i++) {
      if (spans.start(i) <= time && spans.end(i) >= time + 0.2) return true
    }
    return false
  }
  const buffer = () => {
    const sync = hls.liveTarget
    if (hls.hasEnoughToStart && sync != null && hls.latestLevelDetails?.live) balance(sync - video.currentTime)
    if (video.paused && ((!video.seeking && video.readyState >= 2) || buffered(video.currentTime))) hls.pauseBuffering()
    else hls.resumeBuffering()
  }
  for (const event of ['play', 'pause', 'seeking', 'seeked', 'loadeddata']) {
    video.addEventListener(event, buffer, { signal })
  }
  hls.on(Hls.Events.BUFFER_APPENDED, () => {
    // The decoder can clear seeking before dispatching seeked. hls.js
    // schedules another read in that gap unless we check the actual buffer.
    if (video.paused) buffer()
  })
  hls.on(Hls.Events.ERROR, (_, data) => {
    if (!data.fatal || signal.aborted) return
    const manifest = data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR
    if (manifest && url.startsWith(recordingRoot) && (data.response?.code === 401 || data.response?.code === 403)) {
      return fail('recording-denied')
    }
    if (manifest && url.startsWith(liveRoot) && data.response?.code === 404) return fail('offline')
    fail(manifest && refused(data.response?.code) ? 'refused' : undefined)
  })
  hls.once(Hls.Events.LEVEL_UPDATED, (_, { details }) => {
    if (signal.aborted) return
    const startedLive = details.live
    if (stalledAt && lastMedia(details) === stalledAt) {
      // Replaying the old tail would look like recovery. Wait until hls.js finishes this event to detach.
      queueMicrotask(() => { if (!signal.aborted) fail({ stalledAt }) })
      return
    }
    let waitingAt: number | undefined
    if (startedLive) hls.on(Hls.Events.LEVEL_UPDATED, (_, { details: next }) => {
      // The final fraction of a buffered segment may have no decodable frames left.
      // Require two stalled readings as well as a playlist that has repeatedly failed to advance.
      if (!next.live || next.misses < 5 || !hls.hasEnoughToStart || video.paused || video.seeking || video.ended || video.readyState >= 3) {
        waitingAt = undefined
        return
      }
      const time = video.currentTime
      if (time === waitingAt) queueMicrotask(() => {
        if (!signal.aborted && !video.paused && video.currentTime === time) fail({ stalledAt: lastMedia(next) })
      })
      waitingAt = time
    })
    // MediaSource can report a continuous span across an explicit EXT-X-GAP.
    let gap = startedLive ? details.fragments.findLast(fragment => fragment?.gap) : undefined
    if (startedLive) {
      history.update(details.fragments)
      hls.on(Hls.Events.LEVEL_UPDATED, (_, { details: next }) => {
        gap = next.fragments.findLast(fragment => fragment?.gap)
        history.update(next.live ? next.fragments : [])
        if (!next.live) balance(0)
      })
    }
    const playlist = () => {
      const level = hls.latestLevelDetails
      if (!level) return
      const start = Math.max(level.fragmentStart, gap?.end ?? 0)
      // A rolling broadcast's final playlist can still start well past zero.
      if (!level.live) return startedLive ? { start, end: level.edge } : undefined
      // A growing recording has no ENDLIST, but its newest segments are
      // seekable even when they lie beyond the live player's latency target.
      if (url.startsWith(recordingRoot)) return { start, end: level.edge }
      const end = hls.liveTarget ?? level.edge - level.targetduration
      return { start, end: Math.min(end, level.edge) }
    }
    // Twitch lists a commercial until its last segment leaves the playlist, half a minute after it was live.
    // A viewer further back than that still has it ahead of them.
    const breaks: Parameters<typeof breakRange>[1] = {}
    let activeBreak: ReturnType<typeof breakRange>
    // Twitch can add program dates on a later refresh. A chat timestamp can
    // become playable without replacing the video or changing its seek window.
    const clock = startedLive ? programClock(() => {
      const current = hls.latestLevelDetails
      return current?.live ? [...history.retired, ...current.fragments] : []
    }, () => seekWindow(video, true, stream.window()), () => hls.livePoint) : undefined
    const stream: StreamControls = {
      get live() { return hls.latestLevelDetails?.live ?? startedLive },
      get program() { return hls.latestLevelDetails?.hasProgramDateTime ? clock : undefined },
      // Only a mounted, enabled preview asks for break detection.
      get broadcast() {
        const level = hls.latestLevelDetails
        if (!level?.live) return
        Object.assign(breaks, level.dateRanges)
        // The first playlist already identifies the intended live position. Start the
        // optional lookup alongside initial buffering, never for a later, unrelated marker.
        const position = playing ? video.currentTime : hls.liveTarget
        if (position == null) return
        // A seek can finish before FRAG_CHANGED. An already buffered segment can also
        // predate the first dated playlist. Refresh its stamp only for the same segment.
        const buffered = playing && position >= playing.start && position < playing.end ? playing : undefined
        const current = buffered?.programDateTime != null ? buffered : level.fragments.find(f =>
          f && position >= f.start && position < f.end &&
          (!buffered || (buffered.sn === f.sn && buffered.cc === f.cc && buffered.level === f.level)))
        if (!current) {
          const last = level.fragments.at(-1)
          if (last && refillingAtEdge(position, last, video.seeking, stream.breakReport)) {
            return { kind: 'edge' as const, segment: last.cc + '/' + last.sn }
          }
          return
        }
        if (current.gap) return
        const marked = breakRange(current, breaks)
        // Live labels can interrupt a break. Keep its times only to preserve an existing decision.
        if (marked || !keepBreakChoice(stream.breakReport) || video.seeking) activeBreak = marked
        const kind = marked ? 'break' as const :
          current.title?.trim().toLowerCase() === 'live' ? 'live' as const : 'unknown' as const
        // Some streams first publish a clock partway through a broadcast. The playing
        // fragment is enough to date this moment without changing the party timeline.
        const offset = position - current.start
        const stamp = current.programDateTime
        const time = stamp != null && Number.isFinite(stamp) && offset >= 0 && offset < current.duration
          ? stamp / 1000 + offset : undefined
        const upcoming = kind === 'live' && breakAhead(position, level.fragments, breaks, activeBreak)
        const pendingEdge = kind === 'live' && !upcoming ? pendingLiveEdge(position, time, level.fragments, activeBreak) : undefined
        return { kind, segment: current.cc + '/' + current.sn, time, upcoming, pendingEdge }
      },
      get elapsed() {
        const level = hls.latestLevelDetails
        const [first] = level?.fragments ?? []
        const seconds = /^#EXT-X-TWITCH-ELAPSED-SECS:([\d.]+)/m.exec(level?.m3u8 ?? '')?.[1]
        if (!level || !first || !seconds) return
        const began = first.start - Number(seconds)
        return { now: (playing ? video.currentTime : level.edge) - began, end: level.edge - began }
      },
      window: () => {
        const range = playlist()
        return range && history.extend(video, range)
      },
      onChange: refresh => {
        const events = [Hls.Events.FRAG_CHANGED, Hls.Events.LEVEL_UPDATED, Hls.Events.LEVEL_SWITCHED, Hls.Events.AUDIO_TRACK_SWITCHED, Hls.Events.SUBTITLE_TRACK_SWITCH,
          Hls.Events.SUBTITLE_TRACKS_UPDATED, Hls.Events.AUDIO_TRACKS_UPDATED]
        for (const event of events) hls.on(event, refresh)
        return () => {
          for (const event of events) hls.off(event, refresh)
        }
      },
      settings: () => settings(hls, onQuality),
      get lowLatency() { return hls.lowLatencyMode },
      setLowLatency: enabled => {
        if (signal.aborted || !stream.live || enabled === hls.lowLatencyMode) return
        const old = hls.liveTarget
        hls.lowLatencyMode = enabled
        hls.syncDistance()
        // Only a viewer following the old live point should move. A paused or rewound frame is intentional.
        if (video.paused || video.seeking || video.readyState < 2 || old == null || old - video.currentTime >= LIVE_EDGE_MARGIN_SEC) return
        const target = seekWindow(video, true, playlist())
        if (target && Math.abs(target.end - video.currentTime) >= .25) video.currentTime = target.end
      },
      metrics: () => {
        if (signal.aborted) return {}
        const level = hls.levels[hls.currentLevel]
        return {
          latency: stream.live ? hls.latency : undefined,
          targetLatency: stream.live ? hls.targetLatency ?? undefined : undefined,
          bitrate: level?.bitrate,
          fps: level?.frameRate,
          download,
          codecs: [videoCodec ?? level?.videoCodec, audioCodec ?? level?.audioCodec]
            .filter(codec => codec && /^[\w.-]{1,45}$/.test(codec)).join(', '),
        }
      },
    }
    if (startedLive) video.addEventListener('play', () => {
      if (!hls.hasEnoughToStart) return
      const position = resumeTarget(video, playlist())
      if (position !== undefined) video.currentTime = position
    }, { signal })
    ready(stream)
  })
  hls.attachMedia(video)
  hls.loadSource(url)
}
