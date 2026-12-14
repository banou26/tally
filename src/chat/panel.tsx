import type { ButtonHTMLAttributes, ComponentChildren, Ref } from 'preact'
import type { Session } from '../auth'
import type { EmoteMap } from './emotes'
import type { Row } from './history'
import type { Preferences } from './preferences'

import {
  ArrowDown, ArrowDownUp, ArrowLeft, ArrowLeftFromLine, ArrowRightFromLine, ArrowUp, LockKeyhole, MessageSquareText, Pin,
  Activity, Coins, Diamond, Info, Search, Settings, Smile, UserRoundPen, UsersRound, X,
} from 'lucide-preact'
import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { AttachedChat } from '../attached'
import { Avatar } from '../ui'
import type { ChatIntent } from './submit'
import { joinChat, type ChatModes } from './irc'
import { prependHistory, updateRows, type Moderation } from './history'
import { guestHistory } from './recent'
import type { Balances } from '../relationship'
import { complete, draftEmotes, loadEmotes } from './emotes'
import { isGroupedContinuation, matchesSearch, parseSearchCommand, threadMessages, toggleUserInList } from './filters'
import { classify, isBlocked, isTracked } from './preferences'
import { Message, RecentChatters, ViewerCard, type ChatBadges } from './messages'
import { ActivityFeed, addActivity, type ActivityItem } from './activity'
import './chat.css'

type Options = {
  prefs: Preferences
  change: (next: Preferences) => void
  login: string
  session?: Session
  signIn: ButtonHTMLAttributes<HTMLButtonElement>
  hide?: () => void
  badges?: ChatBadges
  avatar?: string
  balances?: Balances
  buyBits?: () => void
}
type ChatFlag =
  | 'anonymous' | 'left' | 'reverse' | 'timestamps' | 'stripes' | 'readable' | 'theater'
  | 'groupConsecutive' | 'hideBadges' | 'hideEmotes' | 'roleStyle'
  | 'first' | 'pinned' | 'sound' | 'restore'
  | 'hideBots' | 'hideCommands' | 'hideActions'

const settingsGroups: ReadonlyArray<{ heading: string, items: ReadonlyArray<[ChatFlag, string]> }> = [
  {
    heading: 'Layout & display',
    items: [
      ['anonymous', 'Anonymous chat'],
      ['left', 'Chat on the left'],
      ['reverse', 'Newest first'],
      ['timestamps', 'Show timestamps'],
      ['stripes', 'Alternate row colors'],
      ['readable', 'Readable names'],
      ['theater', 'Theater mode'],
      ['groupConsecutive', 'Group consecutive messages'],
      ['hideBadges', 'Hide badges'],
      ['hideEmotes', 'Hide emotes'],
      ['roleStyle', 'Role styling'],
    ],
  },
  {
    heading: 'Highlights & alerts',
    items: [
      ['first', 'Highlight first messages'],
      ['pinned', 'Pin latest highlight'],
      ['sound', 'Sound on highlights'],
      ['restore', 'Show removed messages'],
    ],
  },
  {
    heading: 'Filters & anti-spam',
    items: [
      ['hideBots', 'Hide bot messages'],
      ['hideCommands', 'Hide !commands'],
      ['hideActions', 'Hide /me actions'],
    ],
  },
]

const modeLabel = ({ followers, slow, subscribers, emotes, unique }: ChatModes) => {
  const labels: string[] = []
  if (followers !== undefined && followers >= 0) {
    labels.push('Followers-only chat')
    if (followers > 0) {
      const duration = followers % 1440 === 0 ? followers / 1440 + (followers === 1440 ? ' day' : ' days')
        : followers % 60 === 0 ? followers / 60 + ' hr' : followers + ' min'
      labels.push(duration + ' minimum')
    }
  }
  if (subscribers) labels.push('Subscribers-only chat')
  if (emotes) labels.push('Emote-only chat')
  if (slow) labels.push('Slow mode (' + slow + 's)')
  if (unique) labels.push('Unique chat')
  return labels.join(' · ')
}

const chime = (context: AudioContext) => {
  const note = context.createOscillator()
  const gain = context.createGain()
  note.connect(gain).connect(context.destination)
  gain.gain.setValueAtTime(0.06, context.currentTime)
  gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18)
  note.start()
  note.stop(context.currentTime + 0.2)
}

