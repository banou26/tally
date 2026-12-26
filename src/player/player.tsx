import type { ComponentChildren } from 'preact'
import type { Party } from '@banou/watch-together'
import { Player as SharedPlayer, usePlayer } from '@banou/media-player'
import { exitFullscreen, fullscreenElement, fullscreenEnabled } from '@banou/ponyfill/fullscreen'
import { setMuted } from '@banou/ponyfill/media-element'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Play, Radio, Video } from 'lucide-preact'

import type { Target } from '../routes'
import { retryAccess, type Session } from '../auth'
import { viewerRecording } from '../account-requests'
import { delay, nextTry, onReturn } from '../delay'
import { route } from '../routes'
import { seekWindow } from '../replay'
import { sleepThrough, syncPlayback } from '../party'
import type { PlaybackFailure, StreamControls } from './engine'
import type { PlayerAudio } from './audio'
import type { Sleep } from './sleep-timer'
import type { Source } from './source'
import type { WatchDetails } from './details'
import { attachMediaSession, type MediaSessionInfo } from './media-session'
import { createSpeedBoostController } from './speed-boost'
import { attachLiveCatchUp } from './live-catchup'
import { loadVodStoryboard, type VodStoryboard } from './storyboard'
import { incomplete, needed, prepareDecoder, startPlayback } from './engine'
import { sourceLink, watchPoster, watchSource } from './source'
import { MediaError, refused } from './request'
import { MagniShare } from './magni'
import { Controls, type PlayerSettings } from './controls'
import { viewpointPosition } from './viewpoint'
import { Ambient } from './ambient'
import { usePictureWindow } from './picture-window'
import { BreakPreview } from './break-preview'
import { OriginalLink } from '../website-links'
import { resolveCdnArchive, type ArchiveLocation } from './cdn-archive'
import { subscriberPlaylist, ViewerPlayback } from './subscriber'
import { useVoice, type VoiceControl } from './voice/isolation'
import { liveRequest, liveRoot, PlaybackRefused, recordingRoot, RecordingRestricted } from './twitch'
import './player.css'

/** Visible state of the player viewport. */
export type PlayerPhase = 'resolving' | 'ready' | 'unavailable' | 'offline' | 'loading' | 'active' | 'failed' | 'stalled' | 'ended'

/** Standalone media lives only in the active tab and never becomes a public Twitch target. */
export type DirectVideo = { kind: 'direct', source: Source, sequence: number }

type Props = PlayerSettings & {
  target: Target | DirectVideo
  /** Where a page that comes back goes on. Its address, which is also what a party hears, stays as it was. */
  resume?: number
  backToLive?: () => void
  /** The channel's offline page stands in its place. */
  offline?: boolean
  /** Looks for the stream again. What the viewer had stopped comes back stopped, unless they ask for it themselves. */
  again?: { current?: (byHand?: boolean) => void }
  party: Party
  audio: PlayerAudio
  subscriber?: Session
  checkingSubscription?: boolean
  recordingSession?: Session
  signInForRecording?: () => void
  restoring?: boolean
  storiesOpen: boolean
  storyboardUrl?: string
  mediaMeta?: MediaSessionInfo
  preferredQuality?: number
  onQuality?: (height?: number) => void
  onPhase?: (phase: PlayerPhase, restricted: boolean, pasted: boolean) => void
  onVideo?: (video?: HTMLVideoElement) => void
  onStream?: (stream?: StreamControls) => void
  onStoryboard?: (board?: VodStoryboard) => void
  onPublished?: (available: boolean) => void
  overlay?: ComponentChildren
  details: (info: WatchDetails) => void
  activity: (playing: boolean) => void
  handoff: (video?: HTMLVideoElement) => void
}

const load = async () => (await needed(import('../platform'))).default.fetch

/** Full screen, both kinds of floating window and, in Safari, the press that a video with sound needs belong to these elements.
 * They stay while `page` changes, as the sleep timer does, and what plays in them starts anew. */
