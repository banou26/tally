import type { StreamControls } from './engine'
import { useEffect, useState } from 'preact/hooks'
import { Maximize, Minimize, Pause, PictureInPicture2, Play, RectangleHorizontal, RotateCcw, Volume1, Volume2, VolumeX } from 'lucide-preact'
import { clock, replayTargets, seekWindow } from '../replay'

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi))

const snapshot = (video: HTMLVideoElement, stream: StreamControls) => {
  const playlist = stream.window()
  const range = seekWindow(video, stream.live, playlist)
  const pos = video.currentTime
  let buffered = pos
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= pos && video.buffered.end(i) >= pos) buffered = video.buffered.end(i)
  }
  const start = range?.start ?? 0
  const end = range?.end ?? 0
  const fraction = (t: number) => end > start ? 100 * clamp((t - start) / (end - start), 0, 1) : 0
  const jumps = stream.live ? replayTargets(video, playlist) : undefined
  return {
    start, end, pos, played: fraction(pos), loaded: fraction(buffered),
    paused: video.paused, muted: video.muted, volume: video.volume, waiting: video.readyState < 3 && !video.paused,
    back: stream.live ? jumps?.back : pos > start ? Math.max(start, pos - 10) : undefined,
    live: jumps?.live,
    behind: stream.live && end - pos >= 1,
  }
}

type Props = {
  video: HTMLVideoElement
  stream: StreamControls
  theater: boolean
  toggleTheater: () => void
}