type Panel = { trigger: HTMLButtonElement } & ({ kind: 'settings' | 'chatters' } | { kind: 'viewer', login: string })

const ChatPanel = ({ panel, dismiss, children }: { panel: Panel, dismiss: () => void, children: ComponentChildren }) => {
  const box = useRef<HTMLDivElement>(null)
  const title = panel.kind === 'settings' ? 'Chat settings' : panel.kind === 'viewer' ? 'Viewer card' : 'Recent chatters'
  const close = () => {
    dismiss()
    panel.trigger.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    const root = box.current!
    const outside = (event: Event) => {
      if (!root.contains(event.target as Node) && !panel.trigger.contains(event.target as Node)) dismiss()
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
    const focus = root.querySelector<HTMLInputElement>('input[type=search]') ?? root
    focus.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      root.removeEventListener('keydown', escape)
    }
  }, [panel])
  return <div class={'chat-panel ' + panel.kind} ref={box} role="dialog" tabIndex={-1} aria-label={title}>
    <div class="chat-panel-head">
      <strong>{title}</strong>
      <button class="chat-icon" aria-label="Close" title="Close" onClick={close}><X size={18} /></button>
    </div>
    {children}
    {panel.kind === 'settings' && <button class="chat-done" onClick={close}>Done</button>}
  </div>
}

const EmotePicker = ({ emotes, select, close }: { emotes: EmoteMap, select: (code: string) => void, close: () => void }) => {
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => field.current?.focus(), [])
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(48)
  const search = query.trim().toLowerCase()
  const matches = [...emotes.values()].filter(emote => emote.code.toLowerCase().includes(search))
  return <div class="emote-picker" role="group" aria-label="Emotes">
    <div>
      <input ref={field} type="search" aria-label="Search emotes" placeholder="Search emotes" value={query}
        onInput={event => { setQuery(event.currentTarget.value); setLimit(48) }}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.isComposing || !matches[0]) return
          event.preventDefault()
          select(matches[0].code)
        }} />
      <button type="button" class="chat-icon" aria-label="Close emotes" onClick={close}><X size={18} /></button>
    </div>
    <div class="emote-grid" key={search}>
      {matches.slice(0, limit).map(({ code, provider, url }) =>
        <button type="button" class="chat-icon" key={code} title={code + ' · ' + provider} onClick={() => select(code)}>
          <img alt={code} loading="lazy" referrerPolicy="no-referrer" src={url} />
        </button>)}
      {matches.length > limit && <button type="button" onClick={() => setLimit(limit + 48)}>More emotes</button>}
      {!matches.length && <span role="status">No matching emotes</span>}
    </div>
  </div>
}

