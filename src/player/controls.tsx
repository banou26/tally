import type { StreamControls, TrackSetting } from './engine'
import type { PlayerAudio } from './audio'
import type { Preferences } from '../chat/preferences'
import type { Chapter } from '../catalog'
import { PLAYBACK_RATES } from '../preferences'
import { usePlayer } from '@banou/media-player'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ArrowRightLeft, Bookmark, Captions, ChevronDown, ChevronLeft, ChevronRight, CornerUpLeft, FastForward, ListVideo, Maximize, MessageSquare, Minimize, Minimize2, Music, Pause, PictureInPicture2, Play, Radio, RectangleHorizontal, RotateCcw, Scissors, Settings, Volume1, Volume2, VolumeX } from 'lucide-preact'
import { openFromButton } from '../sheet'
import { clock, replayTargets, seekWindow } from '../replay'
import { SLEEP_PRESETS, formatSleepRemaining, sleepLabel } from './sleep-timer'
import type { VodStoryboard } from './storyboard'
import { storyboardFrameAt } from './storyboard'
import { VideoStats } from './video-stats'
import { AmbientSettings, type AmbientOptions } from './ambient'
import { IdentifyMusic, useAutomaticMusic } from './identify-music'
import { ChapterMenu, LiveTiming, QualityMenu, SaveMoment, SwitchChannels, qualityLabel, type WatchTools } from './watch-tools'

export type { WatchTools } from './watch-tools'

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
    muted: output.muted, volume: output.volume,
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
  chapters?: Chapter[]
  fullscreenChat?: { shown: boolean, toggle: () => void }
  openOverlay?: () => void
  watchTools?: WatchTools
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
  title?: string
  recording: boolean
  video: HTMLVideoElement
  picture?: HTMLVideoElement
  stream: StreamControls
  audio: PlayerAudio
  hasPreview: boolean
  allowAutomaticMusic: boolean
  storyboard?: VodStoryboard
}

