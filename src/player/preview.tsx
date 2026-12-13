import { LoaderCircle, Pause, Play, Volume2, VolumeX } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { startPlayback } from './engine'
import { watchSource } from './source'
import './preview.css'

const hoverAllowed = () => !document.hidden && !Reflect.get(navigator, 'connection')?.saveData &&
  !matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-data: reduce), (hover: none), (pointer: coarse)').matches

/** One featured slide owns the preview. The cover link remains the only action on the picture. */
export const LivePreview = ({ login }: { login: string }) => {
  const layer = useRef<HTMLDivElement>(null)
  const element = useRef<HTMLVideoElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  const manual = useRef(false)
  const [phase, setPhase] = useState<'idle' | 'loading' | 'playing' | 'unavailable'>('idle')
  const [muted, setMuted] = useState(true)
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
    // Removing a dialog or loading a new slide can fire pointerenter under a stationary mouse.
    media.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || event.buttons || timer !== undefined || pending.current || manual.current || !hoverAllowed()) return
      timer = window.setTimeout(() => {
        timer = undefined
        if (!visible || manual.current || !hoverAllowed()) return
        setPhase(value => value === 'idle' ? 'loading' : value)
      }, 600)
    }, { signal })
    media.addEventListener('pointerleave', () => {
      clearTimeout(timer)
      timer = undefined
      if (!manual.current) stop()
    }, { signal })
    window.addEventListener('pagehide', dismiss, { signal })
    document.addEventListener('visibilitychange', () => { if (document.hidden) dismiss() }, { signal })
    return () => {
      clearTimeout(timer)
      controller.abort()
      observer.disconnect()
    }
  }, [login])

  useLayoutEffect(() => {
    if (!active) return
    const video = element.current!
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    const fail = () => {
      if (signal.aborted) return
      // A refused or stalled preview needs an explicit Play before another lookup.
      manual.current = true
      setPhase('unavailable')
      setMuted(true)
    }
    const load = async () => {
      const send = (await import('../platform')).default.fetch
      signal.throwIfAborted()
      const { source } = await watchSource({ kind: 'live', id: login }, send, signal)
      if (!source) return fail()
      await startPlayback(video, source, send, 0, signal, () => {
        if (!signal.aborted) void video.play().catch(fail)
      }, fail)
    }
    video.muted = true
    video.addEventListener('error', fail, { signal })
    video.addEventListener('pause', stop, { signal })
    video.addEventListener('ended', stop, { signal })
    video.addEventListener('playing', () => setPhase('playing'), { signal })
    void load().catch(fail)
    return () => {
      pending.current = undefined
      controller.abort()
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [active, login])

  const action = active ? 'Pause preview' : 'Play preview'
  const sound = muted ? 'Unmute preview' : 'Mute preview'
  return <div class="live-preview" ref={layer}>
    {active && <video aria-hidden="true" ref={element} playsInline muted={muted} preload="metadata"
      data-playing={phase === 'playing' || undefined} />}
    <div class="preview-controls" role="group" aria-label="Live preview">
      <button type="button" class="icon-button" aria-label={action} title={action} onClick={() => {
        manual.current = true
        if (active) stop()
        else if (!document.hidden) setPhase('loading')
      }}>
        {phase === 'loading' ? <LoaderCircle size={19} class="preview-loading" />
          : active ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}
      </button>
      <button type="button" class="icon-button" disabled={phase !== 'playing'} aria-label={sound} title={sound} onClick={() => {
        manual.current = true
        element.current!.muted = !muted
        setMuted(!muted)
      }}>
        {muted ? <VolumeX size={20} /> : <Volume2 size={20} />}
      </button>
      {phase === 'unavailable' && <span role="status">Preview unavailable</span>}
    </div>
  </div>
}