const Composer = ({ emotes, rows, open, onSearch, signIn, ready, tools, insert, avatar, modesId }: {
  emotes: EmoteMap, rows: Row[], open: (intent: ChatIntent) => void, onSearch: (query: string) => void,
  signIn?: Options['signIn'], ready: boolean, tools: ComponentChildren,
  insert: Ref<(text: string) => void>,
  avatar?: string, modesId?: string,
}) => {
  const [draft, setDraft] = useState('')
  const [choosing, setChoosing] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const cycle = useRef<{ start: number, end: number, prefix: string, matches: string[], index: number } | undefined>(undefined)
  const revision = useRef(0)
  const remaining = 500 - [...draft].length
  const valid = !!draft.trim() && remaining >= 0
  const hasEmotes = emotes.size > 0 || rows.some(row => !row.removed && row.emotes.length)
  const edit = (text: string) => {
    revision.current++
    setDraft(text)
  }

  useLayoutEffect(() => {
    if (signIn) {
      edit('')
      setChoosing(false)
      cycle.current = undefined
    }
  }, [!!signIn])

  useEffect(() => {
    if (!choosing) return
    const dismiss = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && box.current?.contains(target) && target.closest('.emote-picker, .chat-emotes')) return
      setChoosing(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [choosing])

  const close = () => {
    setChoosing(false)
    input.current?.focus()
  }

  const select = (code: string) => {
    const field = input.current!
    const start = field.selectionStart ?? draft.length
    const before = /\S$/.test(draft.slice(0, start)) ? ' ' : ''
    const end = field.selectionEnd ?? start
    const after = /^\s/.test(draft.slice(end)) ? '' : ' '
    field.setRangeText(before + code + after, start, end, 'end')
    edit(field.value)
    close()
  }
  useImperativeHandle(insert, () => select, [draft])

  const reset = () => { cycle.current = undefined }
  const tab = (field: HTMLInputElement, reverse: boolean) => {
    const caret = field.selectionStart
    if (caret === null || caret !== field.selectionEnd) return
    let state = cycle.current
    if (!state || state.end !== caret) {
      if (reverse || /^\S/.test(draft.slice(caret))) return
      const prefix = /\S+$/.exec(draft.slice(0, caret))?.[0]
      if (!prefix) return
      const names = rows.filter(row => !row.removed).map(row => row.displayName)
      // Freeze the order for this word while new messages and provider results arrive.
      const matches = complete(prefix, draftEmotes(emotes, rows), names)
      state = { start: caret - prefix.length, end: caret, prefix, matches, index: -1 }
    }
    state.index += reverse ? -1 : 1
    const match = state.matches[state.index]
    if (!match) return reset()
    const text = match + (caret === draft.length ? ' ' : '')
    field.setRangeText(text, state.start, caret, 'end')
    state.end = state.start + text.length
    cycle.current = state
    edit(field.value)
    return true
  }

  return <div class="chat-entry" ref={box} onKeyDown={event => {
    if (choosing && event.key === 'Escape') close()
  }}>
    {choosing && <EmotePicker emotes={draftEmotes(emotes, rows)} select={select} close={close} />}
    <form class="compose" onSubmit={event => {
      event.preventDefault()
      const command = parseSearchCommand(draft)
      if (command.matched) {
        edit('')
        setChoosing(false)
        cycle.current = undefined
        onSearch(command.query)
        return
      }
      if (signIn || !valid || !input.current) return
      const field = input.current
      const token = ++revision.current
      open({
        kind: 'send', draft: draft.trim(),
        current: () => field.isConnected && field.value === draft && token === revision.current,
        clear: () => {
          edit('')
          requestAnimationFrame(() => { if (field.isConnected) field.focus({ preventScroll: true }) })
        },
      })
    }}>
      <div class="draft">
        {!signIn && <button type="button" class="chat-icon" aria-label="Chat identity"
          title="Chat identity" onClick={() => { revision.current++; open({ kind: 'identity' }) }}>
          {avatar ? <Avatar name="Twitch" src={avatar} size={20} /> : <UserRoundPen size={18} />}
        </button>}
        <input ref={input} aria-label={signIn ? 'Chat draft' : 'Message'} placeholder="Send a message" autoComplete="off" value={draft}
          aria-describedby={modesId}
          onInput={event => { reset(); edit(event.currentTarget.value) }}
          onBlur={reset} onPointerDown={reset}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.isComposing || event.repeat)) { event.preventDefault(); return }
            if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
            const field = event.currentTarget
            if (event.key === 'Enter' && parseSearchCommand(field.value).matched) {
              event.preventDefault()
              field.form?.requestSubmit()
              return
            }
            if (event.key === 'Tab') {
              if (tab(field, event.shiftKey)) event.preventDefault()
              return
            }
            if (event.key === 'Escape' && cycle.current) {
              const { start, end, prefix } = cycle.current
              field.setRangeText(prefix, start, end, 'end')
              edit(field.value)
            }
            if (event.key !== 'Shift') reset()
          }} />
        {hasEmotes && <button type="button" class="chat-icon chat-emotes" aria-label="Choose emote" title="Choose emote"
          aria-expanded={choosing} onClick={() => setChoosing(!choosing)}><Smile size={20} /></button>}
      </div>
      <div class="chat-actions">
        {tools}
        {remaining < 50 && <small aria-live="polite">{remaining}</small>}
        {signIn ? ready && <button class="primary" {...signIn}>Sign in to chat</button>
          : <button type="submit" class="primary" disabled={!valid}>Chat</button>}
      </div>
    </form>
  </div>
}

