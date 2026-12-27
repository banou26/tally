import Hls from 'hls.js'
import workerPath from 'hls.js/dist/hls.worker.js?url'
import { streamLoader } from './loader'
import { sourceRequest, type Source } from './source'
import { liveRequest, liveRoot } from './twitch'
import { bufferCodecs, LiveHls, RecordingHls } from './live-hls'
import { bufferedAhead, liveCatchUpRate } from './live-catchup'
import {
  bufferedSoundDelay, compatibleCodecs, hasStreamAudio, pictureLevels, pictureOffset, picturePosition, previewRequest, recordingPosition,
} from './breaks'
import type { StreamControls } from './engine'
import { MediaError, readBytes, type MediaFetch } from './request'

type Preview = {
  main: HTMLVideoElement
  stream: StreamControls
  channel: string
  mini?: boolean
  show: (audio: boolean, difference?: number) => boolean
  fail: (reason: string, error?: unknown) => void
}

/** Start silent, and leave for good once the picture stops. It may wait `patience` ms for its next segment. */
const playPicture = (video: HTMLVideoElement, hls: Hls, address: string, signal: AbortSignal,
  { main, fail, shown, verify, patience }: Pick<Preview, 'main' | 'fail'> & { shown: () => boolean, verify: () => void, patience: number },
) => {
  video.muted = true
  video.defaultMuted = true
  for (const name of ['playing', 'resize', 'seeked', 'timeupdate']) video.addEventListener(name, verify, { signal })
  for (const name of ['ended', 'error']) video.addEventListener(name, () => fail('Playback stopped'), { signal })
  video.addEventListener('pause', () => {
    if (!shown()) return
    if (document.pictureInPictureElement === video && !video.ended && !video.error) main.pause()
    else fail('Playback interrupted')
  }, { signal })
  // The next segment can land just after the last decoded frame. A brief refill
  // should not discard the live picture for the rest of a long break.
  let waiting: number | undefined
  const resumed = () => { clearTimeout(waiting); waiting = undefined }
  video.addEventListener('waiting', () => {
    if (shown()) waiting ??= window.setTimeout(() => fail('Playback interrupted'), patience)
  }, { signal })
  video.addEventListener('playing', resumed, { signal })
  signal.addEventListener('abort', resumed, { once: true })
  hls.attachMedia(video)
  hls.loadSource(address)
  return () => void video.play().catch(() => fail('Autoplay unavailable'))
}

// At startup hls.js measures distance from local zero. A 30s window of 2s segments with a 6s
// target can therefore run dry after clock alignment, before its first scheduled refresh.
// Advance that first read only. The level controller continues to own the regular cadence.
const primeWindow = (hls: LiveHls, signal: AbortSignal) => {
  hls.once(Hls.Events.LEVEL_LOADING, (_, request) => {
    hls.once(Hls.Events.LEVEL_UPDATED, (_, { level, details }) => {
      const last = details.fragments.at(-1)?.duration
      if (!last || !details.live || details.canBlockReload || details.partTarget || !details.hasProgramDateTime ||
        level !== request.level || request.deliveryDirectives || details.fragments.length < 3) return
      const interval = Math.max(1000, Math.round(last * 1000))
      if (interval + 600 >= details.requestScheduled - performance.now()) return
      const timer = window.setTimeout(() => {
        if (!signal.aborted && hls.loadLevel === level && hls.latestLevelDetails === details) {
          // hls.js carries this deadline into the next playlist. Leaving it at 6s
          // after a 2s refresh would skip the 4s refresh and drain a short buffer.
          details.requestScheduled = performance.now()
          hls.trigger(Hls.Events.LEVEL_LOADING, request)
        }
      }, interval)
      const clear = () => clearTimeout(timer)
      signal.addEventListener('abort', clear, { once: true })
      hls.once(Hls.Events.LEVEL_LOADING, clear)
    })
  })
}