export const Player = ({ page, ...props }: Props & { page?: string | number }) => {
  const element = useRef<HTMLVideoElement>(null)
  const second = useRef<HTMLVideoElement>(null)
  const [picture, setPicture] = useState<HTMLVideoElement>()
  const pip = usePictureWindow(element, second, picture, props.onChatWindow)
  const voice = useVoice(element, second)
  // The viewer may turn the sound on long before a break. In Safari that press counts for this video too from here on.
  useLayoutEffect(() => setMuted(second.current!, true), [])
  const [sleep, setSleep] = useState<Sleep>()
  const asleep = sleep?.minutes === 0
  useLayoutEffect(() => {
    if (!asleep) return
    const video = element.current!
    const wake = () => setSleep(undefined)
    const joinIn = sleepThrough(props.party)
    video.addEventListener('play', wake)
    return () => {
      video.removeEventListener('play', wake)
      joinIn()
    }
  }, [asleep])
  const large = picture ?? element.current
  return <section class="player" tabIndex={0} aria-label="Tally player" hidden={props.offline}
    data-current-recording={props.backToLive ? true : undefined}>
    {large && props.ambient.enabled && !props.storiesOpen && <Ambient video={large} options={props.ambient} />}
    <video ref={element} class="main-video" aria-label="Video" playsInline preload="metadata" />
    {/* On an iPhone, Safari counts the press that opened the channel only for the videos that it finds then. The first break can come long after it. */}
    <video ref={second} class="break-preview" aria-label="Live preview" playsInline muted hidden />
    {/* One shared playback store per watch target, including theater and mini player handoffs. */}
    <SharedPlayer.Provider key={page}>
      <WatchPlayer {...props} element={element} second={second} picture={picture} onPicture={setPicture} pip={pip} voice={voice} sleep={sleep} onSleep={setSleep} />
    </SharedPlayer.Provider>
  </section>
}

type Stage = {
  element: { current: HTMLVideoElement | null }
  second: { current: HTMLVideoElement | null }
  picture?: HTMLVideoElement
  onPicture: (video?: HTMLVideoElement) => void
  pip: ReturnType<typeof usePictureWindow>
  voice?: VoiceControl
  sleep?: Sleep
  onSleep: (sleep?: Sleep) => void
}

