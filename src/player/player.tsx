import type { ComponentChildren } from 'preact'
import type { Party } from '@banou/watch-together'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Play, Radio, Video } from 'lucide-preact'

import type { Target } from '../routes'
import { route } from '../routes'
import { syncPlayback } from '../party'
import type { PlaybackFailure, StreamControls } from './engine'
import type { PlayerAudio } from './audio'
import type { Source } from './source'
import { startPlayback } from './engine'
import { sourceLink, watchPoster, watchSource } from './source'
import { Controls, type PlayerSettings } from './controls'
import { Ambient } from './ambient'
import './player.css'

/** Standalone media lives only in the active tab and never becomes a public Twitch target. */
export type DirectVideo = { kind: 'direct', source: Source, sequence: number }

type Props = PlayerSettings & {
  target: Target | DirectVideo
  party: Party
  audio: PlayerAudio
  watchLink: ComponentChildren
}

const load = async () => (await import('../platform')).default.fetch

/** One native surface per selected target. The player never passes an external resource URL to the browser. */
export const Player = ({ target, party, audio, prefs, change, ambient, onAmbient, watchLink }: Props) => {
  const element = useRef<HTMLVideoElement>(null)
  const active = useRef<AbortController | undefined>(undefined)
  const [source, setSource] = useState<Source>()
  const published = useRef<Source | undefined>(undefined)
  const [poster, setPoster] = useState<string>()
  const [stream, setStream] = useState<StreamControls>()
  const [phase, setPhase] = useState<'resolving' | 'ready' | 'unavailable' | 'offline' | 'loading' | 'active' | 'failed' | 'stalled'>('resolving')
  const [choosing, setChoosing] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const live = target.kind === 'live'
  const position = target.kind === 'video' ? target.seconds : 0
  const appliedPosition = useRef(position)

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
    setPhase('resolving')
    void load().then(async send => {
      signal.throwIfAborted()
      const item = await watchSource(target, send, signal)
      if (signal.aborted) return
      published.current = item.source
      if (item.source && (live || retry || item.autoplay)) return play(item.source, stalledAt)
      setSource(item.source)
      setPhase(item.source ? 'ready' : 'unavailable')
      if (item.poster) {
        const image = await watchPoster(item.poster, send, signal).catch(() => undefined)
        if (!signal.aborted) setPoster(image)
      }
    }).catch(() => { if (!signal.aborted) setPhase('failed') })
  }

  useEffect(() => {
    const video = element.current!
    audio.apply(video)
    resolve()
    return () => {
      active.current?.abort()
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [])

  // The engine takes the initial timestamp. Subsequent links and history navigation reuse its buffers.
  useEffect(() => {
    if (!stream || stream.live || position === appliedPosition.current) return
    const video = element.current!
    const jump = () => {
      if (!Number.isFinite(video.duration)) return
      video.currentTime = Math.min(position, video.duration)
      appliedPosition.current = position
    }
    if (video.readyState >= 1) jump()
    else video.addEventListener('loadedmetadata', jump, { once: true })
    return () => video.removeEventListener('loadedmetadata', jump)
  }, [stream, position])

  const share = source && source === published.current && target.kind !== 'direct'
    ? route(target) : undefined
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
    else video.addEventListener('loadeddata', attach, { once: true })
    return () => {
      video.removeEventListener('loadeddata', attach)
      stop?.()
    }
  }, [party, stream, share])

  const play = async (media: Source, stalledAt?: string) => {
    active.current?.abort()
    const video = element.current!
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    appliedPosition.current = position
    setPhase('loading')
    setPoster(undefined)
    setSource(media)
    const fail = (reason?: PlaybackFailure) => {
      if (signal.aborted) return
      controller.abort()
      video.removeAttribute('src')
      video.load()
      setStream(undefined)
      if (live && typeof reason === 'object') {
        if (!stalledAt) return resolve(true, reason.stalledAt)
        return setPhase('stalled')
      }
      setPhase(live && reason === 'offline' ? 'offline' : 'failed')
    }
    video.addEventListener('error', () => fail(), { once: true, signal })
    try {
      const send = await load()
      await startPlayback(video, media, send, position, signal, current => {
        if (signal.aborted) return
        setStream(current)
        setPhase('active')
        void video.play().catch(error => {
          if (signal.aborted || error?.name !== 'NotAllowedError' || video.muted || !video.paused) return
          video.muted = true
          void video.play().catch(() => {})
        })
      }, fail, stalledAt)
    } catch { fail() }
  }

  const message = live
    ? phase === 'offline' ? 'Channel is offline' : phase === 'stalled' ? 'Stream stopped updating' : 'Stream unavailable'
    : phase === 'unavailable' ? 'No direct video available' : 'Couldn’t load video'
  const manual = !live && (phase === 'unavailable' || (source && source !== published.current))
  const clickable = phase === 'active' && prefs.clickVideo
  return <section class="player" tabIndex={0} aria-label="Tally player">
    {phase === 'active' && ambient.enabled && <Ambient video={element.current!} options={ambient} />}
    <video ref={element} aria-label="Video" playsInline poster={poster} preload="metadata" data-clickable={clickable || undefined}
      onClick={clickable ? event => {
        const video = event.currentTarget
        if (video.paused) void video.play().catch(() => {})
        else video.pause()
      } : undefined} />
    {phase === 'active' && stream && <Controls video={element.current!} stream={stream} audio={audio}
      prefs={prefs} change={change} ambient={ambient} onAmbient={onAmbient} />}
    {(phase === 'resolving' || phase === 'loading') && <span class="buffering" role="status" aria-label="Loading video" />}
    {phase === 'ready' && source && <button class="center-play" onClick={() => void play(source)}
      aria-label="Play" title="Play"><Play fill="currentColor" /></button>}
    {(phase === 'unavailable' || phase === 'offline' || phase === 'failed' || phase === 'stalled') && <div class="player-message">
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
        {(live || phase === 'failed') && <button class={manual ? undefined : 'primary'} onClick={() => {
          if (source && source !== published.current) void play(source)
          else resolve(true)
        }}>Retry</button>}
        {manual && <button class="primary" onClick={() => setChoosing(true)}>Open video link</button>}
        {watchLink}
      </div>}
    </div>}
  </section>
}
