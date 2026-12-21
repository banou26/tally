import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { BookmarkCheck, Check, Circle, Compass, FastForward, Play, Rewind } from 'lucide-preact'
import { Avatar, Verified } from '../ui'
import { OptionSwitch } from '../feed-settings'
import { Sheet } from '../sheet'
import type { Chapter } from '../catalog'
import type { VodStoryboard } from './storyboard'
import { MomentPicture } from '../moments'
import { clock } from '../replay'
import type { CoStream } from '../co-stream'
import type { Channel } from '../twitch'
import type { StreamControls, TrackSetting } from './engine'
import './watch-tools.css'

/** Page-owned actions for the current public selection. Positions are media seconds, broadcast times UTC seconds. */
export type WatchTools = {
  login?: string
  badge?: ComponentChildren
  channels?: Channel[]
  pinned?: string[]
  coStream?: CoStream
  previous?: { login: string, name: string }
  switchTo?: (login: string, broadcast?: number) => void
  resumeAt?: number
  saveMoment?: (name: string, position: number, broadcast?: number, image?: string) => void
  markers?: { name: string, position: number }[]
  openRange?: () => void
  openSettings?: () => void
}

type Tool = { anchor: HTMLElement, close: () => void }

const PlayerMenu = ({ title, anchor, close, children }: Tool & { title: string, children: ComponentChildren }) => {
  const options = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const sheet = options.current!.closest('dialog')!
    const place = () => {
      const rect = anchor.getBoundingClientRect()
      sheet.style.setProperty('--anchor-right', Math.max(12, Math.min(innerWidth - 317, innerWidth - rect.right + 12)) + 'px')
      sheet.style.setProperty('--anchor-bottom', Math.max(12, innerHeight - rect.bottom + 56) + 'px')
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor])
  return <Sheet title={title} close={close}>
    <div ref={options} class="player-menu-sheet">{children}</div>
  </Sheet>
}

const adaptiveLevel = (track: TrackSetting) => track.defaultName?.match(/^Auto \((.+)\)$/)?.[1]

/** Focus the current chapter only on opening. Playback must never pull focus
 * away from a different chapter the viewer is about to choose. */
export const ChapterMenu = ({ chapters, current, board, choose, ...tool }: Tool & {
  chapters: Chapter[], current?: Chapter, board?: VodStoryboard, choose: (seconds: number) => void,
}) => {
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const root = list.current
      const selected = root?.querySelector<HTMLButtonElement>('[aria-current=true]') ?? root?.querySelector('button')
      selected?.focus({ preventScroll: true })
      selected?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  return <PlayerMenu {...tool} title="Chapters">
    <div class="chapter-list" ref={list} onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
      const index = buttons.indexOf(event.target as HTMLButtonElement)
      const next = event.key === 'ArrowUp' ? Math.max(0, index - 1)
        : event.key === 'ArrowDown' ? Math.min(buttons.length - 1, index + 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : undefined
      if (next == null) return
      event.preventDefault()
      event.stopPropagation()
      buttons[next]?.focus()
    }}>
      {chapters.map((point, i) => <button key={point.time} type="button" class="marker-action"
        aria-current={current === point ? 'true' : undefined} onClick={() => { choose(point.time); tool.close() }}>
        <MomentPicture point={point} board={board} number={i + 1} />
        <span><b>{point.label}</b><small>{clock(point.time)}</small></span>
        {current === point && <Check size={16} aria-hidden="true" />}
      </button>)}
    </div>
  </PlayerMenu>
}

/** A manual choice takes precedence over the current adaptive rendition while the new level loads. */
export const qualityLabel = (track: TrackSetting) =>
  track.names[track.selected] ?? adaptiveLevel(track) ?? track.defaultName ?? 'Auto'

/** Direct access to the same live rendition list used by player settings. */
export const QualityMenu = ({ track, choose, ...tool }: Tool & {
  track: TrackSetting, choose: (index: number) => void,
}) => {
  const current = adaptiveLevel(track)
  const option = (name: string, index: number) => {
    const selected = index === track.selected
    return <button type="button" key={index} class="quality-option" aria-pressed={selected} aria-label={name}
      onClick={() => { choose(index); tool.close() }}>
      {selected ? <Check size={18} /> : <Circle size={15} />}
      <span>{name}{index < 0 && current && <small>Currently {current}</small>}</span>
      {selected && <small>Selected</small>}
    </button>
  }
  return <PlayerMenu title="Quality" {...tool}>
    {track.defaultName && option('Auto', -1)}
    {track.names.map(option)}
  </PlayerMenu>
}

/** Report the current playable window and the engine's actual target, even when the playlist shrinks. */
export const LiveTiming = ({ start, end, pos, target, rewind, goLive, ...tool }: Tool & {
  start: number, end: number, pos: number, target?: number, rewind?: () => void, goLive?: () => void,
}) => <PlayerMenu title="Live timing" {...tool}>
  <dl class="live-timing">
    <div><dt>Behind live</dt><dd>{clock(end - pos)}</dd></div>
    <div><dt>Rewind available</dt><dd>{clock(Math.min(end, pos) - start)}</dd></div>
    {target !== undefined && Number.isFinite(target) && <div><dt>Target latency</dt><dd>{target.toFixed(1)} s</dd></div>}
  </dl>
  {rewind && <button type="button" class="sheet-link" onClick={() => { rewind(); tool.close() }}>
    <Rewind size={17} />Rewind up to 30 seconds</button>}
  {goLive && <button type="button" class="sheet-link" onClick={() => { goLive(); tool.close() }}>
    <FastForward size={17} />Go live</button>}
</PlayerMenu>

type Room = Pick<Channel, 'login' | 'name'> & Partial<Pick<Channel, 'avatar' | 'thumbnail' | 'verified' | 'title' | 'game'>>

