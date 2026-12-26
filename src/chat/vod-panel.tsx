import { ArrowDown, ArrowUp, History, Pin, Radio, Search, Settings, UsersRound } from 'lucide-preact'
import { channelHref } from '../routes'
import { clock } from '../replay'
import type { StreamControls } from '../player/engine'
import { ReadingSettings, RoomSearch, RoomShell, RoomTools, useRequestedSettings, type Room } from './room'
import { useChatScroll, useStill } from './scroll'
import { OverScreen } from './over-screen'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Preferences } from './preferences'
import type { Blocked } from './account'
import { matchesSearch, messageGroups, toggleUserInList } from './filters'
import { classify, isTracked } from './preferences'
import type { EmoteMap } from './emotes'
import { loadEmotes } from './emotes'
import { ChatPanel } from './chat-panel'
import { Message, RecentChatters, useRowStripes, ViewerCard, type ChatBadges } from './messages'
import { mergeVodComments, visibleVodComments, vodComments, type VodComment } from './vod-chat'
import './chat.css'

type Props = {
  videoId: string
  ownerId?: string
  login?: string
  room?: Room
  stream?: StreamControls
  initialOffset?: number
  video?: HTMLVideoElement
  prefs: Preferences
  blocked: Blocked
  change: (next: Preferences) => void
  hide?: () => void
  badges?: ChatBadges
}

const labels = {
  left: 'Chat on the left',
  reverse: 'Newest first',
  stripes: 'Alternate row colors',
  groupConsecutive: 'Group consecutive messages',
  readable: 'Readable names',
  pinned: 'Pin latest highlight',
  theater: 'Theater mode',
  autoTheater: 'Start in theater mode',
} as const

type Panel = { trigger: HTMLButtonElement } & ({ kind: 'settings' | 'chatters' | 'tools' } | { kind: 'viewer', login: string })