/** Guest chat stays connected while the viewer opens or closes Twitch's own composer. */
export const Chat = ({ login, session, signIn, prefs, change, hide, badges, avatar, balances, buyBits }: Options) => {
  const [panel, setPanel] = useState<Panel>()
  const feed = useRef<HTMLDivElement>(null)
  const feedSize = useRef({ width: 0, height: 0 })
  const insert = useRef<((text: string) => void) | null>(null)
  const [follow, setFollow] = useState(true)
  const [readMarkId, setReadMarkId] = useState<string>()
  const [activity, setActivity] = useState<ActivityItem[]>([])
  const [showActivity, setShowActivity] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [threadId, setThreadId] = useState<string>()
  const searchInput = useRef<HTMLInputElement>(null)
  const searchButton = useRef<HTMLButtonElement>(null)
  const audio = useRef<AudioContext | undefined>(undefined)
  const [request, setRequest] = useState<{ session: Session, login: string, intent: ChatIntent }>()
  const latest = useRef(prefs)
  latest.current = prefs
  const [rows, setRows] = useState<Row[]>([])
  const moderation = useRef<Moderation[]>([])
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState('connecting')
  const [room, setRoom] = useState('')
  const [notice, setNotice] = useState('')
  const [modes, setModes] = useState<ChatModes>({})
  const modesId = useId()
  const mode = modeLabel(modes)
  const [emotes, setEmotes] = useState<EmoteMap>(new Map())
  const auth = prefs.anonymous ? undefined : session
  const editor = request && request.session === auth && request.login === login ? request.intent : undefined
  const openEditor = (intent: ChatIntent) => { if (auth) setRequest({ session: auth, login, intent }) }
  useLayoutEffect(() => { if (!editor && request) setRequest(undefined) }, [auth, login, request])

  useEffect(() => {
    if (!prefs.sound) return
    const context = new AudioContext()
    audio.current = context
    return () => {
      audio.current = undefined
      void context.close()
    }
  }, [prefs.sound])

  useLayoutEffect(() => {
    moderation.current = []
    setRows([])
    setActivity([])
    setShowActivity(false)
    setFollow(true)
    setReadMarkId(undefined)
    setSearchOpen(false)
    setSearchQuery('')
    setThreadId(undefined)
  }, [login])
  useLayoutEffect(() => {
    if (searchOpen) searchInput.current?.focus({ preventScroll: true })
  }, [searchOpen])
  const earlier = auth ? balances?.recent : undefined
  useLayoutEffect(() => {
    const controller = new AbortController()
    const insertEarlier = (messages: Row[]) => {
      if (controller.signal.aborted) return
      const allowed = messages.filter(row => !isBlocked(row, latest.current))
      const changes = moderation.current.slice()
      setRows(old => prependHistory(old, allowed, changes))
    }
    insertEarlier(earlier ?? [])
    if (!auth && prefs.guestHistory) void guestHistory(login, controller.signal).then(insertEarlier, () => {})
    return () => controller.abort()
  }, [auth, login, earlier, prefs.guestHistory])
  useEffect(() => {
    setNotice('')
    const chat = joinChat(login, event => {
      if (event.type === 'status') {
        if (event.status !== 'joined') setModes({})
        return setStatus(event.status)
      }
      if (event.type === 'modes') return setModes(old => ({ ...old, ...event.changes }))
      if (event.type === 'room') return setRoom(event.id)
      if (event.type === 'notice') return setNotice(event.text)
      const current = latest.current
      if (event.type === 'clear' || event.type === 'delete') {
        const changes = moderation.current
        if (changes.length < 100) changes.push(event)
        else moderation.current = [{ type: 'clear' }]
      }
      if (event.type === 'message') {
        if (isBlocked(event.message, current)) return
        const kind = classify(event.message, current)
        if (kind !== 'hidden' && (kind === 'highlight' || isTracked(event.message.login, current)) && current.sound && audio.current) {
          chime(audio.current)
        }
      }
      if (event.type !== 'message' || event.message.bits || event.message.notice) {
        const time = Date.now()
        setActivity(old => addActivity(old, event, time))
      }
      setRows(old => updateRows(old, event, current.restore))
    })
    return () => chat.leave()
  }, [login, attempt])

  useEffect(() => {
    if (!prefs.restore) setRows(old => old.filter(row => !row.removed))
  }, [prefs.restore])

  useEffect(() => {
    if (!room) return
    const controller = new AbortController()
    setEmotes(new Map())
    void loadEmotes(room, controller.signal, setEmotes).catch(() => {})
    return () => controller.abort()
  }, [room])

  useLayoutEffect(() => setFollow(true), [prefs.reverse])
  useLayoutEffect(() => {
    if (feed.current && follow) feed.current.scrollTop = prefs.reverse ? 0 : feed.current.scrollHeight
  }, [rows, prefs, emotes, follow, status, notice, searchQuery, threadId])
  useLayoutEffect(() => {
    const list = feed.current
    if (!list || !follow) return
    const sync = () => {
      feedSize.current = { width: list.clientWidth, height: list.clientHeight }
      if (list.clientHeight) list.scrollTop = prefs.reverse ? 0 : list.scrollHeight
    }
    sync()
    const resize = new ResizeObserver(sync)
    resize.observe(list)
    return () => resize.disconnect()
  }, [follow, prefs.reverse])

  const visible = rows.filter(row => classify(row, prefs) !== 'hidden')
  const viewer = panel?.kind === 'viewer' ? visible.findLast(row => !row.removed && row.login === panel.login) : undefined
  useLayoutEffect(() => {
    if (panel?.kind === 'viewer' && !viewer) setPanel(undefined)
  }, [panel, viewer])
  const threadRows = threadId ? threadMessages(visible, threadId) : undefined
  useLayoutEffect(() => {
    if (threadId && !threadRows?.length) setThreadId(undefined)
  }, [threadId, threadRows?.length])
  const inspect = useCallback((login: string, trigger: HTMLButtonElement) => {
    setPanel({ kind: 'viewer', login, trigger })
  }, [])
  const toggleMark = useCallback((id: string) => {
    setReadMarkId(old => old === id ? undefined : id)
  }, [])
  const openThread = useCallback((id: string) => {
    setThreadId(id)
  }, [])
  const pinned = prefs.pinned && visible.findLast(row => !row.earlier && !row.removed && classify(row, prefs) === 'highlight')
  const parents = visible.some(row => row.replyTo) ? new Map(visible.map(row => [row.id, row])) : undefined
  const filtered = threadRows?.length ? threadRows
    : searchQuery.trim() ? visible.filter(row => matchesSearch(row, searchQuery)) : visible
  const ordered = prefs.reverse ? filtered.toReversed() : filtered
  const order = prefs.reverse ? 'Show newest at bottom' : 'Show newest at top'
  const toggle = (kind: 'settings' | 'chatters', trigger: HTMLButtonElement) => setPanel(panel?.kind === kind ? undefined : { kind, trigger })
  const tools = <>
    {auth && (balances?.bits || balances?.points) ? <div class="chat-balances">
      {balances.bits && (buyBits ? <button type="button" class="chat-balance" title="Bits balance" aria-label="Buy Bits"
        aria-haspopup="dialog" onClick={event => {
          event.currentTarget.focus({ preventScroll: true })
          buyBits()
        }}><Diamond size={17} aria-hidden="true" />{balances.bits}</button>
        : <span role="group" title="Bits balance" aria-label="Bits balance"><Diamond size={17} aria-hidden="true" />{balances.bits}</span>)}
      {balances.points && <span class="points-balance" role="group" title="Channel Points balance"
        aria-label="Channel Points balance"><Coins size={17} aria-hidden="true" />{balances.points}</span>}
    </div> : <button type="button" class="chat-icon chat-order" title={order} aria-label={order}
      onClick={() => change({ ...prefs, reverse: !prefs.reverse })}><ArrowDownUp size={17} /></button>}
    {auth && <button type="button" class="chat-icon" title="Open chat editor" aria-label="Open chat editor"
      onClick={() => openEditor({ kind: 'editor' })}><MessageSquareText size={18} /></button>}
    <button type="button" class="chat-icon" title="Chat settings" aria-label="Chat settings" aria-haspopup="dialog"
      aria-expanded={panel?.kind === 'settings'} onClick={event => toggle('settings', event.currentTarget)}>
      <Settings size={19} />
    </button>
  </>

  return <aside class="chat" aria-label="Stream chat">
    <div class="chat-surface">
      <div class="chat-head">
        {editor ? <button type="button" class="chat-icon" title="Back to chat" aria-label="Back to chat"
          onClick={() => setRequest(undefined)}><ArrowLeft size={19} /></button> :
          hide && <button type="button" class="chat-icon" title="Hide chat" aria-label="Hide chat" onClick={hide}>
            {prefs.left ? <ArrowLeftFromLine size={18} /> : <ArrowRightFromLine size={18} />}
          </button>}
        <strong>Stream Chat</strong>
        <div class="chat-head-tools">
          <button type="button" class="chat-icon" title="Activity feed" aria-label="Activity feed"
            aria-expanded={showActivity} onClick={() => setShowActivity(value => !value)}>
            <Activity size={18} />
          </button>
          <button ref={searchButton} type="button" class="chat-icon" title="Search messages" aria-label="Search messages"
            aria-expanded={searchOpen} onClick={() => {
              if (searchOpen) {
                setSearchOpen(false)
                setSearchQuery('')
              } else {
                setSearchOpen(true)
              }
            }}>
            <Search size={18} />
          </button>
          <button type="button" class="chat-icon" title="Recent chatters" aria-label="Recent chatters" aria-haspopup="dialog"
            aria-expanded={panel?.kind === 'chatters'} onClick={event => toggle('chatters', event.currentTarget)}>
            <UsersRound size={19} />
          </button>
        </div>
      </div>
      {panel && <ChatPanel panel={panel} dismiss={() => setPanel(undefined)}>
        {panel.kind === 'chatters' && <RecentChatters rows={visible} readable={prefs.readable} badges={badges} inspect={inspect} />}
        {viewer && <ViewerCard row={viewer} readable={prefs.readable} badges={badges}
          history={visible.filter(row => !row.removed && row.login === viewer.login)}
          tracked={isTracked(viewer.login, prefs)}
          onToggleTrack={() => change({ ...prefs, trackedUsers: toggleUserInList(prefs.trackedUsers, viewer.login) })}
          onFilter={() => {
            setPanel(undefined)
            setThreadId(undefined)
            setSearchOpen(true)
            setSearchQuery('from:' + viewer.login)
          }}
          mention={prefs.anonymous || editor ? undefined : () => {
            setPanel(undefined)
            insert.current?.('@' + viewer.login)
          }} />}
        {panel.kind === 'settings' && <div class="chat-options">
          {settingsGroups.map(group => <div key={group.heading}>
            <h3 class="chat-group">{group.heading}</h3>
            {group.items.map(([key, label]) =>
              <label class="toggle" key={key}><input type="checkbox" checked={prefs[key]}
                onChange={event => change({ ...prefs, [key]: event.currentTarget.checked })} />{label}</label>)}
          </div>)}
          {!auth && <>
            <label class="toggle"><input type="checkbox" checked={prefs.guestHistory}
              onChange={event => change({ ...prefs, guestHistory: event.currentTarget.checked })} />Load earlier guest messages</label>
            <small><a href="https://recent-messages.robotty.de/" target="_blank" rel="noopener noreferrer">Recent Messages</a> receives the channel name to load up to 50 messages.</small>
          </>}
          {([
            ['highlight', 'Highlight words'],
            ['blocked', 'Blocked words'],
            ['trackedUsers', 'Tracked users'],
          ] as const).map(([key, label]) => <label key={key}>
            {label}
            <input value={prefs[key]} placeholder="Separate with commas" maxLength={300}
              onInput={event => change({ ...prefs, [key]: event.currentTarget.value })} />
          </label>)}
        </div>}
      </ChatPanel>}
      {auth && editor && <AttachedChat session={auth} login={login} intent={editor} close={() => setRequest(undefined)} />}
      <div class="chat-body" hidden={!!auth && !!editor}>
        {showActivity && <ActivityFeed items={activity} prefs={prefs} />}
        {searchOpen && <div class="chat-search">
          <input ref={searchInput} type="search" aria-label="Search messages" placeholder="Search messages or from:user"
            value={searchQuery} onInput={event => setSearchQuery(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key !== 'Escape') return
              event.preventDefault()
              event.stopPropagation()
              setSearchOpen(false)
              setSearchQuery('')
              searchButton.current?.focus({ preventScroll: true })
            }} />
          {searchQuery.trim() && <small aria-live="polite">{filtered.length}</small>}
          <button type="button" class="chat-icon" aria-label="Close search" title="Close search" onClick={() => {
            setSearchOpen(false)
            setSearchQuery('')
            searchButton.current?.focus({ preventScroll: true })
          }}><X size={16} /></button>
        </div>}
        {threadRows && threadRows.length > 0 && <div class="chat-thread-bar">
          <span>Thread ({threadRows.length})</span>
          <button type="button" onClick={() => setThreadId(undefined)}>Back to all chat</button>
        </div>}
        {pinned && <div class="pin"><Pin size={16} aria-label="Pinned" /><Message key={pinned.id} row={pinned} prefs={prefs} emotes={emotes} badges={badges}
          inspect={inspect} parent={pinned.replyTo ? parents?.get(pinned.replyTo) : undefined} /></div>}
        <div class="chat-feed">
          <div class={'messages' + (prefs.stripes ? ' stripes' : '')} ref={feed} role="log" tabIndex={0}
            aria-label="Messages" onScroll={event => {
              const el = event.currentTarget
              // Layout can generate a scroll event before ResizeObserver reports the new chat size.
              if (follow && (el.clientWidth !== feedSize.current.width || el.clientHeight !== feedSize.current.height)) return
              setFollow(prefs.reverse ? el.scrollTop < 30 : el.scrollHeight - el.scrollTop - el.clientHeight < 30)
            }}>
            {ordered.flatMap((row, index) => {
              const grouped = !prefs.reverse && prefs.groupConsecutive && isGroupedContinuation(ordered[index - 1], row)
              const marked = row.id === readMarkId
              const node = <Message key={row.id} row={row} prefs={prefs} emotes={emotes} badges={badges}
                inspect={inspect} parent={row.replyTo ? parents?.get(row.replyTo) : undefined}
                grouped={grouped} tracked={isTracked(row.login, prefs)} marked={marked}
                onMark={toggleMark} onThread={row.replyTo && parents?.has(row.replyTo) ? openThread : undefined} />
              if (!marked) return [node]
              const divider = <div key={'mark:' + row.id} class="read-mark" role="separator" aria-label="Read up to here">
                <span>Read up to here</span>
                <button type="button" class="read-mark-clear" aria-label="Clear read mark" title="Clear read mark"
                  onClick={() => setReadMarkId(undefined)}><X size={13} /></button>
              </div>
              return prefs.reverse ? [divider, node] : [node, divider]
            })}
          </div>
          {!follow && <button class={'jump-chat' + (prefs.reverse ? ' top' : '')} onClick={() => setFollow(true)}>
            {prefs.reverse ? <ArrowUp size={16} /> : <ArrowDown size={16} />} Jump to latest
          </button>}
        </div>
        {notice && <p role="status">{notice}</p>}
        {status !== 'joined' && <p role="status">{status === 'unavailable' ? <>
          Guest chat unavailable. <button onClick={() => setAttempt(n => n + 1)}>Retry chat</button>
        </> : 'Connecting…'}</p>}
        {mode && <div class="chat-modes" role="status" aria-label="Chat modes" aria-atomic="true">
          <Info size={20} aria-hidden="true" /><span id={modesId}>{mode}</span>
        </div>}
        {prefs.anonymous ? <div class="chat-actions"><p class="guest"><LockKeyhole size={15} />Anonymous chat</p>{tools}</div>
          : <Composer emotes={emotes} rows={visible} insert={insert} avatar={auth ? avatar : undefined}
            modesId={mode ? modesId : undefined} ready={status === 'joined' || status === 'unavailable'}
            onSearch={query => {
              setThreadId(undefined)
              setSearchOpen(true)
              setSearchQuery(query)
            }}
            signIn={auth ? undefined : signIn} tools={tools} open={openEditor} />}
      </div>
    </div>
  </aside>
}
