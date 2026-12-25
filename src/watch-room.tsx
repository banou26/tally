import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { Session } from './auth'
import type { MediaDetails } from './catalog'
import type { Room, RoomTab } from './chat/room'
import type { CoStream } from './co-stream'
import type { Together } from './stream-together'
import { collection, entryKey, useCollection, type LibraryEntry, type SavedMoment } from './collection'
import { RoomChannel } from './creator-view'
import { MomentPanel, SavedMoments, StreamIndex, useMoments } from './moments'
import type { WatchTools } from './player/controls'
import type { WatchDetails } from './player/details'
import type { StreamControls } from './player/engine'
import type { VodStoryboard } from './player/storyboard'
import { clock, seekWindow, type SeekWindow } from './replay'
import { route, type Target } from './routes'
import type { Channel } from './twitch'
import { previewSelection, resolveMoment, useWatchHistory } from './watch-history'

type Props = {
  currentChannel?: string
  target?: Target, entry?: LibraryEntry, details: WatchDetails & MediaDetails, session?: Session,
  video?: HTMLVideoElement, stream?: StreamControls, board?: VodStoryboard, badge?: ComponentChildren,
  channels: Channel[], coStream?: CoStream, together?: Together, compact: boolean, sync: boolean, starting: boolean,
  select: (hash: string) => void, showChat: () => void, openSettings: () => void,
  openRange: (cut?: SeekWindow) => void,
}

