import { ArrowDown, ArrowLeftFromLine, ArrowRightFromLine, ArrowUp, Pin, Settings, UsersRound, X } from 'lucide-preact'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Preferences } from './preferences'
import { toggleUserInList } from './filters'
import { classify, isTracked } from './preferences'
import type { EmoteMap } from './emotes'
import { loadEmotes } from './emotes'
import { ChatSize, Message, RecentChatters, useRowStripes, ViewerCard, type ChatBadges } from './messages'
import { mergeVodComments, visibleVodComments, vodComments, type VodComment } from './vod-chat'
import './chat.css'

type Props = {
  videoId: string
  ownerId?: string
  initialOffset?: number
  video?: HTMLVideoElement
  prefs: Preferences
  change: (next: Preferences) => void
  hide?: () => void
  badges?: ChatBadges
}

const labels = {
  left: 'Chat on the left',
  reverse: 'Newest first',
  stripes: 'Alternate row colors',
  readable: 'Readable names',
  pinned: 'Pin latest highlight',
  theater: 'Theater mode',
  autoTheater: 'Start in theater mode',
} as const

type Panel = { trigger: HTMLButtonElement } & ({ kind: 'settings' | 'chatters' } | { kind: 'viewer', login: string })

/** Synchronized chat replay alongside recorded broadcasts using public GQL comment offsets. */
export const VodChat = ({ videoId, ownerId, initialOffset = 0, video, prefs, change, hide, badges }: Props) => {
  const startAt = Math.max(0, Math.floor(video?.currentTime || initialOffset || 0))
  const [comments, setComments] = useState<VodComment[]>([])
  const stripes = useRowStripes(comments, prefs.stripes)
  const [emotes, setEmotes] = useState<EmoteMap>(() => new Map())
  const [seconds, setSeconds] = useState(() => video?.currentTime || initialOffset || 0)
  const [follow, setFollow] = useState(true)
  const [panel, setPanel] = useState<Panel>()
  const [fetchAt, setFetchAt] = useState<number | undefined>(() => startAt)
  const [attempt, setAttempt] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  const [exhausted, setExhausted] = useState(false)

  const feed = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const feedSize = useRef({ width: 0, height: 0 })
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

  useLayoutEffect(() => {
    if (!follow || !feed.current) return
    feed.current.scrollTop = prefs.reverse ? 0 : feed.current.scrollHeight
  }, [comments, seconds, follow, prefs.reverse])

  useLayoutEffect(() => {
    const list = feed.current
    if (!list) return
    const resize = new ResizeObserver(() => {
      feedSize.current = { width: list.clientWidth, height: list.clientHeight }
      if (follow) list.scrollTop = prefs.reverse ? 0 : list.scrollHeight
    })
    resize.observe(list)
    return () => resize.disconnect()
  }, [follow, prefs.reverse])

  useLayoutEffect(() => {
    if (!panel || !box.current) return
    const root = box.current
    const close = () => {
      setPanel(undefined)
      panel.trigger.focus({ preventScroll: true })
    }
    const outside = (event: Event) => {
      if (!root.contains(event.target as Node) && !panel.trigger.contains(event.target as Node)) setPanel(undefined)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    root.addEventListener('keydown', escape)
    root.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      root.removeEventListener('keydown', escape)
    }
  }, [panel])

  const shown = visibleVodComments(comments, seconds).filter(row => classify(row, prefs) !== 'hidden')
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

  const pinned = prefs.pinned && shown.findLast(row => classify(row, prefs) === 'highlight')
  const toggle = (kind: 'settings' | 'chatters', trigger: HTMLButtonElement) =>
    setPanel(panel?.kind === kind ? undefined : { kind, trigger })

  return <aside class="chat" aria-label="Chat replay">
    <div class="chat-surface">
      <div class="chat-head">
        {hide && <button type="button" class="chat-icon" title="Hide chat" aria-label="Hide chat" onClick={hide}>
          {prefs.left ? <ArrowLeftFromLine size={18} /> : <ArrowRightFromLine size={18} />}
        </button>}
        <strong>Chat replay</strong>
        <button type="button" class="chat-icon" title="Recent chatters" aria-label="Recent chatters" aria-haspopup="dialog"
          aria-expanded={panel?.kind === 'chatters'} onClick={event => toggle('chatters', event.currentTarget)}>
          <UsersRound size={19} />
        </button>
      </div>
      {panel && <div class="chat-panel" data-edge={panel.kind === 'settings' ? 'bottom' : 'top'} ref={box} role="dialog" tabIndex={-1}
        aria-label={panel.kind === 'settings' ? 'Chat settings' : panel.kind === 'viewer' ? 'Viewer card' : 'Recent chatters'}>
        <div class="chat-panel-head">
          <strong>{panel.kind === 'settings' ? 'Chat settings' : panel.kind === 'viewer' ? 'Viewer card' : 'Recent chatters'}</strong>
          <button class="chat-icon" aria-label="Close" title="Close" onClick={() => {
            setPanel(undefined)
            panel.trigger.focus({ preventScroll: true })
          }}><X size={18} /></button>
        </div>
        {panel.kind === 'chatters' && <RecentChatters rows={shown} readable={prefs.readable} badges={badges} inspect={inspect} />}
        {viewer && <ViewerCard row={viewer} readable={prefs.readable} badges={badges}
          history={shown.filter(row => row.login === viewer.login)}
          tracked={isTracked(viewer.login, prefs)}
          onToggleTrack={() => change({ ...prefs, trackedUsers: toggleUserInList(prefs.trackedUsers, viewer.login) })} />}
        {panel.kind === 'settings' && <>
          <div class="chat-options">
            <ChatSize prefs={prefs} change={change} />
            {(Object.keys(labels) as (keyof typeof labels)[]).map(key =>
              <label class="toggle" key={key}><input type="checkbox" checked={prefs[key]}
                onChange={event => change({ ...prefs, [key]: event.currentTarget.checked })} />{labels[key]}</label>)}
            {(['highlight', 'blocked'] as const).map(key => <label key={key}>
              {key === 'highlight' ? 'Highlight words' : 'Blocked words'}
              <input value={prefs[key]} placeholder="Separate with commas" maxLength={300}
                onInput={event => change({ ...prefs, [key]: event.currentTarget.value })} />
            </label>)}
          </div>
          <button class="chat-done" onClick={() => {
            setPanel(undefined)
            panel.trigger.focus({ preventScroll: true })
          }}>Done</button>
        </>}
      </div>}
      <div class="chat-body">
        {pinned && <div class="pin"><Pin size={16} aria-label="Pinned" /><Message row={pinned} prefs={prefs} emotes={emotes} badges={badges}
          inspect={inspect} offset={pinned.offsetSeconds} seek={video ? jumpTo : undefined} /></div>}
        <div class="chat-feed">
          <div class="messages" ref={feed} role="log" tabIndex={0} style={{ fontSize: prefs.fontSize }}
            aria-label="Replay messages" onScroll={event => {
              const el = event.currentTarget
              if (follow && (el.clientWidth !== feedSize.current.width || el.clientHeight !== feedSize.current.height)) return
              setFollow(prefs.reverse ? el.scrollTop < 30 : el.scrollHeight - el.scrollTop - el.clientHeight < 30)
            }}>
            {(prefs.reverse ? shown.toReversed() : shown).map(row =>
              <Message key={row.id} row={row} prefs={prefs} emotes={emotes} badges={badges} striped={stripes?.get(row.id)}
                inspect={inspect} tracked={isTracked(row.login, prefs)} offset={row.offsetSeconds} seek={video ? jumpTo : undefined} />)}
          </div>
          {!follow && <button class={'jump-chat' + (prefs.reverse ? ' top' : '')} onClick={() => setFollow(true)}>
            {prefs.reverse ? <ArrowUp size={16} /> : <ArrowDown size={16} />} Resume scroll
          </button>}
        </div>
        {unavailable && <p role="status">Chat replay unavailable. <button onClick={() => {
          setAttempt(n => n + 1)
          setFetchAt(span.current.next)
        }}>Retry chat replay</button></p>}
        {!unavailable && exhausted && !shown.length && <p role="status">No recorded chat at this point.</p>}
        <div class="chat-actions">
          <button type="button" class="chat-icon" title="Chat settings" aria-label="Chat settings" aria-haspopup="dialog"
            aria-expanded={panel?.kind === 'settings'} onClick={event => toggle('settings', event.currentTarget)}>
            <Settings size={19} />
          </button>
        </div>
      </div>
    </div>
  </aside>
}
