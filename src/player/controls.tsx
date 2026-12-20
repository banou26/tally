import type { StreamControls, TrackSetting } from './engine'
import type { PlayerAudio } from './audio'
import type { Preferences } from '../chat/preferences'
import { PLAYBACK_RATES } from '../preferences'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ChevronLeft, ChevronRight, Maximize, Minimize, Minimize2, Music, Pause, PictureInPicture2, Play, RectangleHorizontal, RotateCcw, Settings, Volume1, Volume2, VolumeX } from 'lucide-preact'
import { clock, replayTargets, seekWindow } from '../replay'
import { SLEEP_PRESETS, formatSleepRemaining, sleepLabel } from './sleep-timer'
import type { VodStoryboard } from './storyboard'
import { storyboardFrameAt } from './storyboard'
import { VideoStats } from './video-stats'
import { AmbientSettings, type AmbientOptions } from './ambient'
import { IdentifyMusic, useAutomaticMusic } from './identify-music'

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi))

// hls.js listens to native text track changes. A single list covers its WebVTT tracks and
// in-band captions, which the browser can otherwise switch on at the same time.
const captionOptions = (video: HTMLVideoElement): TrackSetting | undefined => {
  const tracks = Array.from(video.textTracks).filter(t => t.kind === 'subtitles' || t.kind === 'captions')
  if (!tracks.length) return
  const selected = tracks.findIndex(t => t.mode === 'showing')
  for (const [i, track] of tracks.entries()) {
    if (track.mode === 'showing' && i !== selected) track.mode = 'disabled'
  }
  return {
    label: 'Captions',
    names: tracks.map(t => (t.label || t.language || 'Subtitles') + (t.kind === 'captions' ? ' (CC)' : '')),
    defaultName: 'Off',
    selected,
    choose: index => {
      for (const [i, track] of tracks.entries()) track.mode = i === index ? 'showing' : 'disabled'
    },
  }
}

const snapshot = (video: HTMLVideoElement, stream: StreamControls, audio: PlayerAudio) => {
  const output = audio.output(video)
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
    paused: video.paused, muted: output.muted, volume: output.volume, waiting: video.readyState < 3 && !video.paused,
    back: stream.live ? jumps?.back : pos > start ? Math.max(start, pos - 10) : undefined,
    live: jumps?.live,
    behind: stream.live && end - pos >= 1,
  }
}

const choices = {
  clickVideo: 'Click video to play or pause',
  autoTheater: 'Start in theater mode',
}
type Options = Pick<Preferences, keyof typeof choices | 'theater' | 'liveDuringBreaks'>
/** Playback preferences owned by the current app tab. */
export type PlayerSettings = {
  prefs: Options
  change: (patch: Partial<Options>) => void
  ambient: AmbientOptions
  onAmbient: (next: AmbientOptions) => void
  minimize?: () => void
  restore?: () => void
  lowLatency?: boolean
  onLowLatency?: (enabled: boolean) => void
  playbackRate?: number
  onPlaybackRate?: (rate: number) => void
  keepPlaying?: boolean
  onKeepPlaying?: (enabled: boolean) => void
}

type Props = PlayerSettings & {
  video: HTMLVideoElement
  picture?: HTMLVideoElement
  stream: StreamControls
  audio: PlayerAudio
  hasPreview: boolean
  allowAutomaticMusic: boolean
  storyboard?: VodStoryboard
}