const WatchPlayer = ({ target, resume, party, audio, subscriber, checkingSubscription, recordingSession, signInForRecording, restoring, storiesOpen, prefs, change, ambient, onAmbient, overlay, details, activity,
  storyboardUrl, chapters, mediaMeta, onPhase, onVideo, onStream, onStoryboard, onPublished, watchTools, fullscreenChat, openOverlay, minimize, restore, handoff,
  lowLatency = true, onLowLatency, preferredQuality, onQuality, playbackRate = 1, onPlaybackRate, keepPlaying, onKeepPlaying,
  autoMusic, onAutoMusic, backToLive, offline, again, element, second, picture, onPicture, pip, voice, sleep, onSleep }: Props & Stage) => {
  const still = useRef<HTMLCanvasElement>(null)
  const pauseAfterSeek = useRef(false)
  // What was playing when it broke off. It comes back by itself, a recording at the same place, and paused if it was.
  const lost = useRef<{ paused: boolean, time: number } | undefined>(undefined)
  const tries = useRef(0)
  const brief = useRef(0)
  const mediaKey = target.kind === 'direct' ? target.sequence : target.kind + '/' + target.id
  const loaded = useRef(mediaKey)
  const player = usePlayer()
  // Tally owns the Twitch MediaSource. Attach it before the first gesture without mounting a second decoder.
  useLayoutEffect(() => {
    const video = element.current!
    const container = video.parentElement!
    const detach = player.attach({ media: video, container })
    // The shared store starts active. A desktop autoplay should wait for the first
    // pointer move or keyboard action, even on a page that loads in the background.
    if (matchMedia('(hover: hover)').matches && !container.matches(':hover, :focus-within') && player.userActive) {
      player.toggleControls()
    }
    return detach
  }, [player])
  // During a break this video is the muted commercial, and leaving hands the sound back to it. Stop it before that.
  useLayoutEffect(() => {
    const video = element.current!
    return () => video.pause()
  }, [])
  const singleClick = useRef<number | undefined>(undefined)
  const seekTimer = useRef<number | undefined>(undefined)
  const lastTap = useRef<{ time: number, side: 'left' | 'right' | 'center' }>({ time: 0, side: 'center' })
  const gesture = useRef<'pointer' | 'tap' | 'wake' | 'seek' | 'side'>('pointer')
  const active = useRef<AbortController | undefined>(undefined)
  const [source, setSource] = useState<Source>()
  const published = useRef<Source | undefined>(undefined)
  const archiveHintRef = useRef<{ hint?: ArchiveLocation, clientId?: string }>({})
  const [poster, setPoster] = useState<string>()
  const [stream, setStream] = useState<StreamControls>()
  const resumeAt = useRef<number | null | undefined>(watchTools?.resumeAt)
  const [floating, setFloating] = useState(false)
  const [storyboard, setStoryboard] = useState<{ url: string, board: VodStoryboard }>()
  const [boosting, setBoosting] = useState(false)
  const boostRef = useRef<ReturnType<typeof createSpeedBoostController> | undefined>(undefined)
  const [seekBadge, setSeekBadge] = useState<{ delta: number, side: 'left' | 'right' }>()
  const [phase, setPhase] = useState<PlayerPhase>('resolving')
  const [restricted, setRestricted] = useState(false)
  const [refusal, setRefusal] = useState<'subscription' | 'account' | 'unknown'>()
  const [choosing, setChoosing] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const live = target.kind === 'live'
  useLayoutEffect(() => {
    if (!live || !document.pictureInPictureEnabled) return
    // A native window can outlive the watch page. Follow either picture within
    // this player, including a handoff that briefly leaves the window unowned.
    const surface = element.current!.parentElement!
    let timer: number | undefined
    const sync = () => {
      clearTimeout(timer)
      setFloating(!!document.pictureInPictureElement && surface.contains(document.pictureInPictureElement))
    }
    const leave = () => {
      clearTimeout(timer)
      timer = window.setTimeout(sync, 0)
    }
    surface.addEventListener('enterpictureinpicture', sync, true)
    surface.addEventListener('leavepictureinpicture', leave, true)
    sync()
    return () => {
      clearTimeout(timer)
      surface.removeEventListener('enterpictureinpicture', sync, true)
      surface.removeEventListener('leavepictureinpicture', leave, true)
    }
  }, [live])
  const position = target.kind === 'video' ? target.seconds : 0
  const appliedPosition = useRef(position)
  const latencyPreference = useRef(lowLatency)
  latencyPreference.current = lowLatency
  const qualityPreference = useRef(preferredQuality)
  qualityPreference.current = preferredQuality
  useEffect(() => { stream?.setLowLatency?.(lowLatency) }, [stream, lowLatency])
  useLayoutEffect(() => {
    if (!stream) return
    onStream?.(stream)
    return () => onStream?.()
  }, [stream, onStream])
  useEffect(() => {
    const video = element.current
    // The page may expose its watch tools only after it sees the new public stream.
    if (resumeAt.current === undefined) resumeAt.current = watchTools?.resumeAt
    const broadcast = resumeAt.current
    if (!video || !stream?.live || broadcast == null) return
    const stop = new AbortController()
    const apply = () => {
      if (video.readyState < 2 || video.seeking) return
      stop.abort()
      resumeAt.current = null
      const position = viewpointPosition(video, stream, broadcast)
      if (position !== undefined) void player.seek(position)
    }
    for (const event of ['loadeddata', 'canplay', 'seeked']) video.addEventListener(event, apply, { signal: stop.signal })
    apply()
    return () => stop.abort()
  }, [stream, player, watchTools?.resumeAt])
  useEffect(() => {
    const video = element.current
    if (video && stream?.live && phase === 'active') return attachLiveCatchUp(video, stream, party)
  }, [stream, phase, party])
  const [viewer] = useState(() => new ViewerPlayback())
  const liveSource = target.kind === 'live' && source?.url.startsWith(liveRoot) && (phase === 'loading' || phase === 'active')
  const waitingForBenefit = !subscriber && checkingSubscription
  useLayoutEffect(() => {
    if (!liveSource || target.kind !== 'live' || !subscriber) {
      viewer.update(liveSource && waitingForBenefit ? 'pending' : undefined)
      return
    }
    viewer.update('subscribed')
    const stop = new AbortController()
    const signal = AbortSignal.any([subscriber.signal, stop.signal])
    signal.addEventListener('abort', () => viewer.update(undefined), { once: true })
    void subscriberPlaylist(subscriber, target.id, signal).then(master => {
      if (!signal.aborted) viewer.update(master ? { master, signal } : undefined)
    }).catch(() => { if (!signal.aborted) viewer.update(undefined) })
    return () => stop.abort()
  }, [subscriber, liveSource, waitingForBenefit, source, viewer])

  const resolve = (retry = false, stalledAt?: string) => {
    if (target.kind === 'direct') {
      void play(target.source)
      return
    }
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setPoster(undefined)
    setRestricted(false)
    setRefusal(undefined)
    archiveHintRef.current = {}
    setPhase('resolving')
    prepareDecoder(target.kind === 'clip' ? 'mp4' : 'hls')
    void load().then(async send => {
      signal.throwIfAborted()
      const item = await watchSource(target, send, signal, info => { if (!signal.aborted) details(info) })
      if (signal.aborted) return
      archiveHintRef.current = { hint: item.archiveHint, clientId: item.clientId }
      published.current = item.source
      if (item.source && (live || retry || item.autoplay)) return play(item.source, stalledAt)
      setSource(item.source)
      setPhase(item.source ? 'ready' : 'unavailable')
      if (item.poster) {
        const image = await watchPoster(item.poster, send, signal).catch(() => undefined)
        if (!signal.aborted) setPoster(image)
      }
    }).catch(error => {
      if (signal.aborted) return
      if (lost.current && !incomplete && !(error instanceof RecordingRestricted || error instanceof PlaybackRefused)) return tryLater()
      if (error instanceof RecordingRestricted) {
        archiveHintRef.current = { hint: error.archiveHint, clientId: error.clientId }
      }
      setRestricted(error instanceof RecordingRestricted)
      // The viewer's own access, or the archive, is asked next. It has not failed before that has answered.
      if (!(error instanceof RecordingRestricted)) setPhase('failed')
    })
  }
  const retry = (media?: Source) => {
    if (media && media !== published.current) void play(media)
    else resolve(true)
  }
  const tryLater = (media?: Source) => {
    const controller = new AbortController()
    active.current = controller
    setPhase('resolving')
    const next = () => { controller.abort(); retry(media) }
    onReturn(next, controller.signal)
    void delay(nextTry(tries.current++), controller.signal).then(next, () => {})
  }
  const look = (byHand?: boolean) => {
    if (byHand) pauseAfterSeek.current = false
    if (byHand && restricted) retryAccess(recordingSession, 'storage', 'evaluation')
    retry(source)
  }
  if (again) again.current = look

  const shown = useRef<HTMLVideoElement | undefined>(undefined)
  shown.current = picture
  const clearStill = () => {
    if (!still.current || !still.current.width) return
    still.current.hidden = true
    still.current.width = 0
  }
  const keepStill = () => {
    const displayed = shown.current ?? element.current!
    const canvas = still.current!
    if (displayed.readyState < 2 || !displayed.videoWidth) return
    canvas.width = Math.min(1280, displayed.videoWidth)
    canvas.height = Math.round(canvas.width * displayed.videoHeight / displayed.videoWidth)
    try {
      const context = canvas.getContext('2d')
      if (context) {
        context.drawImage(displayed, 0, 0, canvas.width, canvas.height)
        canvas.hidden = false
      } else clearStill()
    } catch { clearStill() }
  }
  // Only the live broadcast and its current recording share a page.
  // Keep the last public frame in memory while the video changes source.
  useLayoutEffect(() => {
    if (loaded.current === mediaKey) return
    loaded.current = mediaKey
    const video = element.current!
    pauseAfterSeek.current = !!backToLive && phase === 'active' && video.paused
    lost.current = undefined
    if (!restricted && source && published.current === source) keepStill()
    clearTimeout(singleClick.current)
    clearTimeout(seekTimer.current)
    setSeekBadge(undefined)
    active.current?.abort()
    video.pause()
    video.removeAttribute('src')
    video.load()
    audio.apply(video)
    published.current = undefined
    appliedPosition.current = position
    setStream(undefined)
    setSource(undefined)
    setChoosing(false)
    resolve()
  }, [mediaKey])
  useLayoutEffect(() => {
    if (phase === 'loading' || phase === 'resolving' || phase === 'active') return
    clearStill()
    // An iPhone's full screen holds the video alone, without the words that the page has now.
    // Safari calls picture in picture full screen too, and that window waits for the stream.
    const video = element.current!
    if (!document.pictureInPictureElement && fullscreenElement(document, video) === video) void exitFullscreen(document, video).catch(() => {})
    // A stream that is over can come back later.
    if (lost.current) pauseAfterSeek.current = lost.current.paused
    lost.current = undefined
  }, [phase])
  // The controls count the sleep timer down. While there are none, it stops what comes back.
  useEffect(() => {
    if (!sleep?.end || phase === 'active') return
    const timer = setTimeout(() => {
      pauseAfterSeek.current = true
      onSleep({ minutes: 0 })
    }, sleep.end - Date.now())
    return () => clearTimeout(timer)
  }, [sleep, phase === 'active'])
  useEffect(() => {
    const video = element.current!
    audio.apply(video)
    resolve()
    return () => {
      clearTimeout(singleClick.current)
      clearTimeout(seekTimer.current)
      active.current?.abort()
      video.pause()
      video.removeAttribute('src')
      video.load()
      // A jump made before anything had loaded would count for the next page.
      video.currentTime = 0
    }
  }, [])
  useEffect(() => {
    if (offline) return
    onVideo?.(element.current!)
    return () => onVideo?.(undefined)
  }, [offline])
  useEffect(() => {
    const video = element.current
    if (!video) return
    return attachMediaSession(video, stream, phase === 'active' ? mediaMeta : undefined)
  }, [stream, phase, mediaMeta?.title, mediaMeta?.artist, mediaMeta?.album, mediaMeta?.artwork])
  const pasted = !!source && source !== published.current
  // Before the next frame, else the player's own words flash up ahead of the offline page.
  useLayoutEffect(() => {
    activity(phase === 'active')
    onPhase?.(phase, restricted, pasted)
  }, [phase, restricted, pasted])
  // The first commercial break should find the code for its second picture already here.
  const hasPreview = phase === 'active' && live && prefs.liveDuringBreaks && !!source?.preview
  useEffect(() => {
    if (!hasPreview) return
    const timer = window.setTimeout(() => void import('./picture-hls').catch(() => {}), 3000)
    return () => clearTimeout(timer)
  }, [hasPreview])
  const board = storyboardUrl && storyboard?.url === storyboardUrl ? storyboard.board : undefined
  const hasBoard = !!board
  useLayoutEffect(() => {
    if (!board) return
    onStoryboard?.(board)
    return () => onStoryboard?.()
  }, [board, onStoryboard])
  const loadBoard = !live && !restore && !!storyboardUrl && !hasBoard && (phase === 'ready' || phase === 'active' || phase === 'loading')
  useEffect(() => {
    if (!loadBoard || !storyboardUrl) return
    const controller = new AbortController()
    const { signal } = controller
    void load().then(send => signal.aborted ? undefined : loadVodStoryboard(storyboardUrl, send, signal)).then(board => {
      if (!signal.aborted && board) setStoryboard({ url: storyboardUrl, board })
    }, () => {})
    return () => controller.abort()
  }, [loadBoard, storyboardUrl])
  useEffect(() => {
    const video = element.current
    if (phase !== 'active' || !stream || restore || !video) {
      boostRef.current?.dispose()
      boostRef.current = undefined
      setBoosting(false)
      return
    }
    const controller = createSpeedBoostController({
      video,
      live: () => stream.live,
      window: () => stream.window(),
      onChange: setBoosting,
    })
    boostRef.current = controller
    const onMove = (event: PointerEvent) => controller.pointerMove(event)
    const onEnd = (event: PointerEvent) => controller.pointerEnd(event.pointerId)
    const onStop = () => controller.pointerEnd()
    const onTime = () => controller.onTimeUpdate()
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
    window.addEventListener('blur', onStop)
    video.addEventListener('timeupdate', onTime)
    video.addEventListener('pause', onStop)
    video.addEventListener('ended', onStop)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      window.removeEventListener('blur', onStop)
      video.removeEventListener('timeupdate', onTime)
      video.removeEventListener('pause', onStop)
      video.removeEventListener('ended', onStop)
      controller.dispose()
      if (boostRef.current === controller) boostRef.current = undefined
      setBoosting(false)
    }
  }, [phase, stream, restore])
  useEffect(() => {
    const video = element.current
    if (!video || live || phase !== 'active' || boostRef.current?.active()) return
    if (video.playbackRate !== playbackRate) player.setPlaybackRate(playbackRate)
  }, [player, live, phase, playbackRate])

  // The engine takes the initial timestamp. Subsequent links and history navigation reuse its buffers.
  useEffect(() => {
    if (!stream || stream.live || position === appliedPosition.current) return
    const video = element.current!
    const jump = () => {
      if (!Number.isFinite(video.duration)) return
      void player.seek(position)
      appliedPosition.current = position
    }
    if (video.readyState >= 1) jump()
    else video.addEventListener('loadedmetadata', jump, { once: true })
    return () => video.removeEventListener('loadedmetadata', jump)
  }, [player, stream, position])

  const share = source && source === published.current && target.kind !== 'direct'
    ? route(target) : undefined
  useLayoutEffect(() => {
    if (!stream || !share) return
    onPublished?.(true)
    return () => onPublished?.(false)
  }, [onPublished, !!share, stream])
  // Only an active, publicly resolved target can move into Browse. Never carry a pasted replacement.
  useLayoutEffect(() => {
    if (!stream || !share || !minimize) return
    handoff(element.current!)
    return () => handoff()
  }, [stream, share, !!minimize])
  useEffect(() => {
    if (!stream || !share || (stream.live && !stream.program)) return
    const video = element.current!
    let stop: (() => void) | undefined
    const attach = () => {
      if (stream.program || (Number.isFinite(video.duration) && video.duration > 0)) {
        stop = syncPlayback(party, share, video, stream.program)
      }
    }
    if (video.readyState >= 2) attach()
    // Unlike loadeddata, this also comes after a jump inside the recording.
    else video.addEventListener('canplay', attach, { once: true })
    return () => {
      video.removeEventListener('canplay', attach)
      stop?.()
    }
  }, [party, stream, share])

  const play = async (media: Source, stalledAt?: string, controller = new AbortController()) => {
    if (controller.signal.aborted) return
    if (controller !== active.current) active.current?.abort()
    const video = element.current!
    active.current = controller
    const { signal } = controller
    appliedPosition.current = position
    setPhase('loading')
    setPoster(undefined)
    const reusable = media.recordingMaster && !media.cdnArchive ? undefined : media
    setSource(reusable)
    let began = 0
    let opened = false
    video.addEventListener('loadeddata', () => {
      began = Date.now()
      lost.current = undefined
    }, { once: true, signal })
    const finish = (reason?: PlaybackFailure | 'ended') => {
      if (signal.aborted) return
      if (reason === 'subscriber-timeline' && live) {
        // Keep the same element and live decision. Only the incompatible buffer needs replacing.
        setStream(undefined)
        void play(media)
        return
      }
      if (!reason && (began || opened && lost.current)) {
        if (began) {
          tries.current = 0
          lost.current = { paused: video.paused, time: video.currentTime }
          keepStill()
        }
        // What breaks off soon after each start, or before its first picture, has another fault than the connection.
        brief.current = began && Date.now() - began > 30_000 ? 0 : brief.current + 1
        if (brief.current >= 5) lost.current = undefined
      }
      controller.abort()
      video.removeAttribute('src')
      video.load()
      setStream(undefined)
      if (!reason && lost.current && !incomplete) return tryLater(reusable)
      if (reason === 'recording-denied' && target.kind === 'video' && media === published.current && !media.cdnArchive) {
        published.current = undefined
        setSource(undefined)
        setRestricted(true)
        return setPhase('resolving')
      }
      if (reason === 'ended') return setPhase('ended')
      if (live && typeof reason === 'object') {
        if (!stalledAt) return resolve(true, reason.stalledAt)
        return setPhase('stalled')
      }
      setPhase(live && reason === 'offline' ? 'offline' : 'failed')
    }
    try {
      const send = await load()
      // The current recording grows at a stable playlist URL. A cached copy
      // can end long before a recent rewind, even with a fresh master.
      const growing = backToLive && media.url.startsWith(recordingRoot)
      const start = live ? position : lost.current?.time ?? resume ?? position
      await startPlayback(video, media, growing ? liveRequest(send) : send, start, signal, current => {
        if (signal.aborted) return
        opened = true
        const paused = pauseAfterSeek.current || lost.current?.paused
        pauseAfterSeek.current = false
        setStream(current)
        setPhase('active')
        // Keep a paused broadcast seekable until its last buffered frame actually finishes.
        if (live && current.live) video.addEventListener('ended', () => finish('ended'), { once: true, signal })
        if (paused) return
        void player.play().catch(error => {
          if (signal.aborted || error?.name !== 'NotAllowedError' || video.muted || !video.paused) return
          video.muted = true
          void player.play().catch(() => {})
        })
      }, finish, stalledAt, latencyPreference.current, qualityPreference.current, onQuality, live ? viewer : undefined)
      // A retired MediaSource can still report an error while the next decoder loads. Only listen once it owns the video.
      video.addEventListener('error', () => finish(), { once: true, signal })
    } catch (error) { finish(error instanceof MediaError && refused(error.status) ? 'refused' : undefined) }
  }

  // Restoration can finish after the public request. Check the viewer session first
  // when signed in, and fall back to the public CloudFront archive when usher refuses.
  useLayoutEffect(() => {
    if (!restricted || restoring || target.kind !== 'video') return
    const controller = new AbortController()
    const { signal } = controller
    active.current?.abort()
    active.current = controller
    const video = element.current!
    const stop = () => {
      controller.abort()
      if (active.current !== controller) return
      video.pause()
      video.removeAttribute('src')
      video.load()
      setStream(undefined)
      setPhase('failed')
    }
    const tryCdnFallback = async () => {
      const send = await load()
      const archive = await resolveCdnArchive(target.id, send, signal, archiveHintRef.current.hint, archiveHintRef.current.clientId)
      if (signal.aborted || !archive) return false
      const cdnSource: Source = {
        type: 'hls',
        url: recordingRoot + target.id + '.m3u8',
        recordingMaster: archive.playbackMaster,
        cdnArchive: true,
      }
      published.current = cdnSource
      void play(cdnSource)
      setRestricted(false)
      return true
    }
    if (recordingSession && !recordingSession.signal.aborted) {
      recordingSession.signal.addEventListener('abort', stop, { once: true })
      setRefusal(undefined)
      setPhase('resolving')
      void viewerRecording(recordingSession, target.id, signal).then(async result => {
        if (signal.aborted) return
        if (typeof result === 'string') {
          return play({ type: 'hls', url: recordingRoot + target.id + '.m3u8', recordingMaster: result }, undefined, controller)
        }
        const played = await tryCdnFallback().catch(() => false)
        if (signal.aborted || played) return
        setRefusal(result?.denied ?? 'unknown')
        setPhase('failed')
      }).catch(async () => {
        if (signal.aborted) return
        const played = await tryCdnFallback().catch(() => false)
        if (signal.aborted || played) return
        setRefusal('unknown')
        setPhase('failed')
      })
      return () => {
        recordingSession.signal.removeEventListener('abort', stop)
        stop()
      }
    }
    setRefusal(undefined)
    setPhase('resolving')
    void tryCdnFallback().then(played => {
      if (!signal.aborted && !played) setPhase('failed')
    }).catch(() => {
      if (!signal.aborted) setPhase('failed')
    })
    return stop
  }, [restricted, recordingSession, restoring])

  const touchSeek = (side: 'left' | 'right') => {
    const video = element.current
    if (!video || !stream) return false
    const range = seekWindow(video, stream.live, stream.window())
    if (!range) return false
    const step = side === 'left' ? -10 : 10
    const next = Math.max(range.start, Math.min(range.end, video.currentTime + step))
    if (!Number.isFinite(next)) return false
    void player.seek(next)
    clearTimeout(seekTimer.current)
    setSeekBadge(old => ({ side, delta: (old?.side === side ? old.delta : 0) + step }))
    seekTimer.current = window.setTimeout(() => setSeekBadge(undefined), 650)
    return true
  }

  const message = restricted && recordingSession && refusal === 'subscription' ? 'This recording requires a channel subscription.'
    : restricted && recordingSession && refusal === 'account' ? 'Twitch declined playback for this account.'
    : restricted && recordingSession && refusal === 'unknown' ? 'Couldn’t confirm access to this video.'
    : phase === 'ended' ? 'Stream ended' : phase === 'offline' ? 'Channel is offline'
    : phase === 'stalled' ? 'Stream stopped updating' : live ? 'Stream unavailable'
      : phase === 'unavailable' ? 'No direct video available' : 'Couldn’t load video'
  const manual = !live && (phase === 'unavailable' || pasted)
  const clickable = phase === 'active' && prefs.clickVideo
  const gestures: Pick<GlobalEventHandlers, 'onclick' | 'onpointerdown' | 'ondblclick'> = {
    onpointerdown: event => {
      const pressed = event.currentTarget as HTMLVideoElement
      if (event.pointerType !== 'touch') {
        gesture.current = 'pointer'
        if (!restore) boostRef.current?.pointerDown(event)
        return
      }
      const quiet = !!pressed.parentElement?.querySelector('.controls[data-quiet]')
      if (phase === 'active' && !restore && stream) {
        const rect = pressed.getBoundingClientRect()
        const ratio = rect.width ? (event.clientX - rect.left) / rect.width : 0.5
        const side: 'left' | 'right' | 'center' = ratio < 0.35 ? 'left' : ratio > 0.65 ? 'right' : 'center'
        const now = event.timeStamp || performance.now()
        if (side !== 'center' && lastTap.current.side === side && now - lastTap.current.time <= 300) {
          clearTimeout(singleClick.current)
          lastTap.current = { time: now, side }
          if (touchSeek(side)) {
            boostRef.current?.pointerEnd()
            gesture.current = 'seek'
            return
          }
        }
        lastTap.current = { time: now, side }
        boostRef.current?.pointerDown(event)
        if (quiet) {
          gesture.current = 'wake'
          return
        }
        gesture.current = side === 'center' ? 'tap' : 'side'
        return
      }
      gesture.current = quiet ? 'wake' : 'tap'
    },
    ondblclick: () => {
      clearTimeout(singleClick.current)
      if (boostRef.current?.shouldSuppressClick()) return
      if (restore || gesture.current !== 'pointer') return
      void player.toggleFullscreen().catch(() => {})
    },
    onclick: clickable || restore ? event => {
      if (restore && matchMedia('(max-width: 739px), (max-height: 319px)').matches) return restore()
      if (!clickable) return
      if (boostRef.current?.shouldSuppressClick()) return
      if (gesture.current === 'wake' || gesture.current === 'seek') return
      const video = element.current!
      const paused = video.paused
      const toggle = () => {
        if (paused) void player.play().catch(() => {})
        else player.pause()
      }
      // Keep the first click of a fullscreen or double-tap seek gesture from pausing.
      clearTimeout(singleClick.current)
      if (!fullscreenEnabled(document, video) && gesture.current === 'pointer') toggle()
      else if (!event.detail || gesture.current === 'tap') toggle()
      else if (event.detail === 1) singleClick.current = window.setTimeout(toggle, 240)
    } : null,
  }
  useLayoutEffect(() => {
    const video = element.current!
    for (const node of [video, second.current!]) Object.assign(node, gestures)
    video.onloadeddata = clearStill
    video.toggleAttribute('data-clickable', clickable)
    if (poster) video.poster = poster
    else video.removeAttribute('poster')
  })
  return <>
    {seekBadge && <span class={'seek-indicator ' + seekBadge.side} aria-hidden="true">
      {seekBadge.delta > 0 ? '+' : ''}{seekBadge.delta}s
    </span>}
    {boosting && <span class="speed-boost-pill" role="status" aria-live="polite">2× speed</span>}
    {phase === 'active' && live && (!restore || floating || element.current?.ownerDocument !== document) && !storiesOpen && prefs.liveDuringBreaks && stream && source?.preview &&
      <BreakPreview main={element.current!} video={second.current!} stream={stream} resolve={source.preview} recorded={!!watchTools?.archive}
        channel={target.id} audio={audio} onPicture={onPicture} />}
    <canvas class="handoff-frame" ref={still} width={0} height={0} hidden aria-hidden="true" />
    {backToLive && (phase !== 'active' || !stream || !share) &&
      <button type="button" class="back-to-live" onClick={backToLive}>Go live</button>}
    {overlay}
    {import.meta.env.MODE !== 'package' && window.parent !== window && target.kind !== 'direct' && !restore && !storiesOpen &&
      <MagniShare phase={offline ? 'offline' : phase} published={!!share} output={() => {
        const current = element.current && audio.output(element.current)
        return current instanceof HTMLVideoElement ? current : undefined
      }} />}
    {phase === 'active' && stream && <Controls video={element.current!} stream={stream} audio={audio} recording={target.kind === 'video'}
      fullscreenChat={fullscreenChat} openOverlay={openOverlay} pip={pip} voice={voice}
      watchTools={share && watchTools ? { ...watchTools, returnLive: backToLive } : undefined} title={mediaMeta?.title}
      picture={picture} hasPreview={live && !!source?.preview} allowAutomaticMusic={!!share && !restore && !storiesOpen}
      storyboard={board} chapters={chapters}
      minimize={share ? minimize : undefined} restore={restore}
      onLowLatency={onLowLatency} onPlaybackRate={onPlaybackRate} keepPlaying={keepPlaying} onKeepPlaying={onKeepPlaying}
      autoMusic={autoMusic} onAutoMusic={onAutoMusic} sleep={sleep} onSleep={onSleep}
      prefs={prefs} change={change} ambient={ambient} onAmbient={onAmbient} />}
    {(phase === 'resolving' || phase === 'loading' || (restricted && restoring)) && <>
      <span class="buffering" />
      <span class={lost.current ? 'speed-boost-pill' : 'announce'} role="status">{lost.current ? 'Reconnecting' : 'Loading video'}</span>
    </>}
    {phase === 'ready' && source && <button class="center-play" onClick={() => void play(source)}
      aria-label="Play" title="Play"><Play fill="currentColor" /></button>}
    {!offline && !(restricted && restoring) && ['unavailable', 'offline', 'failed', 'stalled', 'ended'].includes(phase) && <div class="player-message">
      {live ? <Radio size={34} /> : <Video size={34} />}
      <strong role="status">{message}</strong>
      {manual && choosing ? <form onSubmit={event => {
        event.preventDefault()
        const link = sourceLink(String(new FormData(event.currentTarget).get('media') ?? '').trim())
        if (!link) return setInvalid(true)
        setInvalid(false)
        setChoosing(false)
        void play(link)
      }}>
        <input type="url" name="media" placeholder="HTTPS link to HLS or MP4" aria-label="Direct video URL"
          autoComplete="off" autoCapitalize="off" spellcheck={false} required />
        <button class="primary">Play</button>
        <button type="button" onClick={() => { setChoosing(false); setInvalid(false) }}>Cancel</button>
        {invalid && <span role="alert">Enter an HTTPS .m3u8 or .mp4 link.</span>}
      </form> : <div class="player-actions">
        {restricted && !recordingSession && signInForRecording &&
          <button class="primary" onClick={signInForRecording}>Log in to check access</button>}
        {(live || phase === 'failed') && <button class={manual || (restricted && !recordingSession) ? undefined : 'primary'}
          onClick={() => incomplete ? location.reload() : look(true)}>{incomplete ? 'Reload' : 'Retry'}</button>}
        {manual && <button class="primary" onClick={() => setChoosing(true)}>Open video link</button>}
        <OriginalLink />
      </div>}
    </div>}
  </>
}