const RoomPicture = ({ room, delayed }: { room: Room, delayed: boolean }) => {
  const [missing, setMissing] = useState(false)
  return !delayed && room.thumbnail && !missing
    ? <img class="switch-picture" loading="lazy" referrerPolicy="no-referrer" alt="" src={room.thumbnail} onError={() => setMissing(true)} />
    : <Avatar src={room.avatar} name={room.name} size={40} />
}

/** Switch with a single navigation. Only confirmed co-stream members can receive a shared timestamp. */
export const SwitchChannels = ({ video, stream, tools, delayed, close }: {
  video: HTMLVideoElement, stream: StreamControls, tools: WatchTools, delayed: boolean, close: () => void,
}) => {
  const [linked, setLinked] = useState(false)
  const { channels = [], previous, pinned = [], coStream, login } = tools
  const available = new Map(channels.filter(room => room.live).map(room => [room.login, room]))
  const related = coStream && coStream.login === login && coStream.expires > Date.now()
    ? [coStream.main, ...coStream.guests].filter(member => member.link) : []
  const broadcastTime = () => stream.broadcast?.kind !== 'break' ? stream.program?.broadcast(video.currentTime) : undefined
  const eligible = related.some(room => room.login !== login)
  const row = (room: Room, viewpoint = false) => {
    const current = room.login === login
    const hide = viewpoint && delayed
    return <button type="button" key={room.login} class="switch-room" disabled={current}
      aria-label={current ? room.name + ', current channel' : 'Switch to ' + room.name}
      onClick={() => {
        const broadcast = viewpoint && linked && coStream && coStream.expires > Date.now() ? broadcastTime() : undefined
        close()
        tools.switchTo?.(room.login, broadcast)
      }}>
      <RoomPicture room={room} delayed={hide} />
      <span><b>{room.name}{room.verified && <Verified />}</b>
        {!hide && (room.title || room.game) && <small>{room.title || room.game}</small>}
      </span>
      {current ? <small>Here</small> : <Play size={15} />}
    </button>
  }
  const others = [...available.values()].filter(room => room.login !== login && !related.some(member => member.login === room.login))
  const pins = others.filter(room => pinned.includes(room.login))
    .sort((a, b) => pinned.indexOf(a.login) - pinned.indexOf(b.login))
  const alsoLive = others.filter(room => room.login !== previous?.login && !pinned.includes(room.login))
  const returnTo = previous && !pins.some(room => room.login === previous.login) && !related.some(member => member.login === previous.login)
    ? available.get(previous.login) ?? previous : undefined
  return <Sheet title="Switch channels" close={close} wide>
    {eligible && <>
      <h3>Event and co-streams</h3>
      {related.map(room => row(available.get(room.login) ?? room, true))}
      <OptionSwitch label="Keep the same delay" description="When both streams have a broadcast clock"
        checked={linked} toggle={() => setLinked(!linked)} />
    </>}
    {returnTo && <><h3>Previous channel</h3>{row(returnTo)}</>}
    {!!pins.length && <><h3>Pinned</h3>{pins.map(room => row(room))}</>}
    {!!alsoLive.length && <><h3>Also live</h3>{alsoLive.map(room => row(room))}</>}
    <a href="#/directory/all" class="sheet-link" onClick={close}><Compass size={18} />Browse all</a>
  </Sheet>
}

const thumbnail = (frame: HTMLCanvasElement | null) => {
  if (!frame || frame.hidden) return
  try {
    const image = document.createElement('canvas')
    const scale = Math.min(1, 176 / frame.width, 99 / frame.height)
    image.width = Math.round(frame.width * scale)
    image.height = Math.round(frame.height * scale)
    const context = image.getContext('2d')
    if (!context) return
    context.drawImage(frame, 0, 0, image.width, image.height)
    const data = image.toDataURL('image/jpeg', .75)
    if (data.startsWith('data:image/jpeg;')) return data
  } catch { /* A tainted video frame can still be bookmarked by time. */ }
}

/** Freeze both the visible frame and its timestamp on opening, even while playback continues. */
export const SaveMoment = ({ video, stream, title, save, close }: {
  video: HTMLVideoElement, stream: StreamControls, title?: string, save: NonNullable<WatchTools['saveMoment']>, close: () => void,
}) => {
  const [point] = useState(() => {
    const position = video.currentTime
    return { position, broadcast: stream.program?.broadcast(position) }
  })
  const [name, setName] = useState(() => title?.trim().slice(0, 80) || clock(point.position))
  const input = useRef<HTMLInputElement>(null)
  const frame = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    input.current?.select()
    const canvas = frame.current
    if (!canvas) return
    canvas.hidden = true
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return
    const scale = Math.min(1, 672 / video.videoWidth, 378 / video.videoHeight)
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    try {
      const context = canvas.getContext('2d')
      if (!context) return
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      canvas.hidden = false
    } catch { /* A frame can become unavailable during a seek. */ }
  }, [video])
  return <Sheet title="Save a moment" close={close}>
    <form class="moment-editor" onSubmit={event => {
      event.preventDefault()
      if (!name.trim()) return
      save(name.trim(), point.position, point.broadcast, thumbnail(frame.current))
      close()
    }}>
      <div class="moment-frame">
        <canvas ref={frame} aria-hidden="true" />
        <time>{clock(point.position)}</time>
      </div>
      <label>Name<input ref={input} type="text" aria-label="Moment name" autoComplete="off" maxLength={80}
        value={name} onInput={event => setName(event.currentTarget.value)} /></label>
      <button type="submit" class="primary" disabled={!name.trim()}><BookmarkCheck size={17} />Save moment</button>
    </form>
  </Sheet>
}