/** Keep the main watch page independent of playback events. All clock and control state stays here. */
export const Controls = ({ video, picture, stream, audio, prefs, change, ambient, onAmbient, minimize, restore, hasPreview, allowAutomaticMusic,
  storyboard, onLowLatency, onPlaybackRate, keepPlaying, onKeepPlaying }: Props) => {
  const mini = useRef(minimize)
  mini.current = restore ?? minimize
  const [state, setState] = useState(() => snapshot(video, stream, audio))
  const [full, setFull] = useState(false)
  const [options, setOptions] = useState<'main' | 'advanced'>()
  const [musicOpen, setMusicOpen] = useState(false)
  const automatic = useAutomaticMusic(video, audio, stream, allowAutomaticMusic)
  const [stats, setStats] = useState(false)
  const backToAdvanced = useRef(false)
  const back = () => { backToAdvanced.current = true; setOptions('main') }
  const button = useRef<HTMLButtonElement>(null)
  const musicButton = useRef<HTMLButtonElement>(null)
  const volume = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [tracks, setTracks] = useState<TrackSetting[]>([])
  const drag = useRef<{ id: number, start: number, end: number, left: number, width: number } | undefined>(undefined)
  const [preview, setPreview] = useState<number>()
  const [hover, setHover] = useState<number>()
  const [keyboardSeek, setKeyboardSeek] = useState(false)
  const [brokenSprite, setBrokenSprite] = useState('')
  const [sleepMinutes, setSleepMinutes] = useState(0)
  const [sleepEnd, setSleepEnd] = useState<number>()
  const [sleepRemaining, setSleepRemaining] = useState(0)
  const [sleepNotice, setSleepNotice] = useState(false)
  const [bezel, setBezel] = useState<{ kind: 'play' | 'pause' | 'muted' | 'unmuted', id: number }>()
  const bezelTimer = useRef<number | undefined>(undefined)
  const bezelSeq = useRef(0)
  useEffect(() => setBrokenSprite(''), [storyboard])
  useEffect(() => {
    const clearNotice = () => setSleepNotice(false)
    video.addEventListener('play', clearNotice)
    return () => video.removeEventListener('play', clearNotice)
  }, [video])
  useEffect(() => {
    if (sleepEnd === undefined) return
    let stopped = false
    const fire = () => {
      if (stopped) return
      stopped = true
      video.pause()
      setSleepMinutes(0)
      setSleepEnd(undefined)
      setSleepRemaining(0)
      setSleepNotice(true)
      setHidden(false)
    }
    const tick = () => {
      if (stopped) return
      const left = sleepEnd - Date.now()
      if (left <= 0) return fire()
      setSleepRemaining(left)
    }
    tick()
    const interval = setInterval(tick, 1000)
    const finish = setTimeout(fire, Math.max(0, sleepEnd - Date.now()))
    return () => {
      stopped = true
      clearInterval(interval)
      clearTimeout(finish)
    }
  }, [video, sleepEnd])
  const selectSleep = (minutes: number) => {
    setSleepNotice(false)
    setSleepMinutes(minutes)
    if (!minutes) {
      setSleepEnd(undefined)
      setSleepRemaining(0)
      return
    }
    const ms = minutes * 60_000
    setSleepEnd(Date.now() + ms)
    setSleepRemaining(ms)
  }
  const showBezel = (kind: 'play' | 'pause' | 'muted' | 'unmuted') => {
    clearTimeout(bezelTimer.current)
    setBezel({ kind, id: ++bezelSeq.current })
    bezelTimer.current = window.setTimeout(() => setBezel(undefined), 450)
  }
  const pointerTime = (x: number) => {
    const { left, width, start, end } = drag.current!
    return start + clamp((x - left) / width, 0, 1) * (end - start)
  }
  const finishDrag = (id: number, value?: number) => {
    if (drag.current?.id !== id) return
    drag.current = undefined
    setPreview(undefined)
    if (value !== undefined) seek(value)
  }
  const refreshTracks = () => {
    const available = stream.settings?.() ?? []
    const captions = captionOptions(video)
    if (captions) available.push(captions)
    setTracks(available)
  }
  const [hidden, setHidden] = useState(false)
  const toggle = () => {
    if (video.paused) void video.play().catch(() => setState(snapshot(video, stream, audio)))
    else video.pause()
  }
  const mute = () => audio.toggle(video)
  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void video.parentElement?.requestFullscreen?.().catch(() => {})
  }
  const seek = (value: number) => {
    const range = seekWindow(video, stream.live, stream.window())
    if (range && Number.isFinite(value)) video.currentTime = clamp(value, range.start, range.end)
  }
  const rewind = () => {
    const destination = snapshot(video, stream, audio).back
    if (destination !== undefined) seek(destination)
  }
  const goLive = () => {
    const destination = snapshot(video, stream, audio).live
    if (destination === undefined) return
    video.currentTime = destination
    if (video.paused) toggle()
  }

  // Install shortcuts with the first controls. A key press immediately after paint must work.
  useLayoutEffect(() => {
    const surface = video.parentElement!
    const volumeControl = volume.current!
    let timer: ReturnType<typeof setTimeout>
    const show = () => {
      setHidden(false)
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!video.paused && !surface.querySelector(':focus-visible')) setHidden(true)
      }, 2600)
    }
    const refresh = () => setState(snapshot(video, stream, audio))
    const unsubscribe = stream.onChange?.(() => {
      refresh()
      refreshTracks()
    })
    const trackEvents = ['addtrack', 'removetrack', 'change']
    for (const event of trackEvents) video.textTracks.addEventListener(event, refreshTracks)
    const changed = () => setFull(document.fullscreenElement === surface)
    let distance = 0
    let lastScroll = 0
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      e.preventDefault()
      // A trackpad can emit dozens of tiny deltas for a single wheel step.
      if (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL) {
        if (e.timeStamp - lastScroll > 250 || Math.sign(distance) !== Math.sign(e.deltaY)) distance = 0
        lastScroll = e.timeStamp
        distance += e.deltaY
        if (Math.abs(distance) < 50) return
        distance = 0
      }
      audio.step(video, -Math.sign(e.deltaY))
      show()
    }
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        (e.target as Element).closest?.('button,input,select,textarea,a,[contenteditable=true],[role=log],dialog,.chat') ||
        document.querySelector('dialog[open], .player-settings, .music-panel, .chat-panel, .emote-picker, .flyout')) return
      const lower = e.key.toLowerCase()
      if (e.repeat && ['k', ' ', 'f', 'i', 'm', 'c'].includes(lower)) return
      // Directory scrolling stays with the page unless the viewer focuses the mini player.
      if (surface.closest('.mini') && !surface.contains(e.target as Node) && lower !== 'i') return
      switch (lower) {
        case 'i':
          if (!mini.current || document.fullscreenElement) return
          mini.current()
          break
        case 'k': case ' ': {
          const intent = video.paused ? 'play' : 'pause'
          toggle()
          showBezel(intent)
          break
        }
        case 'm': {
          mute()
          const out = audio.output(video)
          showBezel(out.muted || out.volume === 0 ? 'muted' : 'unmuted')
          break
        }
        case 'f': fullscreen(); break
        case 'c': {
          const captions = captionOptions(video)
          if (!captions || !captions.names.length) return
          captions.choose(captions.selected >= 0 ? -1 : 0)
          refreshTracks()
          break
        }
        case 'j': case 'arrowleft': rewind(); break
        case 'l': case 'arrowright': seek(video.currentTime + 10); break
        case 'arrowup': audio.step(video, 1); break
        case 'arrowdown': audio.step(video, -1); break
        default:
          if (!/^[0-9]$/.test(lower) || stream.live || !Number.isFinite(video.duration) || video.duration <= 0) return
          seek(video.duration * (Number(lower) / 10))
          break
      }
      e.preventDefault()
      show()
    }
    const events = ['play', 'pause', 'playing', 'waiting', 'volumechange', 'ratechange', 'durationchange', 'timeupdate', 'progress', 'seeked', 'loadedmetadata', 'ended']
    for (const name of events) video.addEventListener(name, refresh)
    surface.addEventListener('pointerdown', show)
    surface.addEventListener('pointermove', show)
    surface.addEventListener('focusin', show)
    document.addEventListener('keydown', key)
    volumeControl.addEventListener('wheel', wheel, { passive: false })
    document.addEventListener('fullscreenchange', changed)
    refresh()
    refreshTracks()
    show()
    return () => {
      clearTimeout(timer)
      clearTimeout(bezelTimer.current)
      unsubscribe?.()
      for (const event of trackEvents) video.textTracks.removeEventListener(event, refreshTracks)
      for (const name of events) video.removeEventListener(name, refresh)
      surface.removeEventListener('pointerdown', show)
      surface.removeEventListener('pointermove', show)
      surface.removeEventListener('focusin', show)
      document.removeEventListener('keydown', key)
      volumeControl.removeEventListener('wheel', wheel)
      document.removeEventListener('fullscreenchange', changed)
    }
  }, [video, stream, audio])

  useLayoutEffect(() => {
    if (restore) {
      setOptions(undefined)
      setMusicOpen(false)
      return
    }
    if (!options) return
    const outside = (event: Event) => {
      const node = event.target as Node
      // A pointer press on the settings trigger can focus its containing player before the click.
      if (event.type === 'focusin' && node === video.parentElement) return
      if (!menu.current?.contains(node) && !button.current?.contains(node)) setOptions(undefined)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft' && options === 'advanced') {
        event.preventDefault()
        back()
        return
      }
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOptions(undefined)
      button.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    // A compact recording menu can be taller than the picture. Scroll the menu, not the page.
    const panel = menu.current!
    panel.scrollTop = backToAdvanced.current ? panel.scrollHeight : 0
    const first = backToAdvanced.current ? '.advanced-open' : 'select, input'
    backToAdvanced.current = false
    panel.querySelector<HTMLElement>(first)?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [options, video, !!restore])

  const silent = state.muted || state.volume === 0
  const icon = state.paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />
  const label = state.paused ? 'Play' : 'Pause'
  const { start, end } = drag.current ?? state
  const pos = clamp(preview ?? state.pos, start, end)
  const played = preview === undefined || end <= start ? state.played : 100 * (pos - start) / (end - start)
  const time = stream.live ? end - pos >= 1 ? '-' + clock(end - pos) : 'Live'
    : clock(pos - start) + ' / ' + clock(end - start)
  const tip = preview === undefined ? hover : played / 100
  const hoverLabel = tip === undefined ? ''
    : stream.live ? (1 - tip) * (end - start) < 1 ? 'Live' : '-' + clock((1 - tip) * (end - start)) : clock(tip * (end - start))
  const frame = !stream.live && tip !== undefined && end > start && storyboard
    ? storyboardFrameAt(storyboard, tip * (end - start)) : undefined
  const scale = frame ? Math.min(1, 176 / frame.width) : 0
  const thumbWidth = frame ? frame.width * scale : 0
  const thumbHeight = frame ? frame.height * scale : 0
  return <>
    {state.waiting && <span class="buffering" role="status" aria-label="Buffering" />}
    {sleepNotice && <span class="sleep-notice" role="status">Sleep timer paused playback</span>}
    {bezel && <span key={bezel.id} class="player-bezel" aria-hidden="true">
      {bezel.kind === 'play' ? <Play fill="currentColor" /> :
        bezel.kind === 'pause' ? <Pause fill="currentColor" /> :
          bezel.kind === 'muted' ? <VolumeX /> : <Volume2 />}
    </span>}
    {state.paused && <button class="center-play" onClick={toggle} aria-label="Resume playback"><Play fill="currentColor" /></button>}
    {stats && !restore && <VideoStats video={video} stream={stream} close={() => {
      setStats(false)
      button.current?.focus({ preventScroll: true })
    }} />}
    {(options || musicOpen) && !restore && <div class="settings-backdrop" aria-hidden="true" />}
    {musicOpen && !restore && <IdentifyMusic open={musicOpen} close={() => setMusicOpen(false)} automatic={automatic}
      trigger={musicButton} video={video} output={() => {
        const current = audio.output(video)
        return current instanceof HTMLVideoElement ? current : undefined
      }} />}
    {options && !restore && <div class="player-settings" ref={menu} tabIndex={-1} role="group"
      aria-label={options === 'advanced' ? 'Advanced settings' : 'Playback options'}>
      {options === 'advanced' ? <>
        <button type="button" class="advanced-back" aria-label="Back" title="Back" onClick={back}>
          <ChevronLeft size={19} />Advanced
        </button>
        {stream.live && stream.setLowLatency && <label>Low Latency
          <input type="checkbox" checked={stream.lowLatency} onChange={event => {
            const enabled = event.currentTarget.checked
            stream.setLowLatency?.(enabled)
            onLowLatency?.(enabled)
            setState(snapshot(video, stream, audio))
          }} />
        </label>}
        {stream.live && hasPreview && <label>Live during breaks
          <input type="checkbox" checked={prefs.liveDuringBreaks}
            onChange={event => change({ liveDuringBreaks: event.currentTarget.checked })} />
        </label>}
        {minimize && onKeepPlaying && <label title="Keep playing in Browse">Mini Player
          <input type="checkbox" checked={keepPlaying} onChange={event => onKeepPlaying(event.currentTarget.checked)} />
        </label>}
        <label>Sleep timer
          <select aria-label="Sleep timer" value={sleepMinutes}
            onChange={event => selectSleep(Number(event.currentTarget.value))}>
            {SLEEP_PRESETS.map(minutes => <option key={minutes} value={minutes}>{sleepLabel(minutes)}</option>)}
          </select>
        </label>
        {sleepEnd !== undefined && <span class="sleep-remaining" role="status">
          Pauses in {formatSleepRemaining(sleepRemaining)}
        </span>}
        <label>Video Stats<input type="checkbox" checked={stats} onChange={event => {
          setStats(event.currentTarget.checked)
          setOptions(undefined)
          button.current?.focus({ preventScroll: true })
        }} /></label>
      </> : <>
        {tracks.map(track => <label key={track.label}>{track.label}
          <select aria-label={track.label} value={track.selected} onChange={event => {
            track.choose(Number(event.currentTarget.value))
            refreshTracks()
          }}>
            {track.defaultName && <option value="-1">{track.defaultName}</option>}
            {track.names.map((name, index) => <option key={index} value={index}>{name}</option>)}
          </select>
        </label>)}
        {!stream.live && <label>Playback speed
          <select aria-label="Playback speed" value={video.playbackRate}
            onChange={event => {
              const rate = Number(event.currentTarget.value)
              video.playbackRate = rate
              onPlaybackRate?.(rate)
            }}>
            {PLAYBACK_RATES.map(n => <option key={n} value={n}>{n === 1 ? 'Normal' : n + '×'}</option>)}
          </select>
        </label>}
        {(Object.keys(choices) as (keyof typeof choices)[]).map(key =>
          <label key={key}>{choices[key]}<input type="checkbox" checked={prefs[key]}
            onChange={event => change({ [key]: event.currentTarget.checked })} /></label>)}
        <AmbientSettings options={ambient} change={onAmbient} />
        <button class="advanced-open" type="button" onClick={() => setOptions('advanced')}
          onKeyDown={event => { if (event.key === 'ArrowRight') setOptions('advanced') }}>
          Advanced<ChevronRight size={18} />
        </button>
      </>}
    </div>}
    <div class="controls" data-quiet={hidden && !options && !musicOpen && !state.paused && preview === undefined || undefined}>
      <div class="control-row">
        <button aria-label={label} title={label} onClick={toggle}>{icon}</button>
        <button aria-label="Rewind up to 10 seconds" title="Rewind up to 10 seconds" disabled={state.back === undefined} onClick={rewind}>
          <RotateCcw />
        </button>
        <div class="volume-control" ref={volume}>
          <button aria-label={silent ? 'Unmute' : 'Mute'} title={silent ? 'Unmute' : 'Mute'} onClick={mute}>
            {silent ? <VolumeX /> : state.volume < 0.5 ? <Volume1 /> : <Volume2 />}
          </button>
          <input type="range" aria-label="Volume" min="0" max="1" step="0.01" value={silent ? 0 : state.volume}
            onInput={event => audio.set(video, event.currentTarget.valueAsNumber)} />
        </div>
        {stream.live && preview === undefined ? <button class="edge" data-live={!state.behind || undefined} disabled={state.live === undefined}
          onClick={goLive} aria-label={state.behind ? 'Go live' : 'Live'}>
          {state.behind ? time + ' · Go live' : 'LIVE'}
        </button> : <span class="playtime">{time}</span>}
        <span class="spacer" />
        {!restore && <button ref={musicButton} type="button" class="identify-music" aria-label="Identify music"
          title={automatic.song || (automatic.service ? 'Automatic recognition on' : 'Identify music')}
          aria-expanded={musicOpen} onClick={() => { setOptions(undefined); setMusicOpen(open => !open) }}>
          <Music />
          {automatic.service && <span class="now-playing" role="status">{automatic.song || 'Auto'}</span>}
        </button>}
        {!restore && <button ref={button} aria-label="Player settings" title="Player settings"
          aria-expanded={!!options} onClick={() => { setMusicOpen(false); setOptions(options ? undefined : 'main') }}><Settings /></button>}
        {minimize && !full && <button class="mini-mode" title="Mini player (I)" aria-label="Mini player" onClick={minimize}><Minimize2 /></button>}
        {document.pictureInPictureEnabled && !restore && <button class="pip" title="Picture in picture" aria-label="Picture in picture"
          onClick={() => {
            const floating = document.pictureInPictureElement
            if (floating && video.parentElement?.contains(floating)) void document.exitPictureInPicture().catch(() => {})
            else void (picture ?? video).requestPictureInPicture().catch(() => {})
          }}><PictureInPicture2 /></button>}
        {!restore && !full && <button class="theater-toggle" aria-label="Theater mode" title="Theater mode (Alt + T)" aria-pressed={prefs.theater}
          onClick={() => change({ theater: !prefs.theater })}><RectangleHorizontal /></button>}
        {document.fullscreenEnabled && <button aria-label={full ? 'Exit fullscreen' : 'Fullscreen'} onClick={fullscreen}>
          {full ? <Minimize /> : <Maximize />}</button>}
      </div>
      {tip !== undefined && !options && end > start && (frame && frame.url !== brokenSprite ? <div aria-hidden="true" class="seek-preview"
        style={{ left: 'clamp(96px, ' + tip * 100 + '%, 100% - 96px)' }}>
        <div class="seek-thumb" style={{ width: thumbWidth + 'px', height: thumbHeight + 'px' }}>
          <img alt="" referrerPolicy="no-referrer" src={frame.url}
            style={{
              width: frame.cols * thumbWidth + 'px',
              height: 'auto',
              transform: 'translate(' + -(frame.col * thumbWidth) + 'px, ' + -(frame.row * thumbHeight) + 'px)',
            }}
            onError={() => setBrokenSprite(frame.url)} />
        </div>
        <span class="seek-preview-time">{hoverLabel}</span>
      </div> : <span aria-hidden="true" class="hover-time"
        style={{ left: 'clamp(50px, ' + tip * 100 + '%, 100% - 50px)' }}>{hoverLabel}</span>)}
      <input type="range" aria-label="Playback position" aria-valuetext={time} min={start} max={end} step="0.1"
        disabled={end <= start} value={pos}
        data-seeking={preview !== undefined ? 'drag' : keyboardSeek ? 'keyboard' : undefined}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0 || drag.current) return
          const input = event.currentTarget
          const { left, width } = input.getBoundingClientRect()
          if (!width) return
          event.preventDefault()
          input.focus({ preventScroll: true })
          // Hold the scale still while the live playlist moves. Recheck its bounds on release.
          drag.current = { id: event.pointerId, start, end, left, width }
          input.setPointerCapture(event.pointerId)
          setKeyboardSeek(false)
          setHover(undefined)
          setPreview(pointerTime(event.clientX))
        }}
        onPointerMove={event => {
          if (drag.current?.id === event.pointerId) setPreview(pointerTime(event.clientX))
          else if (event.pointerType === 'mouse') {
            const { left, width } = event.currentTarget.getBoundingClientRect()
            if (width) setHover(clamp((event.clientX - left) / width, 0, 1))
          }
        }}
        onPointerLeave={() => setHover(undefined)}
        onPointerUp={event => {
          if (drag.current?.id === event.pointerId) finishDrag(event.pointerId, pointerTime(event.clientX))
        }}
        onInput={event => { if (!drag.current) seek(event.currentTarget.valueAsNumber) }}
        onBlur={() => setKeyboardSeek(false)}
        onKeyDown={event => {
          if (event.key === 'Escape' && drag.current) finishDrag(drag.current.id)
          if (event.key.startsWith('Arrow') || ['Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) setKeyboardSeek(true)
        }}
        onPointerCancel={event => finishDrag(event.pointerId)}
        onLostPointerCapture={event => finishDrag(event.pointerId)} />
      <span class="seek-track" aria-hidden="true" style={{ '--played': played + '%', '--loaded': state.loaded + '%' }} />
    </div>
  </>
}