/** Synchronized chat replay alongside recorded broadcasts using public GQL comment offsets. */
export const VodChat = ({ videoId, ownerId, login, room, initialOffset = 0, video, prefs, blocked, change, hide, badges }: Props) => {
  const startAt = Math.max(0, Math.floor(video?.currentTime || initialOffset || 0))
  const [comments, setComments] = useState<VodComment[]>([])
  const [emotes, setEmotes] = useState<EmoteMap>(() => new Map())
  const [seconds, setSeconds] = useState(() => video?.currentTime || initialOffset || 0)
  const [held, setHeld] = useState<number>()
  const { feed, follow, jump, setHovering, onScroll } = useChatScroll(prefs.reverse, prefs.pauseHover, held != null)
  const [query, setQuery] = useState<string>()
  const searchButton = useRef<HTMLButtonElement>(null)
  const [panel, setPanel] = useState<Panel>()
  const settingsButton = useRequestedSettings(room?.settingsRequest, trigger => setPanel({ kind: 'settings', trigger }))
  const [fetchAt, setFetchAt] = useState<number | undefined>(() => startAt)
  const [attempt, setAttempt] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  const [exhausted, setExhausted] = useState(false)

  const span = useRef({ start: startAt, next: startAt })
  const timeRef = useRef(seconds)
  timeRef.current = seconds
  const loadingRef = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    void loadEmotes(ownerId, controller.signal, setEmotes).catch(() => {})
    return () => controller.abort()
  }, [ownerId])

  useEffect(() => {
    if (!video) return
    const checkWindow = (forceSeek: boolean) => {
      const pos = Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0
      timeRef.current = pos
      setSeconds(pos)
      if (forceSeek && (pos < span.current.start - 2 || (!exhausted && pos > span.current.next + 30))) {
        const anchor = Math.floor(pos)
        span.current = { start: anchor, next: anchor }
        setExhausted(false)
        setUnavailable(false)
        setFetchAt(anchor)
        return
      }
      if (!exhausted && !unavailable && !loadingRef.current && fetchAt === undefined && pos + 45 >= span.current.next) {
        setFetchAt(span.current.next)
      }
    }
    const onTime = () => checkWindow(false)
    const onSeek = () => checkWindow(true)
    video.addEventListener('timeupdate', onTime)
    video.addEventListener('seeked', onSeek)
    video.addEventListener('loadedmetadata', onSeek)
    return () => {
      video.removeEventListener('timeupdate', onTime)
      video.removeEventListener('seeked', onSeek)
      video.removeEventListener('loadedmetadata', onSeek)
    }
  }, [video, exhausted, unavailable, fetchAt])

  useEffect(() => {
    if (fetchAt === undefined) return
    const controller = new AbortController()
    const { signal } = controller
    loadingRef.current = true
    setUnavailable(false)
    void vodComments(videoId, fetchAt, signal).then(({ comments: batch, nextOffset }) => {
      if (signal.aborted) return
      loadingRef.current = false
      if (batch.length) {
        setComments(old => mergeVodComments(old, batch, timeRef.current))
      }
      if (nextOffset === undefined) {
        setExhausted(true)
        setFetchAt(undefined)
        return
      }
      span.current.next = nextOffset
      if (nextOffset <= timeRef.current + 45) setFetchAt(nextOffset)
      else setFetchAt(undefined)
    }).catch(() => {
      if (signal.aborted) return
      loadingRef.current = false
      setUnavailable(true)
      setFetchAt(undefined)
    })
    return () => {
      controller.abort()
      loadingRef.current = false
    }
  }, [videoId, fetchAt, attempt])

  const at = held == null ? seconds : Math.min(seconds, held)
  const timeline = visibleVodComments(comments, at)
  const shown = timeline.filter(row => !blocked.people?.has(row.login) && classify(row, prefs) !== 'hidden')
  const filtered = query?.trim() ? shown.filter(row => matchesSearch(row, query)) : shown
  const ordered = prefs.reverse ? filtered.toReversed() : filtered
  const groups = prefs.groupConsecutive ? messageGroups(ordered, prefs.reverse) : undefined
  const stripes = useRowStripes(groups ? filtered : comments, prefs.stripes, groups)
  const find = (value: string) => {
    room?.select('chat')
    setPanel(undefined)
    setQuery(value)
  }
  const resume = () => {
    setHeld(undefined)
    jump()
  }
  const viewer = panel?.kind === 'viewer' ? shown.findLast(row => row.login === panel.login) : undefined
  useLayoutEffect(() => {
    if (panel?.kind === 'viewer' && !viewer) setPanel(undefined)
  }, [panel, viewer])

  const inspect = useCallback((login: string, trigger: HTMLButtonElement) => {
    setPanel({ kind: 'viewer', login, trigger })
  }, [])

  const jumpTo = useCallback((offset: number) => {
    if (!video || !Number.isFinite(video.duration)) return
    video.currentTime = Math.min(Math.max(0, offset), video.duration)
  }, [video])

  const lines = useStill(ordered.map(row =>
    <Message key={row.id} row={row} prefs={prefs} emotes={emotes} badges={badges} striped={stripes?.get(row.id)}
      group={groups?.get(row.id)?.position} groupSize={groups?.get(row.id)?.size}
      inspect={inspect} tracked={isTracked(row.login, prefs)} offset={row.offsetSeconds} seek={video ? jumpTo : undefined} />))
  const pinned = prefs.pinned && shown.findLast(row => classify(row, prefs) === 'highlight')
  const toggle = (kind: 'settings' | 'chatters', trigger: HTMLButtonElement) =>
    setPanel(panel?.kind === kind ? undefined : { kind, trigger })

  return <RoomShell room={room} replay heading="Chat replay" left={prefs.left} hide={hide}
    toolsOpen={panel?.kind === 'tools'} tools={trigger => setPanel(panel?.kind === 'tools' ? undefined : { kind: 'tools', trigger })}
    panel={panel && <ChatPanel panel={panel} dismiss={() => setPanel(undefined)}>
        {panel.kind === 'tools' && <RoomTools paused={held != null} find={() => find('')}
          pause={() => {
            room?.select('chat')
            setPanel(undefined)
            if (held == null) setHeld(seconds)
            else resume()
            panel.trigger.focus({ preventScroll: true })
          }}
          people={() => toggle('chatters', panel.trigger)} settings={() => toggle('settings', panel.trigger)} />}
        {panel.kind === 'chatters' && <RecentChatters rows={shown} readable={prefs.readable} badges={badges}
          inspect={login => setPanel({ kind: 'viewer', login, trigger: panel.trigger })} />}
        {viewer && <ViewerCard row={viewer} readable={prefs.readable} badges={badges}
          history={shown.filter(row => row.login === viewer.login)} onFilter={() => find('from:' + viewer.login)}
          tracked={isTracked(viewer.login, prefs)}
          onToggleTrack={() => change({ ...prefs, trackedUsers: toggleUserInList(prefs.trackedUsers, viewer.login) })} />}
        {panel.kind === 'settings' && <div class="chat-options">
          <ReadingSettings prefs={prefs} change={change} replay retryBlocked={blocked.retry} openOverlay={room?.overlay && (() => {
            setPanel(undefined)
            panel.trigger.focus({ preventScroll: true })
            room.overlay?.open()
          })} />
          <button class="room-link" type="button" onClick={() => toggle('chatters', panel.trigger)}>
            <UsersRound size={17} />People in chat
          </button>
          {(Object.keys(labels) as (keyof typeof labels)[]).map(key =>
            <label class="toggle" key={key}><input type="checkbox" checked={prefs[key]}
              onChange={event => change({ ...prefs, [key]: event.currentTarget.checked })} />{labels[key]}</label>)}
          {(['highlight', 'blocked'] as const).map(key => <label key={key}>
            {key === 'highlight' ? 'Highlight words' : 'Blocked words'}
            <input value={prefs[key]} placeholder="Separate with commas" maxLength={300}
              onInput={event => change({ ...prefs, [key]: event.currentTarget.value })} />
          </label>)}
        </div>}
      </ChatPanel>}>
        {room?.projection && <OverScreen projection={room.projection} timeline={timeline} visible={shown}
          held={held != null} emotes={emotes} hideEmotes={prefs.hideEmotes} badges={badges} />}
        {query != null ? <RoomSearch query={query} change={setQuery} count={filtered.length}
          shown={!room || room.tab === 'chat' && !room.hidden} close={() => setQuery(undefined)} trigger={searchButton} /> :
          <div class="replay-clock">
            <History size={16} />Chat replay<span>{clock(at)}</span>
            <button type="button" class="chat-icon" title="Recent chatters" aria-label="Recent chatters" aria-haspopup="dialog"
              aria-expanded={panel?.kind === 'chatters'} onClick={event => toggle('chatters', event.currentTarget)}>
              <UsersRound size={17} />
            </button>
          </div>}
        {pinned && query == null && <div class="pin"><Pin size={16} aria-label="Pinned" /><Message row={pinned} prefs={prefs} emotes={emotes} badges={badges}
          inspect={inspect} offset={pinned.offsetSeconds} seek={video ? jumpTo : undefined} /></div>}
        <div class="chat-feed">
          <div class="messages" ref={feed} role="log" tabIndex={0} style={{ fontSize: prefs.fontSize }}
            aria-label="Replay messages" onScroll={onScroll}
            onPointerEnter={event => { if (event.pointerType === 'mouse') setHovering(true) }}
            onPointerLeave={() => setHovering(false)}>{lines}</div>
          {!filtered.length && query?.trim() && <p class="chat-empty">No matching messages</p>}
          {(!follow || held != null) && <div class={'jump-group' + (prefs.reverse ? ' top' : '')}>
            <button type="button" class="jump-chat" onClick={resume}>
              {prefs.reverse ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
              {held == null ? 'Resume scroll' : 'Resume chat'}
            </button>
          </div>}
        </div>
        {unavailable && <p role="status">Chat replay unavailable. <button onClick={() => {
          setAttempt(n => n + 1)
          setFetchAt(span.current.next)
        }}>Retry chat replay</button></p>}
        {!unavailable && exhausted && !shown.length && <p role="status">No recorded chat at this point.</p>}
        <div class="chat-actions replay-actions">
          {login && <a href={channelHref(login)}><Radio size={17} />Visit live room</a>}
          <button type="button" ref={searchButton} class="chat-icon" title="Search replay" aria-label="Search replay"
            aria-expanded={query != null} onClick={() => setQuery(query == null ? '' : undefined)}><Search size={17} /></button>
          <button ref={settingsButton} type="button" class="chat-icon" title="Chat settings" aria-label="Chat settings" aria-haspopup="dialog"
            aria-expanded={panel?.kind === 'settings'} onClick={event => toggle('settings', event.currentTarget)}>
            <Settings size={19} />
          </button>
        </div>
  </RoomShell>
}
