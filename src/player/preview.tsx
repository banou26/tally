import { LoaderCircle, Pause, Play, Volume2, VolumeX } from 'lucide-preact'
import { createContext, type ComponentChildren, type TargetedPointerEvent } from 'preact'
import { createPortal } from 'preact/compat'
import { useContext, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { PreviewOptions } from '../preferences'
import type { PlayerAudio } from './audio'
import { startPlayback } from './engine'
import { useVolumeHint } from './volume-hint'
import { thumbnailSource, type ThumbnailTarget } from './source'
import './preview.css'

const suppressAuto = '(prefers-reduced-motion: reduce), (prefers-reduced-data: reduce)'
const suppressHover = suppressAuto + ', (hover: none), (pointer: coarse)'
const allowed = (query: string) => !document.hidden && !Reflect.get(navigator, 'connection')?.saveData && !matchMedia(query).matches

type Slot = {
  audio: PlayerAudio
  main?: HTMLVideoElement
  options: PreviewOptions
  update: (patch: Partial<PreviewOptions>) => void
  owner?: { stop: () => void, manual: boolean }
  resume?: () => void
}
const PreviewSlot = createContext<Slot | undefined>(undefined)

/** A manual preview takes priority over a hover, which takes priority over autoplay.
 * The slot is shared by the offline banner and the recording cards below it too. */
export const DirectoryPreviews = ({ enabled, options, update, children, audio, main }: {
  enabled: boolean, options: PreviewOptions, update: Slot['update'], children: ComponentChildren,
  audio: PlayerAudio, main?: HTMLVideoElement,
}) => {
  const [slot] = useState<Slot>(() => ({ options, update, audio }))
  slot.main = main
  slot.options = options
  slot.update = update
  return <PreviewSlot.Provider value={enabled ? slot : undefined}>{children}</PreviewSlot.Provider>
}

/** Only the hovered card installs an observer or starts a timer. A bookmark,
 * profile, menu or recycled tile under a stationary mouse never starts playback. */
export const useCardPreview = (target?: ThumbnailTarget) => {
  const slot = useContext(PreviewSlot)
  const key = target && target.kind + '/' + target.id
  const [hovered, setHovered] = useState<string>()
  const leave = () => setHovered(undefined)
  // The title and speaker sit outside the thumbnail link. Crossing between
  // them must keep the video alive, but a bookmark still ends the hover.
  const exit = (event: TargetedPointerEvent<HTMLElement>) => {
    const next = event.relatedTarget
    const card = event.currentTarget.closest('.media-card') ?? event.currentTarget.closest('.media-art')
    if (next instanceof Element && card?.contains(next) &&
      next.closest('.media-art a, .media-title, .card-sound')) return
    leave()
  }
  useLayoutEffect(leave, [slot, key])
  const move = (event: TargetedPointerEvent<HTMLAnchorElement>) => {
    if (key && hovered !== key && slot && event.pointerType === 'mouse' &&
      !event.buttons && allowed(suppressHover)) setHovered(key)
  }
  return {
    events: target ? { onPointerMove: move, onPointerLeave: exit, onPointerDown: leave } : undefined,
    picture: target && slot && hovered === key ? <PreviewPlayer key={key} target={target} slot={slot} exit={exit} /> : null,
  }
}

/** The single featured stream or replay has its own play and sound controls. */
export const FeaturedPreview = ({ target }: { target: ThumbnailTarget }) => {
  const slot = useContext(PreviewSlot)
  const paused = useRef<string | undefined>(undefined)
  const key = target.kind + '/' + target.id
  return slot ? <PreviewPlayer key={key} target={target} slot={slot}
    paused={paused.current === key} rememberPause={value => { paused.current = value ? key : undefined }} /> : null
}

/** A sidebar preview shares the card sound setting and can borrow the watch player's audio. */
export const SidebarPreview = ({ login }: { login: string }) => {
  const slot = useContext(PreviewSlot)
  return slot ? <PreviewPlayer key={login} target={{ kind: 'live', id: login }} slot={slot} sidebar /> : null
}

const PreviewPlayer = ({ target, slot, exit, paused, rememberPause, sidebar = false }: {
  target: ThumbnailTarget, slot: Slot, exit?: (event: TargetedPointerEvent<HTMLElement>) => void,
  paused?: boolean, rememberPause?: (paused: boolean) => void, sidebar?: boolean,
}) => {
  const card = !!exit || sidebar
  const automatic = !card && slot.options.autoplay
  const recordingAt = target.kind === 'video' ? target.seconds : undefined
  const layer = useRef<HTMLSpanElement>(null)
  const element = useRef<HTMLVideoElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  const manual = useRef(!!paused)
  const [phase, setPhase] = useState<'idle' | 'loading' | 'playing' | 'unavailable'>('idle')
  const [muted, setMuted] = useState(!slot.options.sound)
  const [volume, setVolume] = useState(slot.options.volume)
  const level = muted ? 0 : volume
  const volumeHint = useVolumeHint(level)
  const active = phase === 'loading' || phase === 'playing'
  const stop = () => {
    pending.current?.abort()
    setPhase('idle')
    setMuted(!slot.options.sound)
  }

  useLayoutEffect(() => {
    const media = layer.current!.parentElement!
    const controller = new AbortController()
    const { signal } = controller
    const suppress = automatic ? suppressAuto : suppressHover
    let timer: number | undefined
    let visible = false
    const dismiss = () => {
      clearTimeout(timer)
      timer = undefined
      stop()
    }
    const schedule = () => {
      if (timer !== undefined || pending.current || manual.current || !allowed(suppress)) return
      timer = window.setTimeout(() => {
        timer = undefined
        if (!visible || manual.current || !allowed(suppress) || (card ? slot.owner?.manual : slot.owner)) return
        setPhase(value => value === 'idle' ? 'loading' : value)
      }, card ? 400 : 600)
    }
    const observer = new IntersectionObserver(entries => {
      visible = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.25
      if (!visible) dismiss()
      else if (automatic) schedule()
    }, { threshold: 0.25 })
    observer.observe(media)
    if (card) schedule()
    else if (automatic) slot.resume = schedule
    else {
      // Removing a dialog or changing slides can fire pointerenter without any movement.
      media.addEventListener('pointermove', event => {
        if (event.pointerType === 'mouse' && !event.buttons) schedule()
      }, { signal })
      media.addEventListener('pointerleave', () => {
        clearTimeout(timer)
        timer = undefined
        if (!manual.current) stop()
      }, { signal })
    }
    window.addEventListener('pagehide', dismiss, { signal })
    const preferenceChanged = () => {
      if (document.hidden || !manual.current && !allowed(suppress)) dismiss()
      else if (automatic && visible) schedule()
    }
    window.addEventListener('pageshow', preferenceChanged, { signal })
    document.addEventListener('visibilitychange', preferenceChanged, { signal })
    matchMedia(suppress).addEventListener('change', preferenceChanged, { signal })
    Reflect.get(navigator, 'connection')?.addEventListener?.('change', preferenceChanged, { signal })
    return () => {
      clearTimeout(timer)
      if (slot.resume === schedule) slot.resume = undefined
      controller.abort()
      observer.disconnect()
    }
  }, [target.id, card, slot, automatic])

  useLayoutEffect(() => {
    if (!active) return
    if (!manual.current && (card ? slot.owner?.manual : slot.owner)) return setPhase('idle')
    slot.owner?.stop()
    slot.owner = { stop, manual: manual.current }
    const video = element.current!
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    const fail = () => {
      if (signal.aborted) return
      // A refused or stalled preview needs a new hover or explicit Play to retry.
      manual.current = true
      setPhase('unavailable')
      setMuted(true)
    }
    const play = () => {
      if (signal.aborted) return
      void video.play().catch(error => {
        if (signal.aborted) return
        // Browser policy can still require a click on this particular video.
        if (video.muted || error?.name !== 'NotAllowedError') return fail()
        video.muted = true
        setMuted(true)
        return video.play().catch(fail)
      })
    }
    const load = async () => {
      const send = (await import('../platform')).default.fetch
      signal.throwIfAborted()
      const [source, thumbnails] = await Promise.all([
        thumbnailSource(target, send, signal),
        import.meta.env.VITE_TALLY_MEDIA_ORIGIN && target.kind === 'live' ? undefined : import('./thumbnail-hls'),
      ])
      signal.throwIfAborted()
      if (!source) return fail()
      if (thumbnails) return thumbnails.startThumbnail(video, source, send, signal, play, fail, recordingAt)
      // A configured live provider has its own playlist labels.
      await startPlayback(video, source, send, 0, signal, play, fail, undefined, true, card ? 360 : undefined)
    }
    video.muted = !slot.options.sound
    video.volume = slot.options.volume
    setVolume(video.volume)
    setMuted(video.muted)
    video.addEventListener('error', fail, { signal })
    video.addEventListener('pause', stop, { signal })
    video.addEventListener('ended', stop, { signal })
    video.addEventListener('playing', () => setPhase('playing'), { signal })
    if (sidebar) video.addEventListener('waiting', () => setPhase('loading'), { signal })
    void load().catch(fail)
    return () => {
      const release = slot.owner?.stop === stop
      if (release) slot.owner = undefined
      pending.current = undefined
      controller.abort()
      video.pause()
      video.removeAttribute('src')
      video.load()
      if (release && card) slot.resume?.()
    }
  }, [active, target.id, recordingAt, card, slot])

  const main = sidebar ? slot.main : undefined
  useLayoutEffect(() => {
    if (!main || muted || phase !== 'playing') return
    let restore: (() => void) | undefined
    const quiet = () => { restore ??= slot.audio.quietForPreview(main) }
    if (!main.paused) quiet()
    else main.addEventListener('playing', quiet, { once: true })
    return () => {
      main.removeEventListener('playing', quiet)
      restore?.()
    }
  }, [main, muted, phase, slot])

  const action = active ? 'Pause preview' : 'Play preview'
  const sound = (muted ? 'Unmute' : 'Mute') + (sidebar ? ' sidebar preview' : card ? ' card previews' : ' preview')
  const art = card && phase === 'playing' && layer.current?.closest(sidebar ? '.rail-preview' : '.media-art')
  const adjust = (value: number) => {
    const video = element.current
    if (!video || phase !== 'playing') return
    const level = Math.max(0, Math.min(1, Math.round(value * 100) / 100))
    if (!card && !automatic) manual.current = true
    // Zero mutes the preview and keeps the last audible value for the speaker.
    if (level) {
      video.volume = level
      setVolume(level)
    }
    video.muted = !level
    setMuted(!level)
    volumeHint.reveal()
    slot.update({ sound: !!level, volume: level || volume })
  }
  const speaker = <span class={'preview-sound' + (card ? ' card-sound' : '')} onPointerLeave={exit}
    onWheel={event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !event.deltaY ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY) || phase !== 'playing') return
      event.preventDefault()
      event.stopPropagation()
      adjust(level - Math.sign(event.deltaY) * .05)
    }}>
    <button type="button" class="icon-button" disabled={phase !== 'playing'} aria-label={sound} title={sound}
      onClick={() => adjust(muted ? volume : 0)}>
      {muted ? <VolumeX size={card ? 17 : 20} /> : <Volume2 size={card ? 17 : 20} />}
    </button>
    {phase === 'playing' && <input type="range" aria-label="Preview volume"
      min="0" max="1" step=".01" value={level} aria-valuetext={Math.round(level * 100) + '%'}
      style={{ '--audible-level': Math.round(level * 100) + '%' }}
      onInput={event => adjust(event.currentTarget.valueAsNumber)} />}
  </span>
  return <span class="live-preview" ref={layer} data-recording={recordingAt != null || undefined}>
    {active && <video aria-hidden="true" ref={element} playsInline muted={muted} loop={recordingAt != null} preload="metadata"
      disablePictureInPicture={card} data-playing={phase === 'playing' || undefined} />}
    {card && phase === 'loading' && <LoaderCircle class="preview-loading" size={24} aria-hidden="true" />}
    {card && phase === 'unavailable' && <span role="status">Preview unavailable</span>}
    {phase === 'playing' && volumeHint.hint}
    {art && createPortal(speaker, art)}
    {!card && <span class="preview-controls" role="group" aria-label={recordingAt == null ? 'Live preview' : 'Replay preview'}>
      <button type="button" class="icon-button" aria-label={action} title={action} onClick={() => {
        manual.current = true
        rememberPause?.(active)
        if (active) stop()
        else if (!document.hidden) setPhase('loading')
      }}>
        {phase === 'loading' ? <LoaderCircle size={19} class="preview-loading" />
          : active ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}
      </button>
      {speaker}
      {phase === 'unavailable' && <span role="status">Preview unavailable</span>}
    </span>}
  </span>
}