/** Keep the main watch page independent of playback events. All clock and control state stays here. */
export const Controls = ({ video, picture, stream, recording, audio, prefs, change, ambient, onAmbient, minimize, restore, hasPreview, allowAutomaticMusic,
  storyboard, chapters, title, watchTools, fullscreenChat, openOverlay, onLowLatency, onPlaybackRate, keepPlaying, onKeepPlaying }: Props) => {
  const mini = useRef(minimize)
  mini.current = restore ?? minimize
  const player = usePlayer()
  const { paused, waiting, fullscreen: full, playbackRate, userActive } = usePlayer(state => ({
    paused: state.paused, waiting: state.waiting, fullscreen: state.fullscreen,
    playbackRate: state.playbackRate, userActive: state.userActive,
  }))
  const [state, setState] = useState(() => snapshot(video, stream, audio))
  const [options, setOptions] = useState<'main' | 'advanced'>()
  const [musicOpen, setMusicOpen] = useState(false)
  const [tool, setTool] = useState<'switch' | 'quality' | 'moment' | 'timing' | 'chapters'>()
  const chapterButton = useRef<HTMLButtonElement>(null)
  const closeTool = () => setTool(undefined)
  const bookmark = useRef<HTMLButtonElement>(null)
  const switcher = useRef<HTMLButtonElement>(null)
  const canSwitch = stream.live && !!watchTools?.viewpoints && !!watchTools.switchTo
  useLayoutEffect(() => {
    if (!canSwitch && tool === 'switch') closeTool()
  }, [canSwitch, tool])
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
  const wakePress = useRef(false)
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
      player.pause()
      setSleepMinutes(0)
      setSleepEnd(undefined)
      setSleepRemaining(0)
      setSleepNotice(true)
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
  }, [player, sleepEnd])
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
  const markerAt = (position: number, start: number, end: number, width: number) => {
    const x = width * (position - start) / (end - start)
    let nearest
    let limit = 5
    for (const point of sections) {
      const distance = Math.abs(x - width * (point.time - start) / (end - start))
      if (distance <= limit) {
        nearest = { name: point.label, position: point.time }
        limit = distance
      }
    }
    for (const mark of markers) {
      const left = clamp(width * (mark.position - start) / (end - start), 10, width - 10)
      const distance = Math.abs(x - left)
      if (distance <= limit) {
        nearest = mark
        limit = distance
      }
    }
    return nearest
  }
  const pointerTime = (x: number) => {
    const { left, width, start, end } = drag.current!
    const time = start + clamp((x - left) / width, 0, 1) * (end - start)
    if (time === start || time === end) return time
    return markerAt(time, start, end, width)?.position ?? time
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
  const toggle = () => {
    if (video.paused) void player.play().catch(() => {})
    else player.pause()
  }
  const mute = () => audio.toggle(video)
  const fullscreen = () => { void player.toggleFullscreen().catch(() => {}) }
  const pip = () => {
    const floating = document.pictureInPictureElement
    if (floating && video.parentElement?.contains(floating)) void document.exitPictureInPicture().catch(() => {})
    else void (picture ?? video).requestPictureInPicture().catch(() => {})
  }
  const fromSettings = (open?: () => void) => {
    button.current?.focus({ preventScroll: true })
    setOptions(undefined)
    open?.()
  }
  const toggleCaptions = () => {
    const captions = captionOptions(video)
    if (!captions?.names.length) return false
    captions.choose(captions.selected >= 0 ? -1 : 0)
    refreshTracks()
    return true
  }
  const seek = (value: number) => {
    const range = seekWindow(video, stream.live, stream.window())
    if (range && Number.isFinite(value)) void player.seek(clamp(value, range.start, range.end))
  }
  const rewind = () => {
    const destination = snapshot(video, stream, audio).back
    if (destination !== undefined) seek(destination)
  }
  const goLive = () => {
    const destination = snapshot(video, stream, audio).live
    if (destination === undefined) return
    void player.seek(destination)
    if (video.paused) toggle()
  }

  // Install shortcuts with the first controls. A key press immediately after paint must work.
  useLayoutEffect(() => {
    const surface = video.parentElement!
    const volumeControl = volume.current!
    const show = () => { if (!player.controlsVisible) player.toggleControls() }
    const refresh = () => setState(snapshot(video, stream, audio))
    const unsubscribe = stream.onChange?.(() => {
      refresh()
      refreshTracks()
    })
    const trackEvents = ['addtrack', 'removetrack', 'change']
    for (const event of trackEvents) video.textTracks.addEventListener(event, refreshTracks)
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
      const lower = e.key.toLowerCase()
      const target = e.target as Element
      if (lower === 'i' && mini.current && !e.defaultPrevented && !e.isComposing && !e.repeat &&
        !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.fullscreenElement &&
        (target.closest?.('.player-settings') || target.closest?.('.watch.mini')) &&
        !target.closest?.('select, textarea, [contenteditable=true], input:not([type=checkbox],[type=range])')) {
        e.preventDefault()
        mini.current()
        return
      }
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        target.closest?.('button,input,select,textarea,a,[contenteditable=true],[role=log],dialog,.chat') ||
        document.querySelector('dialog[open], .player-settings, .music-panel, .chat-panel, .emote-picker, .flyout')) return
      if (e.repeat && ['k', ' ', 'f', 'i', 'm', 'c', 's', 'b'].includes(lower)) return
      // Directory scrolling stays with the page unless the viewer focuses the mini player.
      if (surface.closest('.mini') && (lower === 'f' || !surface.contains(target) && lower !== 'i')) return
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
        case 'c':
          if (!toggleCaptions()) return
          break
        case 'b':
          if (!bookmark.current) return
          bookmark.current.click()
          break
        case 's':
          if (!switcher.current) return
          switcher.current.click()
          break
        case 'j': rewind(); break
        case 'arrowleft':
          if (recording) seek(video.currentTime - 15)
          else rewind()
          break
        case 'l':
          if (stream.live) goLive()
          else seek(video.currentTime + 10)
          break
        case 'arrowright': seek(video.currentTime + (recording ? 15 : 10)); break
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
    const events = ['volumechange', 'durationchange', 'timeupdate', 'progress', 'seeked', 'loadedmetadata', 'ended']
    for (const name of events) video.addEventListener(name, refresh)
    document.addEventListener('keydown', key)
    volumeControl.addEventListener('wheel', wheel, { passive: false })
    refresh()
    refreshTracks()
    return () => {
      clearTimeout(bezelTimer.current)
      unsubscribe?.()
      for (const event of trackEvents) video.textTracks.removeEventListener(event, refreshTracks)
      for (const name of events) video.removeEventListener(name, refresh)
      document.removeEventListener('keydown', key)
      volumeControl.removeEventListener('wheel', wheel)
    }
  }, [video, stream, audio, player, recording])

  useLayoutEffect(() => {
    if (restore) {
      setOptions(undefined)
      setMusicOpen(false)
      closeTool()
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
  const icon = paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />
  const label = paused ? 'Play' : 'Pause'
  const { start, end } = drag.current ?? state
  const sections = !stream.live && !restore && end > start
    ? chapters?.filter(point => point.time >= start && point.time < end) ?? [] : []
  const chapter = sections.findLast(point => point.time <= state.pos)
  const divisions = sections.filter(point => point.time > start)
  const breaks = () => divisions.map(point => <span key={point.time} class="chapter-break"
    style={{ left: 100 * (point.time - start) / (end - start) + '%' }} />)
  const markers = end > start && !restore ? watchTools?.markers?.filter(mark =>
    mark.position >= start && mark.position <= end && (!stream.live || !state.behind || mark.position <= state.pos)) ?? [] : []
  const quality = tracks.find(track => track.label === 'Quality')
  const captions = tracks.find(track => track.label === 'Captions')
  const previous = stream.live ? watchTools?.previous : undefined
  const pos = clamp(preview ?? state.pos, start, end)
  const played = preview === undefined || end <= start ? state.played : 100 * (pos - start) / (end - start)
  const delay = end - (preview ?? state.pos)
  const time = stream.live ? delay >= 1 ? '-' + clock(delay) : 'Live'
    : clock(pos - start) + ' / ' + clock(end - start)
  const tip = preview === undefined ? hover : played / 100
  const marker = tip !== undefined && markers.length ? markerAt(start + tip * (end - start), start, end, video.parentElement!.clientWidth) : undefined
  const instant = marker?.position ?? start + (tip ?? 0) * (end - start)
  const pointName = marker?.name ?? sections.findLast(point => point.time <= instant)?.label
  const hoverLabel = stream.live ? end - instant < 1 ? 'Live' : '-' + clock(end - instant) : clock(instant - start)
  const frame = !stream.live && tip !== undefined && end > start && storyboard
    ? storyboardFrameAt(storyboard, instant - start) : undefined
  const scale = frame ? Math.min(1, 176 / frame.width) : 0
  const thumbWidth = frame ? frame.width * scale : 0
  const thumbHeight = frame ? frame.height * scale : 0
  // A stationary mouse should fade even when paused. Keep the touch controls
  // available on a paused frame, as well as any open panel or active scrub.
  const quiet = !restore && !userActive && !options && !musicOpen && !tool && preview === undefined &&
    (!paused || matchMedia('(hover: hover)').matches)
  return <>
    {waiting && <span class="buffering" role="status" aria-label="Buffering" />}
    {sleepNotice && <span class="sleep-notice" role="status">Sleep timer paused playback</span>}
    {bezel && <span key={bezel.id} class="player-bezel" aria-hidden="true">
      {bezel.kind === 'play' ? <Play fill="currentColor" /> :
        bezel.kind === 'pause' ? <Pause fill="currentColor" /> :
          bezel.kind === 'muted' ? <VolumeX /> : <Volume2 />}
    </span>}
    {paused && <button class="center-play" onClick={toggle} aria-label="Resume playback"><Play fill="currentColor" /></button>}
    {!restore && <div class="watch-actions">
      {watchTools?.switchTo && previous && <button class="previous-room" type="button"
        aria-label={'Back to ' + previous.name} title={'Back to ' + previous.name} onClick={() => watchTools.switchTo?.(previous.login)}>
        <CornerUpLeft size={16} /><span>{previous.name}</span>
      </button>}
      {watchTools?.switchTo && watchTools.login && !stream.live && <button class="previous-room" type="button"
        title="Watch live" onClick={() => watchTools.switchTo?.(watchTools.login!)}>
        <Radio size={16} /><span>Watch live</span>
      </button>}
      {watchTools?.badge}
      <span class="spacer" />
      {canSwitch && <button ref={switcher} class="switch-channels" type="button"
        title="Switch channels (S)" aria-label="Switch channels" aria-haspopup="dialog" onClick={openFromButton(() => setTool('switch'))}>
        <ArrowRightLeft size={17} /><span>Switch</span>
      </button>}
      {watchTools?.saveMoment && !picture && <button ref={bookmark} class="save-moment" type="button"
        title="Save this moment (B)" aria-label="Save this moment" aria-haspopup="dialog" onClick={openFromButton(() => setTool('moment'))}>
        <Bookmark size={18} />
      </button>}
      {prefs.theater && !full && <button class="leave-theater" type="button" title="Exit theater" aria-label="Exit theater"
        onClick={() => change({ theater: false })}><Minimize2 size={19} /></button>}
    </div>}
    {!restore && tool === 'switch' && watchTools?.switchTo &&
      <SwitchChannels video={video} stream={stream} tools={watchTools} close={closeTool} delayed={state.behind} />}
    {!restore && tool === 'moment' && watchTools?.saveMoment &&
      <SaveMoment video={video} stream={stream} save={watchTools.saveMoment} title={title} close={closeTool} />}
    {!restore && tool === 'quality' && quality &&
      <QualityMenu track={quality} anchor={video.parentElement!} close={closeTool}
        choose={index => { quality.choose(index); refreshTracks() }} />}
    {tool === 'chapters' && !!sections.length && chapterButton.current &&
      <ChapterMenu chapters={sections} current={chapter} board={storyboard}
        anchor={chapterButton.current} close={closeTool} choose={seek} />}
    {!restore && tool === 'timing' && stream.live &&
      <LiveTiming anchor={video.parentElement!} close={closeTool} start={start} end={end} pos={state.pos}
        target={stream.metrics?.().targetLatency} goLive={state.live !== undefined ? goLive : undefined}
        rewind={state.back !== undefined ? () => seek(Math.max(start + .1, video.currentTime - 30)) : undefined} />}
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
        {stream.live && <button type="button" onClick={() => fromSettings(() => setTool('timing'))}>
          <Radio size={16} />Live timing
        </button>}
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
        {watchTools?.openRange && <button type="button" onClick={() => fromSettings(watchTools.openRange)}>
          <Scissors size={16} />{stream.live ? 'Clip a moment' : 'Choose a range'}
        </button>}
        <button type="button" class="compact-action music-action-link" onClick={() => {
          setOptions(undefined)
          setMusicOpen(true)
        }}><Music size={16} />Identify music</button>
        {document.pictureInPictureEnabled && <button type="button" class="compact-action pip-action" onClick={() => {
          setOptions(undefined)
          pip()
        }}><PictureInPicture2 size={16} />Picture in picture</button>}
        {minimize && !full && <button type="button" class="compact-action mini-action" onClick={minimize}>
          <Minimize2 size={16} />Open mini player
        </button>}
        {!full && <button type="button" class="compact-action theater-action" onClick={() => {
          change({ theater: !prefs.theater })
          setOptions(undefined)
        }}><RectangleHorizontal size={16} />Theater mode</button>}
        {watchTools?.openSettings && !full && <button type="button" onClick={() => fromSettings(watchTools.openSettings)}>
          <Settings size={16} />All settings
        </button>}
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
          <select aria-label="Playback speed" value={playbackRate}
            onChange={event => {
              const rate = Number(event.currentTarget.value)
              player.setPlaybackRate(rate)
              onPlaybackRate?.(rate)
            }}>
            {PLAYBACK_RATES.map(n => <option key={n} value={n}>{n === 1 ? 'Normal' : n + '×'}</option>)}
          </select>
        </label>}
        {(Object.keys(choices) as (keyof typeof choices)[]).map(key =>
          <label key={key}>{choices[key]}<input type="checkbox" checked={prefs[key]}
            onChange={event => change({ [key]: event.currentTarget.checked })} /></label>)}
        <AmbientSettings options={ambient} change={onAmbient} />
        {openOverlay && <button type="button" class="overlay-open" aria-haspopup="dialog"
          onClick={() => fromSettings(openOverlay)}>Over-screen messages<ChevronRight size={17} /></button>}
        <button class="advanced-open" type="button" onClick={() => setOptions('advanced')}
          onKeyDown={event => { if (event.key === 'ArrowRight') setOptions('advanced') }}>
          Advanced<ChevronRight size={18} />
        </button>
      </>}
    </div>}
    <div class="controls" data-quiet={quiet || undefined}
      onPointerDownCapture={event => {
        // Movement reveals the bar. A stationary press on an invisible button
        // or slider only wakes it, even if the store becomes active on release.
        wakePress.current = quiet && !player.userActive && !event.currentTarget.querySelector(':focus-visible')
        if (!wakePress.current) return
        event.stopPropagation()
        event.preventDefault()
      }}
      onClickCapture={event => {
        if (wakePress.current && event.detail) {
          event.stopPropagation()
          event.preventDefault()
        }
        wakePress.current = false
      }}>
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
        {stream.live && preview === undefined ? <button class="edge" data-live={!state.behind || undefined}
          disabled={state.behind ? state.live === undefined : !!restore}
          title={state.behind ? 'Go live (L)' : 'Live delay and buffer'} aria-haspopup={!state.behind ? 'dialog' : undefined}
          onClick={state.behind ? goLive : openFromButton(() => setTool('timing'))} aria-label={state.behind ? 'Go live' : 'Live'}>
          {state.behind ? <><b>{time}</b><FastForward fill="currentColor" /><span>Go live</span></> : 'LIVE'}
        </button> : <span class="playtime">{stream.live ? time : <>
          {clock(pos - start)}<span> / {clock(end - start)}</span>
        </>}</span>}
        {!!sections.length && <button type="button" ref={chapterButton} class="chapter-toggle"
          aria-label="Chapters" aria-description={chapter?.label} aria-haspopup="dialog" aria-expanded={tool === 'chapters'}
          title={chapter ? 'Chapters · ' + chapter.label : 'Chapters'} onClick={openFromButton(() => setTool('chapters'))}>
          <ListVideo /><span>{chapter?.label ?? 'Chapters'}</span><ChevronDown />
        </button>}
        <span class="spacer" />
        {!restore && (quality ? <button type="button" class="direct-quality" title="Quality" aria-haspopup="dialog"
          aria-description={qualityLabel(quality)} aria-expanded={tool === 'quality'} onClick={openFromButton(() => setTool('quality'))}>
          <span class="quality-name">Quality</span><span aria-hidden="true">{qualityLabel(quality)}</span><ChevronDown />
        </button> : video.videoHeight > 0 && <span class="single-quality">{video.videoHeight}p</span>)}
        {captions && <button type="button" class="toggle-captions" title="Captions (C)" aria-label="Toggle captions"
          aria-pressed={captions.selected >= 0} onClick={toggleCaptions}><Captions /></button>}
        {!restore && <button ref={musicButton} type="button" class="identify-music" aria-label="Identify music"
          title={automatic.song || (automatic.service ? 'Automatic recognition on' : 'Identify music')}
          aria-expanded={musicOpen} onClick={() => { setOptions(undefined); setMusicOpen(open => !open) }}>
          <Music />
          {automatic.service && <span class="now-playing" role="status">{automatic.song || 'Auto'}</span>}
        </button>}
        {!restore && <button ref={button} aria-label="Player settings" title="Player settings"
          aria-expanded={!!options} onClick={() => { setMusicOpen(false); setOptions(options ? undefined : 'main') }}><Settings /></button>}
        {minimize && !full && <button class="mini-mode" title="Mini player (I)" aria-label="Mini player" onClick={minimize}><Minimize2 /></button>}
        {document.pictureInPictureEnabled && <button class="pip" title="Picture in picture" aria-label="Picture in picture"
          onClick={pip}><PictureInPicture2 /></button>}
        {!restore && !full && <button class="theater-toggle" aria-label="Theater mode" title="Theater mode (Alt + T)" aria-pressed={prefs.theater}
          onClick={() => change({ theater: !prefs.theater })}><RectangleHorizontal /></button>}
        {full && fullscreenChat && <button type="button" class="fullscreen-chat-toggle" aria-expanded={fullscreenChat.shown}
          title={fullscreenChat.shown ? 'Hide fullscreen chat' : 'Show fullscreen chat'}
          aria-label={fullscreenChat.shown ? 'Hide fullscreen chat' : 'Show fullscreen chat'}
          onClick={fullscreenChat.toggle}><MessageSquare /></button>}
        {document.fullscreenEnabled && !restore && <button aria-label={full ? 'Exit fullscreen' : 'Fullscreen'} onClick={fullscreen}>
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
        <span class="seek-preview-time">{pointName && <b>{pointName} · </b>}{hoverLabel}</span>
      </div> : <span aria-hidden="true" class="hover-time"
        style={{ left: pointName ? 'clamp(38%, ' + tip * 100 + '%, 62%)' : 'clamp(50px, ' + tip * 100 + '%, 100% - 50px)' }}>
        {pointName && <b>{pointName} · </b>}{hoverLabel}</span>)}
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
          if (recording && !drag.current && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
            (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
            event.preventDefault()
            seek(video.currentTime + (event.key === 'ArrowRight' ? 15 : -15))
          }
        }}
        onPointerCancel={event => finishDrag(event.pointerId)}
        onLostPointerCapture={event => finishDrag(event.pointerId)} />
      <span class="seek-track" aria-hidden="true" style={{ '--played': played + '%', '--loaded': state.loaded + '%' }}>
        {breaks()}
        {markers.map((mark, index) => <i key={index} title={mark.name}
          style={{ left: 'clamp(10px, ' + 100 * (mark.position - start) / (end - start) + '%, 100% - 10px)' }} />)}
      </span>
    </div>
    {quiet && end > start && <span class="idle-progress" aria-hidden="true" style={{ '--played': played + '%' }}>{breaks()}</span>}
  </>
}