/** Decode the authorized second picture independently. Never splice foreign timestamps into the main buffer. */
export const startPreview = (
  video: HTMLVideoElement, source: Source, send: MediaFetch, signal: AbortSignal,
  { main, stream, channel, show, fail }: Preview,
) => {
  signal.throwIfAborted()
  const url = URL.parse(source.url)
  if (source.type !== 'hls' || !url || url.origin + url.pathname !== liveRoot + channel + '.m3u8') return fail('Channel mismatch')
  const request = sourceRequest(send, source)
  const hls = new LiveHls({
    loader: streamLoader(async (...args) => {
      try { return await previewRequest(() => request(...args), args[1]) } catch (error) {
        if (!args[1].aborted) fail('Picture unavailable', error)
        throw error
      }
    }), workerPath,
    autoStartLoad: false, lowLatencyMode: stream.lowLatency ?? true, liveDurationInfinity: true,
    backBufferLength: 0, maxBufferLength: 6, maxMaxBufferLength: 10, maxBufferSize: 2 * 1024 * 1024,
  })
  const broadcastTime = () => stream.program?.broadcast(main.currentTime) ?? stream.broadcast?.time
  let audioCodec: string | undefined
  let videoCodec: string | undefined
  let aligned = false
  let presented = false
  let soundStarted: { at: number, offset: number } | undefined
  let delayLimit = 0
  let lastMainWait: number | undefined
  let holdBoost = false
  let expected = -1
  let spare = -1
  let firstTime: number | undefined
  // A seek can move the target after the hidden preview aligned but before
  // it took over. Its previous frame can no longer prove synchronization.
  main.addEventListener('seeking', () => {
    if (presented) return
    aligned = false
    firstTime = undefined
  }, { signal })
  signal.addEventListener('abort', () => {
    delete stream.previewLow
    hls.destroy()
  }, { once: true })
  primeWindow(hls, signal)
  hls.once(Hls.Events.MANIFEST_PARSED, () => {
    if (signal.aborted) return
    const levels = hls.levels
    const primary = stream.metrics?.()
    const candidates = pictureLevels(levels, primary?.codecs, primary?.fps).slice(0, 2)
    const best = candidates[0]
    if (!best) return fail('No compatible picture')
    // Prevent adaptive upgrades to unverified or oversized video.
    for (let i = levels.length - 1; i >= 0; i--) {
      if (!candidates.includes(levels[i]!)) hls.removeLevel(i)
    }
    expected = hls.levels.indexOf(best)
    spare = candidates[1] ? hls.levels.indexOf(candidates[1]) : -1
    hls.loadLevel = expected
    hls.startLevel = expected
    hls.startLoad(-1)
  })
  hls.on(Hls.Events.BUFFER_CODECS, (_, data) => {
    const tracks = bufferCodecs(data)
    if (tracks.audio) audioCodec = tracks.audio
    if (tracks.video) videoCodec = tracks.video
  })
  hls.on(Hls.Events.LEVEL_UPDATED, (_, { details, level }) => {
    if (signal.aborted || level !== expected) return
    if (!details.live || !details.hasProgramDateTime) return fail('Missing broadcast clock')
    const time = broadcastTime()
    const current = details.fragments.find(part => part.programDateTime != null && time != null &&
      time >= part.programDateTime / 1000 && time < part.programDateTime / 1000 + part.duration)
    if (!current || current.title?.trim().toLowerCase() === 'live') return
    // Only renditions of the very same authorized master are eligible for a second try.
    if (presented || spare < 0) return fail('No live picture')
    expected = spare
    spare = -1
    hls.currentLevel = expected
  })
  const rate = () => {
    const desired = delayLimit && main.playbackRate === 1 ? liveCatchUpRate : main.playbackRate
    const boost = Math.abs(desired - liveCatchUpRate) < 0.00001
    const hold = boost && (main.playbackRate === 1 ? stream.previewLow : holdBoost)
    const next = hold ? 1 : desired
    if (Math.abs(video.playbackRate - next) > 0.00001) video.playbackRate = next
  }
  const syncRate = (difference: number) => {
    const ahead = bufferedAhead(video)
    // A two-second playlist can arrive just as the preview runs dry at 1.05×.
    // Wait for a full extra second of headroom before accelerating again.
    stream.previewLow = ahead < (stream.previewLow ? 3 : 2)
    // If another controller keeps the primary at 1.05×, ease off while aligned
    // or critically short on buffer, without letting the clock drift near the limit.
    holdBoost = stream.previewLow &&
      (difference > (holdBoost ? -0.35 : -0.22) || (ahead < (holdBoost ? 1 : 0.75) && difference > -0.75))
    rate()
  }
  const firstSound = () => {
    if (video.muted || !video.volume) return
    video.removeEventListener('volumechange', firstSound)
    const level = hls.latestLevelDetails
    const offset = level && pictureOffset(broadcastTime(), video.currentTime, level.fragments)
    if (offset != null) soundStarted = { at: performance.now(), offset }
  }
  const verify = () => {
    if (signal.aborted || video.paused || video.seeking || video.readyState < 2 || !video.videoWidth) return
    if (main.paused || !main.played.length) return
    if (main.seeking || main.readyState < (presented ? 3 : 2)) {
      lastMainWait = presented && !main.seeking ? performance.now() : undefined
      return
    }
    if (hls.currentLevel !== expected) return
    const level = hls.latestLevelDetails
    if (!level?.live) return
    const time = broadcastTime()
    if (presented && time == null && stream.broadcast?.kind === 'edge') {
      lastMainWait = performance.now()
      return
    }
    const target = presented ? undefined : picturePosition(time, level.fragments)
    const difference = presented ? pictureOffset(time, video.currentTime, level.fragments)
      : target == null ? undefined : video.currentTime - target
    if (difference == null) return fail('Clock mismatch')
    const codecs = stream.metrics?.().codecs
    if (video.videoHeight > 360 || video.videoWidth > 640 || !compatibleCodecs(codecs, videoCodec, audioCodec)) {
      return fail('Incompatible format')
    }
    if (hasStreamAudio(codecs) && !audioCodec) return fail('Missing sound')
    if (Math.abs(difference) > 6) return fail('Clock mismatch')
    if (!aligned && !presented && target != null && Math.abs(difference) > 0.3) {
      aligned = true
      firstTime = undefined
      video.currentTime = target
      return
    }
    // Starting a cold audio device can hold the preview clock for nearly two seconds.
    // Seeking restarts that device. Allow one measured delay and close it gradually.
    if (soundStarted && difference < -1.25) {
      const { at, offset } = soundStarted
      soundStarted = undefined
      const age = (performance.now() - at) / 1000
      if (lastMainWait == null && !video.muted && video.volume > 0 && stream.broadcast?.kind === 'break' &&
        bufferedSoundDelay(age, -difference, video.currentTime, picturePosition(time, level.fragments), video.buffered, offset)) {
        delayLimit = Math.min(2.5, -difference + 0.2)
      }
    }
    if (delayLimit) {
      delayLimit = difference < -0.15 ? Math.min(delayLimit, -difference + 0.2) : 0
    }
    const tolerance = presented ? 1.25 : 0.65
    if (difference > tolerance || difference < -Math.max(tolerance, delayLimit)) {
      // The first playing event can still show the last stalled frame. Allow a short
      // lead while it advances, then only the live confirmation window can hold it.
      if (lastMainWait != null && (stream.broadcast?.kind === 'live' ||
        (difference > 0 && performance.now() - lastMainWait < 500))) return
      return fail('Clock drift')
    }
    lastMainWait = undefined
    if (presented) syncRate(difference)
    if (firstTime == null) {
      firstTime = video.currentTime
      // A late announcement may leave no preparation time. Recheck on the next
      // decoded frame instead of waiting for the next coarse timeupdate.
      const frame = video.requestVideoFrameCallback?.(verify)
      if (frame != null) signal.addEventListener('abort', () => video.cancelVideoFrameCallback(frame), { once: true })
      return
    }
    if (presented || video.currentTime <= firstTime || video.getVideoPlaybackQuality().totalVideoFrames < 2) return
    // The decoder can reset mute as its tracks initialize. Keep the picture silent
    // until the sound handoff, including when the stream has video only.
    video.muted = true
    presented = show(!!audioCodec, difference)
    if (presented) syncRate(difference)
    // Muted autoplay can start the picture long before the viewer enables sound.
    if (presented && audioCodec) video.addEventListener('volumechange', firstSound, { signal })
  }
  main.addEventListener('ratechange', rate, { signal })
  hls.on(Hls.Events.FRAG_CHANGED, (_, { frag }) => {
    if (signal.aborted || frag.level !== expected) return
    if (frag.title?.trim().toLowerCase() !== 'live' || frag.gap) return fail('No live picture')
    verify()
  })
  hls.on(Hls.Events.ERROR, (_, data) => {
    // A seek during alignment can cancel an obsolete fragment. The replacement is already scheduled.
    if (!data.fatal && data.details === Hls.ErrorDetails.INTERNAL_ABORTED) return
    if (data.fatal || data.type === Hls.ErrorTypes.NETWORK_ERROR) fail('Picture unavailable')
  })
  const start = playPicture(video, hls, source.url, signal, { main, fail, verify, shown: () => presented, patience: 500 })
  video.addEventListener('loadedmetadata', () => { rate(); start() }, { signal, once: true })
  return verify
}