/** Keep the main watch page independent of playback events. All clock and control state stays here. */
export const Controls = ({ video, stream, theater, toggleTheater }: Props) => {
  const [state, setState] = useState(() => snapshot(video, stream))
  const [full, setFull] = useState(false)
  const [quality, setQuality] = useState(-1)
  const [hidden, setHidden] = useState(false)
  const toggle = () => {
    if (video.paused) void video.play().catch(() => setState(snapshot(video, stream)))
    else video.pause()
  }
  const volume = (value: number) => {
    video.volume = clamp(value, 0, 1)
    video.muted = !video.volume
  }
  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void video.parentElement?.requestFullscreen?.().catch(() => {})
  }
  const seek = (value: number) => {
    const range = seekWindow(video, stream.live, stream.window())
    if (range && Number.isFinite(value)) video.currentTime = clamp(value, range.start, range.end)
  }
  const rewind = () => {
    const destination = snapshot(video, stream).back
    if (destination !== undefined) seek(destination)
  }
  const goLive = () => {
    const destination = snapshot(video, stream).live
    if (destination === undefined) return
    video.currentTime = destination
    if (video.paused) toggle()
  }

  useEffect(() => {
    const surface = video.parentElement!
    let timer: ReturnType<typeof setTimeout>
    const show = () => {
      setHidden(false)
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!video.paused && !surface.querySelector(':focus-visible')) setHidden(true)
      }, 2600)
    }
    const refresh = () => setState(snapshot(video, stream))
    const unsubscribe = stream.onWindowChange?.(refresh)
    const changed = () => setFull(document.fullscreenElement === surface)
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || !e.deltaY || e.target !== video) return
      e.preventDefault()
      volume(video.volume - Math.sign(e.deltaY) * 0.05)
      show()
    }
    const key = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || (e.target as Element).closest('button,input,select')) return
      switch (e.key.toLowerCase()) {
        case 'k': case ' ': toggle(); break
        case 'm': video.muted = !video.muted; break
        case 'f': fullscreen(); break
        case 'arrowleft': rewind(); break
        case 'arrowright': seek(video.currentTime + 10); break
        case 'arrowup': volume(video.volume + 0.05); break
        case 'arrowdown': volume(video.volume - 0.05); break
        default: return
      }
      e.preventDefault()
      show()
    }
    const events = ['play', 'pause', 'playing', 'waiting', 'volumechange', 'durationchange', 'timeupdate', 'progress', 'seeked', 'loadedmetadata', 'ended']
    for (const name of events) video.addEventListener(name, refresh)
    surface.addEventListener('pointermove', show)
    surface.addEventListener('focusin', show)
    surface.addEventListener('keydown', key)
    surface.addEventListener('wheel', wheel, { passive: false })
    document.addEventListener('fullscreenchange', changed)
    refresh()
    show()
    return () => {
      clearTimeout(timer)
      unsubscribe?.()
      for (const name of events) video.removeEventListener(name, refresh)
      surface.removeEventListener('pointermove', show)
      surface.removeEventListener('focusin', show)
      surface.removeEventListener('keydown', key)
      surface.removeEventListener('wheel', wheel)
      document.removeEventListener('fullscreenchange', changed)
    }
  }, [video, stream])

  const silent = state.muted || state.volume === 0
  const icon = state.paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />
  const label = state.paused ? 'Play' : 'Pause'
  const time = stream.live ? state.behind ? '-' + clock(state.end - state.pos) : 'Live'
    : clock(state.pos - state.start) + ' / ' + clock(state.end - state.start)
  return <>
    {state.waiting && <span class="buffering" role="status" aria-label="Buffering" />}
    {state.paused && <button class="center-play" onClick={toggle} aria-label="Resume playback"><Play fill="currentColor" /></button>}
    <div class="controls" data-quiet={hidden && !state.paused || undefined}>
      <input type="range" aria-label="Playback position" aria-valuetext={time} min={state.start} max={state.end} step="0.1"
        disabled={state.end <= state.start} value={clamp(state.pos, state.start, state.end)}
        style={{ '--played': state.played + '%', '--loaded': state.loaded + '%' }}
        onInput={event => seek(event.currentTarget.valueAsNumber)} />
      <div class="control-row">
        <button aria-label={label} title={label} onClick={toggle}>{icon}</button>
        <button aria-label="Rewind up to 10 seconds" title="Rewind up to 10 seconds" disabled={state.back === undefined} onClick={rewind}>
          <RotateCcw />
        </button>
        <button aria-label={silent ? 'Unmute' : 'Mute'} title={silent ? 'Unmute' : 'Mute'} onClick={() => {
          if (!video.volume) video.volume = 0.5
          video.muted = !silent
        }}>{silent ? <VolumeX /> : state.volume < 0.5 ? <Volume1 /> : <Volume2 />}</button>
        <input type="range" aria-label="Volume" min="0" max="1" step="0.01" value={silent ? 0 : state.volume}
          onInput={event => volume(event.currentTarget.valueAsNumber)} />
        {stream.live ? <button class="edge" data-live={!state.behind || undefined} disabled={state.live === undefined}
          onClick={goLive} aria-label={state.behind ? 'Go live' : 'Live'}>
          {state.behind ? time + ' · Go live' : 'LIVE'}
        </button> : <span class="playtime">{time}</span>}
        <span class="spacer" />
        {stream.levels.length > 1 && <select aria-label="Quality" value={quality} onChange={event => {
          const index = Number(event.currentTarget.value)
          setQuality(index)
          stream.quality(index)
        }}>
          <option value="-1">Auto</option>
          {stream.levels.map((name, index) => <option key={index} value={index}>{name}</option>)}
        </select>}
        {document.pictureInPictureEnabled && <button class="pip" title="Picture in picture" aria-label="Picture in picture"
          onClick={() => {
            if (document.pictureInPictureElement === video) void document.exitPictureInPicture().catch(() => {})
            else void video.requestPictureInPicture().catch(() => {})
          }}><PictureInPicture2 /></button>}
        <button class="theater-toggle" aria-label="Theater mode" title="Theater mode" aria-pressed={theater} onClick={toggleTheater}><RectangleHorizontal /></button>
        {document.fullscreenEnabled && <button aria-label={full ? 'Exit fullscreen' : 'Fullscreen'} onClick={fullscreen}>
          {full ? <Minimize /> : <Maximize />}</button>}
      </div>
    </div>
  </>
}
