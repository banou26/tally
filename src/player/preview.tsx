import { LoaderCircle, Pause, Play, Volume2, VolumeX } from 'lucide-preact'
import { createContext, type ComponentChildren, type RefObject, type TargetedPointerEvent } from 'preact'
import { createPortal } from 'preact/compat'
import { useContext, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { collection } from '../collection'
import { startPlayback } from './engine'
import { thumbnailSource, type ThumbnailTarget } from './source'
import './preview.css'

const suppressHover = '(prefers-reduced-motion: reduce), (prefers-reduced-data: reduce), (hover: none), (pointer: coarse)'
const hoverAllowed = () => !document.hidden && !Reflect.get(navigator, 'connection')?.saveData && !matchMedia(suppressHover).matches

type Slot = RefObject<(() => void) | undefined>
const PreviewSlot = createContext<Slot | undefined>(undefined)

/** One preview per directory. A manually playing spotlight takes priority over hovering a card. */
export const DirectoryPreviews = ({ enabled, children }: { enabled: boolean, children: ComponentChildren }) => {
  const slot = useRef<(() => void) | undefined>(undefined)
  return <PreviewSlot.Provider value={enabled ? slot : undefined}>{children}</PreviewSlot.Provider>
}

/** Only the hovered card installs an observer or starts a timer. A bookmark,
 * profile, menu or recycled tile under a stationary mouse never starts playback. */
export const useCardPreview = (target?: ThumbnailTarget) => {
  const slot = useContext(PreviewSlot)
  const key = target && target.kind + '/' + target.id
  const [hovered, setHovered] = useState<string>()
  const leave = () => setHovered(undefined)
  // The speaker is a sibling of the link. Crossing between the two must
  // keep this video alive, but the adjacent bookmark still ends the hover.
  const exit = (event: TargetedPointerEvent<HTMLElement>) => {
    const next = event.relatedTarget
    if (next instanceof Element && event.currentTarget.closest('.media-art')?.contains(next) &&
      next.closest('a, .card-sound')) return
    leave()
  }
  useLayoutEffect(leave, [slot, key])
  const move = (event: TargetedPointerEvent<HTMLAnchorElement>) => {
    if (key && hovered !== key && slot && event.pointerType === 'mouse' &&
      !event.buttons && hoverAllowed()) setHovered(key)
  }
  return {
    events: target ? { onPointerMove: move, onPointerLeave: exit, onPointerDown: leave } : undefined,
    picture: target && slot && hovered === key ? <PreviewPlayer key={key} target={target} slot={slot} exit={exit} /> : null,
  }
}

/** The featured stream also has explicit play and sound controls. */
export const LivePreview = ({ login }: { login: string }) => {
  const slot = useContext(PreviewSlot)
  return slot ? <PreviewPlayer target={{ kind: 'live', id: login }} slot={slot} /> : null
}

const PreviewPlayer = ({ target, slot, exit }: {
  target: ThumbnailTarget, slot: Slot, exit?: (event: TargetedPointerEvent<HTMLElement>) => void,
}) => {
  const card = !!exit
  const recordingAt = target.kind === 'video' ? target.seconds : undefined
  const layer = useRef<HTMLSpanElement>(null)
  const element = useRef<HTMLVideoElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  const manual = useRef(false)
  const [phase, setPhase] = useState<'idle' | 'loading' | 'playing' | 'unavailable'>('idle')
  const [muted, setMuted] = useState(() => !card || !collection.read().settings.previewSound)
  const active = phase === 'loading' || phase === 'playing'
  const stop = () => {
    pending.current?.abort()
    setPhase('idle')
    setMuted(true)
  }

  useLayoutEffect(() => {
    const media = layer.current!.parentElement!
    const controller = new AbortController()
    const { signal } = controller
    let timer: number | undefined
    let visible = false
    const dismiss = () => {
      clearTimeout(timer)
      timer = undefined
      stop()
    }
    const observer = new IntersectionObserver(entries => {
      visible = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.25
      if (!visible) dismiss()
    }, { threshold: 0.25 })
    observer.observe(media)
    const schedule = () => {
      if (timer !== undefined || pending.current || manual.current || !hoverAllowed()) return
      timer = window.setTimeout(() => {
        timer = undefined
        if (!visible || manual.current || !hoverAllowed() || card && slot.current) return
        setPhase(value => value === 'idle' ? 'loading' : value)
      }, card ? 400 : 600)
    }
    if (card) schedule()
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
    document.addEventListener('visibilitychange', () => { if (document.hidden) dismiss() }, { signal })
    const preferenceChanged = () => { if (!manual.current && !hoverAllowed()) dismiss() }
    matchMedia(suppressHover).addEventListener('change', preferenceChanged, { signal })
    Reflect.get(navigator, 'connection')?.addEventListener?.('change', preferenceChanged, { signal })
    return () => {
      clearTimeout(timer)
      controller.abort()
      observer.disconnect()
    }
  }, [target.id, card, slot])

  useLayoutEffect(() => {
    if (!active) return
    if (card && slot.current) return setPhase('idle')
    slot.current?.()
    slot.current = stop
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
    video.muted = muted
    video.addEventListener('error', fail, { signal })
    video.addEventListener('pause', stop, { signal })
    video.addEventListener('ended', stop, { signal })
    video.addEventListener('playing', () => setPhase('playing'), { signal })
    void load().catch(fail)
    return () => {
      if (slot.current === stop) slot.current = undefined
      pending.current = undefined
      controller.abort()
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [active, target.id, recordingAt, card, slot])

  const action = active ? 'Pause preview' : 'Play preview'
  const sound = (muted ? 'Unmute' : 'Mute') + (card ? ' card previews' : ' preview')
  const art = card && phase === 'playing' && layer.current?.closest('.media-art')
  const speaker = <button type="button" class={card ? 'icon-button card-sound' : 'icon-button'}
    disabled={phase !== 'playing'} aria-label={sound} title={sound} onPointerLeave={exit} onClick={() => {
      if (card) collection.configure({ previewSound: muted })
      else manual.current = true
      element.current!.muted = !muted
      setMuted(!muted)
    }}>
    {muted ? <VolumeX size={card ? 17 : 20} /> : <Volume2 size={card ? 17 : 20} />}
  </button>
  return <span class="live-preview" ref={layer} data-recording={recordingAt != null || undefined}>
    {active && <video aria-hidden="true" ref={element} playsInline muted={muted} loop={recordingAt != null} preload="metadata"
      disablePictureInPicture={card} data-playing={phase === 'playing' || undefined} />}
    {card && phase === 'loading' && <LoaderCircle class="preview-loading" size={24} aria-hidden="true" />}
    {card && phase === 'unavailable' && <span role="status">Preview unavailable</span>}
    {art && createPortal(speaker, art)}
    {!card && <span class="preview-controls" role="group" aria-label="Live preview">
      <button type="button" class="icon-button" aria-label={action} title={action} onClick={() => {
        manual.current = true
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