// hls.js reads a playlist again after its target duration. A recording names twelve seconds, and its next step cannot wait that long.
const readOften = (send: MediaFetch): MediaFetch => async (address, init) => {
  const response = await send(address, init)
  if (!response.ok || !new URL(address).pathname.endsWith('.m3u8')) return response
  const bytes = await readBytes(response, init.signal!, 16 * 1024 * 1024)
  return new Response(new TextDecoder().decode(bytes).replace(/(?<=^#EXT-X-TARGETDURATION:)\d+/m, '4'))
}

/** Play the running broadcast from its own recording, which holds no breaks and lies only seconds behind. */
export const startRecording = (
  video: HTMLVideoElement, source: Source, send: MediaFetch, signal: AbortSignal, { main, stream, mini, show, fail }: Preview,
) => {
  signal.throwIfAborted()
  const request = sourceRequest(readOften(liveRequest(send)), source)
  const hls = new RecordingHls({
    loader: streamLoader(async (...args) => {
      try { return await request(...args) } catch (error) {
        // hls.js tries again by itself, but does not pass on that a server asks for a pause.
        if (error instanceof MediaError && error.retryAt) fail('Picture unavailable', error)
        throw error
      }
    }), workerPath,
    autoStartLoad: false, liveDurationInfinity: true, capLevelToPlayerSize: true, backBufferLength: 0,
  })
  hls.stream = stream
  let sound = false
  let presented = false
  let first: { time: number, main: number, limit: number } | undefined
  signal.addEventListener('abort', () => hls.destroy(), { once: true })
  hls.once(Hls.Events.MANIFEST_PARSED, () => {
    // Two pictures decode at once. Respect a lower viewer choice and channels with only one recording size.
    const quality = stream.settings?.().find(track => track.label === 'Quality')
    const chosen = parseInt(quality?.names[quality.selected] ?? '') || 720
    const heights = hls.levels.map(level => level.height).filter(height => height > 0)
    const limit = Math.max(Math.min(mini ? 360 : 720, chosen), Math.min(...heights))
    for (let i = hls.levels.length - 1; i >= 0; i--) {
      const { height } = hls.levels[i]!
      if (!height || height > limit) hls.removeLevel(i)
    }
    // Its segments last ten seconds. A smaller first one puts the picture there in time.
    hls.startLevel = Math.max(0, hls.levels.findLastIndex(level => level.height <= 480))
    hls.startLoad(-1)
  })
  hls.on(Hls.Events.BUFFER_CODECS, (_, data) => { sound ||= !!bufferCodecs(data).audio })
  // A muted part of a recording still declares an audio codec. Try the simultaneous stream at that part.
  hls.on(Hls.Events.FRAG_CHANGED, (_, { frag }) => {
    if (/-muted\.(?:ts|mp4|m4s)$/i.test(URL.parse(frag.url)?.pathname ?? '')) fail('Missing sound')
  })
  // A channel that went live again keeps its earlier recording on the page for a moment.
  hls.on(Hls.Events.LEVEL_UPDATED, (_, { details }) => { if (!details.live) fail('Recording ended') })
  // A recording can report playing at its initial seek and stay there with a full buffer.
  // hls.js nudges gaps between ranges, but leaves a single continuous range alone.
  let nudged = false
  hls.on(Hls.Events.ERROR, (_, data) => {
    if (data.fatal) return fail('Picture unavailable')
    if (data.details !== Hls.ErrorDetails.BUFFER_STALLED_ERROR || signal.aborted || presented ||
      main.paused || main.seeking || video.paused || video.seeking || video.readyState < 3 ||
      !first || video.currentTime !== first.time || video.buffered.length !== 1) return
    const ahead = bufferedAhead(video)
    if (ahead < 1) return
    if (nudged) return fail('Playback interrupted')
    nudged = true
    // A rewound viewer can lose two seconds waiting for this event. Recover only what
    // the main video played, keeping a second in the buffer and the original live margin.
    const lost = Math.min(main.currentTime - first.main, first.limit - first.time, ahead - 1)
    first = undefined
    video.currentTime += Math.max(hls.config.nudgeOffset, lost)
  })
  const verify = () => {
    if (signal.aborted || presented || video.paused || video.seeking || video.readyState < 3 || !video.videoWidth) return
    // A seek is not evidence of motion. A new playlist during the stall cannot extend this limit.
    if (!first) {
      const end = hls.latestLevelDetails?.edge
      const elapsed = stream.elapsed
      const limit = end != null && elapsed ? recordingPosition(end, elapsed.end) : video.currentTime
      first = { time: video.currentTime, main: main.currentTime, limit }
      return
    }
    if (video.currentTime <= first.time || video.getVideoPlaybackQuality().totalVideoFrames < 2) return
    if (hasStreamAudio(stream.metrics?.().codecs) && !sound) return fail('Missing sound')
    video.muted = true
    presented = show(sound)
  }
  // The viewer can go back in the broadcast or return to the live point while a break plays. The picture moves as far, but
  // never closer to that point than it can play on. The main video also skips small gaps by itself, which moves nothing.
  let at = main.currentTime
  main.addEventListener('timeupdate', () => { if (!main.seeking) at = main.currentTime }, { signal })
  main.addEventListener('seeking', () => {
    const moved = main.currentTime - at
    at = main.currentTime
    const end = hls.latestLevelDetails?.edge
    if (end == null || !video.readyState) return
    const move = Math.min(moved, recordingPosition(end, stream.elapsed?.end) - video.currentTime)
    if (moved < -1 || move > 6) video.currentTime += move
  }, { signal })
  // Some channels only get their next step after twenty seconds. The picture waits for it once and has enough distance from then on.
  const start = playPicture(video, hls, source.url, signal, { main, fail, verify, shown: () => presented, patience: 10_000 })
  // By now hls.js has moved to the start position. Played any earlier, a picture that begins with a gap, as MPEG-TS with
  // B frames does, is moved behind that gap instead: to the beginning of its segment, up to ten seconds too early.
  hls.once(Hls.Events.FRAG_BUFFERED, start)
  return verify
}