/** Coordinate timeline, chat and Library using one player. Never put a live playback timestamp in a route. */
export const useWatchRoom = ({ target, currentChannel, entry, details, session, video, stream, board, badge, channels, coStream, together, compact,
  sync, starting, select, showChat, openSettings, openRange }: Props) => {
  const { hidden, moments } = useCollection()
  const key = target && entryKey(target)
  const [tab, setTab] = useState<RoomTab>('chat')
  const [settingsRequest, request] = useState(0)
  const [previous, setPrevious] = useState<{ login: string, name: string }>()
  const recent = useRef<typeof previous>(undefined)
  const resume = useRef<{ login: string, broadcast?: number } | undefined>(undefined)
  const [pending, setPending] = useState<SavedMoment>()
  const source = useMemo(() => Symbol(), [stream])
  const [preview, setPreview] = useState<SeekWindow>()
  const login = currentChannel ?? (target?.kind === 'live' ? target.id : details.login)
  const roomKey = currentChannel ? 'live/' + currentChannel : key
  const identity = { login, name: details.name || login || '', avatar: details.avatar, verified: details.verified,
    description: details.description, session }
  useWatchHistory(entry, video)
  const { items, visible } = useMoments(moments, key, source, sync, video, stream)
  useLayoutEffect(() => {
    recent.current = undefined
    resume.current = undefined
    setPrevious(undefined)
    setPending(undefined)
    setPreview(undefined)
  }, [session])
  useLayoutEffect(() => setTab('chat'), [roomKey])
  useLayoutEffect(() => {
    setPreview(undefined)
    if (target?.kind === 'live') {
      if (recent.current?.login !== target.id) setPrevious(recent.current)
      recent.current = { login: target.id, name: identity.name }
    }
    if (resume.current) resume.current = undefined
    if (pending && entryKey(pending.entry.target) !== key) setPending(undefined)
  }, [key])
  useLayoutEffect(() => {
    if (recent.current && recent.current.login === login && identity.name) recent.current.name = identity.name
  }, [login, identity.name])
  useLayoutEffect(() => {
    if (!video || !preview) return
    return previewSelection(video, preview, () => setPreview(undefined))
  }, [video, preview])
  const page = useRef(key)
  page.current = key
  const seek = (time: number): void => {
    if (!video || !stream) return
    // The chapters are there before the recording has loaded anything. The next page can be the first to load something.
    if (video.readyState < 1) return video.addEventListener('loadedmetadata', () => { if (page.current === key) seek(time) }, { once: true })
    const span = seekWindow(video, stream.live, stream.window())
    if (!span || time < span.start || time > span.end) return
    setPreview(undefined)
    video.currentTime = time
  }
  const visit = (mark: SavedMoment) => {
    if (!video || !stream) return
    const point = resolveMoment(mark, source, video, stream)
    if (!point) return
    if (point.end != null) setPreview({ start: point.time, end: point.end })
    else seek(point.time)
  }
  useLayoutEffect(() => {
    if (!pending || compact || !entry || !stream || !video || entryKey(pending.entry.target) !== key) return
    const apply = () => {
      visit(pending)
      setPending(undefined)
    }
    if (video.readyState >= 1) apply()
    else {
      video.addEventListener('loadedmetadata', apply, { once: true })
      return () => video.removeEventListener('loadedmetadata', apply)
    }
  }, [pending, key, compact, !!entry, stream, video])
  const jump = (mark: SavedMoment) => {
    const destination = mark.entry.target
    setPending(mark)
    select(route(destination.kind === 'video' ? { ...destination, seconds: Math.floor(mark.time) } : destination))
  }
  const reveal = (next: RoomTab) => {
    showChat()
    setTab(next)
    requestAnimationFrame(() => document.querySelector('.watch .chat')?.scrollIntoView({ block: 'nearest' }))
  }
  const saveMoment = (label: string, time: number, broadcast?: number, image?: string, end?: number) => {
    if (!entry) return
    collection.saveMoment({ label, time, broadcast, entry, image, source, end })
  }
  const saveSelection = (label: string, start: number, end: number) => {
    saveMoment(label || clock(start) + ' to ' + clock(end), start, stream?.program?.broadcast(start), undefined, end)
    reveal('moments')
  }
  const save = entry && target?.kind !== 'clip' && !compact
    ? () => document.querySelector<HTMLButtonElement>('.watch .save-moment')?.click() : undefined
  const bookmarks = visible.flatMap(({ resolved }) => resolved ? [{ time: resolved.time, label: resolved.label, image: resolved.image }] : [])
  const markers = [...bookmarks, ...details.chapters ?? []].sort((a, b) => a.time - b.time)
  const room: Room = {
    tab, select: setTab, openSettings, settingsRequest,
    markers: stream?.live ? items.flatMap(({ mark, resolved }) => resolved && entryKey(mark.entry.target) === key ? [resolved] : []) : markers,
    moments: <MomentPanel items={visible} save={save} jump={visit} board={board} chapters={details.chapters}
      seek={seek} edit={mark => openRange({ start: mark.time, end: mark.end! })} />,
    channel: login ? <RoomChannel key={login} {...identity} login={login} /> : <p class="sheet-empty">Channel unavailable</p>,
  }
  const members = together?.members ?? (coStream && [coStream.main, ...coStream.guests])
  const views = members?.filter(member => !hidden.includes(member.login))
    .map(member => channels.find(room => room.live && room.login === member.login) ?? member)
  const expires = together?.expires ?? coStream?.expires
  const tools: WatchTools | undefined = target && !compact ? {
    login, badge,
    viewpoints: expires && views?.some(room => room.login !== login) ? { rooms: views, expires } : undefined,
    previous: target.kind === 'live' && previous?.login !== login ? previous : undefined,
    switchTo: (login, broadcast) => {
      resume.current = { login, broadcast }
      select(route({ kind: 'live', id: login }))
    },
    resumeAt: resume.current?.login === login ? resume.current?.broadcast : undefined,
    saveMoment: save ? saveMoment : undefined,
    markers: bookmarks.map(point => ({ name: point.label, position: point.time })),
    openRange: save ? () => openRange() : undefined, openSettings,
  } : undefined
  return {
    room, tools,
    range: entry && stream && video ? { saveSelection } : undefined,
    openChat: () => { reveal('chat'); request(n => n + 1) },
    marks: <SavedMoments items={items} jump={jump} />,
    index: !compact && (currentChannel || target?.kind === 'live') && (save || starting) &&
      <StreamIndex items={visible} save={save} jump={visit} open={() => reveal('moments')} />,
  }
}
