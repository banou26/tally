import type { ButtonHTMLAttributes } from 'preact'
import type { Session } from '../auth'
import type { AccountRail } from '../following'
import type { StreamControls } from '../player/engine'
import type { EmoteMap } from './emotes'
import type { Row } from './history'
import type { Preferences } from './preferences'

import {
  ArrowDown, ArrowDownUp, ArrowUp, ChevronRight, FastForward, History, Keyboard, LockKeyhole, BookOpen, Pin, SlidersHorizontal,
  Activity, Coins, Diamond, Search, Settings, Shield, UsersRound, X,
} from 'lucide-preact'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'

import { channelHref, chatHref, openChatWindow } from '../routes'
import { clock } from '../replay'
import { compactCount } from '../catalog'
import { onReturn } from '../delay'
import { TogetherMenu } from '../stream-audience'
import type { Together } from '../stream-together'
import { blockedPeople, chatError, type Blocked, type ChatSnapshot, type SaveChat } from './account'
import { useChatAccount } from './use-account'
import { useChatScroll, useStill, useUnreadBreak } from './scroll'
import { ChatPanel } from './chat-panel'
import { ReplyThread } from './reply-thread'
import { activeModes, ModeIndicator } from './mode-indicator'
import { ReadingSettings, RoomSearch, RoomShell, RoomTools, useRequestedSettings, withoutMentions, type Room } from './room'
import { CatchUp } from './catch-up'
import { useChatTiming } from './timing'
import { OverScreen } from './over-screen'
import { Composer, rulesKey } from './composer'
import type { ChatSelection } from './commands'
import { canDelete } from './submit'
import { RoomEvents } from './events'
import { People } from './people'
import { ModeratorTools } from './moderation'
import { Identity } from './identity'
import { Rewards } from './rewards'
import { useFreeBonuses, type BonusSession } from './points'
import { Cheer, DeleteMessage, Help, PublicRules, Rules } from './controls'
import { joinChat, type ChatModes } from './irc'
import { chatRows, prependHistory, updateRows, type Moderation } from './history'
import { guestHistory } from './recent'
import { loadEmotes } from './emotes'
import { addressedTo, matchesSearch, messageGroups, threadMessages, toggleUserInList } from './filters'
import { classify, isBlocked, isTracked } from './preferences'
import { Message, messageActionsKeyDown, RecentChatters, useRowStripes, ViewerCard, type ChatBadges } from './messages'
import { ActivityFeed, addActivity, reconcileActivity, type ActivityItem } from './activity'
import './chat.css'

type Options = {
  bonuses: BonusSession
  shared?: Together['shared']
  prefs: Preferences
  change: (next: Preferences) => void
  login: string
  session?: Session
  signIn: ButtonHTMLAttributes<HTMLButtonElement>
  hide?: () => void
  badges?: ChatBadges
  avatar?: string
  snapshot?: ChatSnapshot
  blocked: Blocked
  liveVideo?: HTMLVideoElement
  room?: Room
  dockDraft?: { text: string }
  stream?: StreamControls
  saveChat: SaveChat
  onFollowed?: (rail: AccountRail) => void
  buyBits?: () => void
}
type ChatFlag =
  | 'anonymous' | 'left' | 'pauseHover' | 'reverse' | 'stripes' | 'readable' | 'theater'
  | 'groupConsecutive' | 'hideBadges' | 'hideEmotes' | 'roleStyle'
  | 'first' | 'pinned' | 'sound' | 'mentionSound' | 'restore'
  | 'hideBots' | 'hideCommands' | 'hideActions' | 'hideShared'

const settingsGroups: ReadonlyArray<{ heading: string, items: ReadonlyArray<[ChatFlag, string]> }> = [
  {
    heading: 'Layout & display',
    items: [
      ['anonymous', 'Anonymous chat'],
      ['left', 'Chat on the left'],
      ['reverse', 'Newest first'],
      ['pauseHover', 'Pause scrolling on hover'],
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
      ['mentionSound', 'Sound on mentions and replies'],
      ['restore', 'Show removed messages'],
    ],
  },
  {
    heading: 'Filters & anti-spam',
    items: [
      ['hideBots', 'Hide bot messages'],
      ['hideShared', 'Hide messages from other channels'],
      ['hideCommands', 'Hide !commands'],
      ['hideActions', 'Hide /me actions'],
    ],
  },
]

let lastNote: AudioNode | undefined
const chime = (context: AudioContext) => {
  // Browsers hold notes back until the viewer's first press, and then play them all at once.
  lastNote?.disconnect()
  const note = context.createOscillator()
  const gain = lastNote = context.createGain()
  note.connect(gain).connect(context.destination)
  gain.gain.setValueAtTime(0.06, context.currentTime)
  gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18)
  note.start()
  note.stop(context.currentTime + 0.2)
}

type Panel = { trigger: HTMLElement } & (ChatSelection | { kind: 'settings' | 'tools' | 'away', id?: never }
  | { kind: 'send', id?: never, send: () => void })

/** A single, native chat surface remains mounted through account, transport and room failures. */
export const Chat = ({ login, session, signIn, prefs, change, hide, badges, avatar, snapshot, blocked, saveChat, onFollowed, buyBits, liveVideo, room: watch, stream, dockDraft, shared, bonuses }: Options) => {
  const [panel, setPanel] = useState<Panel>()
  const settingsButton = useRequestedSettings(watch?.settingsRequest, trigger => setPanel({ kind: 'settings', trigger }))
  const insert = useRef<((text: string) => void) | null>(null)
  const [readMarkId, setReadMarkId] = useState<string>()
  const [activity, setActivity] = useState<ActivityItem[]>([])
  const sharedHistory = useRef(new Set<string>())
  const [watchActivity, setWatchActivity] = useState(false)
  const [modActivity, setModActivity] = useState(true)
  const [viewChoice, setViewChoice] = useState<boolean>()
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [thread, setThread] = useState<{ id: string, trigger: HTMLButtonElement }>()
  const searchButton = useRef<HTMLButtonElement>(null)
  const audio = useRef<AudioContext | undefined>(undefined)
  const chimed = useRef(-Infinity)
  const [missed, setMissed] = useState(0)
  const [accepted, setAccepted] = useState<string>()
  const [replyId, setReplyId] = useState<string>()
  const [muted, setMuted] = useState<string[]>([])
  const mutedRef = useRef(muted)
  mutedRef.current = muted
  const hidden = useMemo(() => new Set([...muted, ...blocked.people ?? []]), [muted, blocked.people])
  const silent = useRef<ReadonlySet<string> | undefined>(undefined)
  silent.current = session && blockedPeople.get(session)?.people
  const [failure, setFailure] = useState('')
  const latest = useRef(prefs)
  latest.current = prefs
  const [rows, setRows] = useState<Row[]>([])
  const timing = useChatTiming(liveVideo, stream, prefs.sync, rows)
  const moment = useRef(timing.moment)
  moment.current = timing.moment
  const { feed, follow, held, jump, setHovering, onScroll } = useChatScroll(prefs.reverse, prefs.pauseHover, timing.held)
  const holding = timing.delayed || timing.held
  const quiet = useRef(holding)
  quiet.current = holding
  const moderation = useRef<Moderation[]>([])
  const recordModeration = (event: Moderation) => {
    const changes = moderation.current
    if (changes.length < 100) changes.push(event)
    else moderation.current = [{ type: 'clear' }]
  }
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState('connecting')
  const [room, setRoom] = useState('')
  const [notice, setNotice] = useState('')
  const [modes, setModes] = useState<ChatModes>({})
  const modesId = useId()
  const restrictions = activeModes(modes)
  const mode = restrictions.length ? <ModeIndicator items={restrictions} id={modesId} /> : null
  const [emotes, setEmotes] = useState<EmoteMap>(new Map())
  const [emoteRevision, setEmoteRevision] = useState(0)
  const auth = prefs.anonymous ? undefined : session
  const { account, viewer: self, recent: earlier, ensure, update } = useChatAccount(auth, login, room, snapshot, saveChat, onFollowed)
  const me = useRef(self)
  me.current = self
  const mine = (row: Row) => !silent.current?.has(row.login) && addressedTo(row, me.current)
  const eligible = self?.mod && room === self.channelID
  const modView = eligible && (viewChoice ?? prefs.autoModView)
  const showActivity = modView ? modActivity : watchActivity
  useLayoutEffect(() => {
    setViewChoice(undefined)
    setModActivity(true)
  }, [account, self?.id, eligible, prefs.autoModView])
  const onPoints = useCallback((points: number) => update({ points }), [update])
  const canClaim = self?.points != null && room === self.channelID
  const watching = canClaim && !panel && status === 'joined' && (!watch || watch.tab === 'chat')
  const bonus = useFreeBonuses(account, self, watching ? liveVideo : undefined, onPoints, bonuses)
  const openSelection = (selection: ChatSelection, trigger: HTMLElement) => {
    setFailure('')
    setPanel({ ...selection, trigger })
  }
  const showPanel = (kind: Exclude<ChatSelection['kind'], 'delete' | 'viewer'>, trigger: HTMLElement) =>
    openSelection({ kind }, trigger)
  const dismiss = () => {
    setPanel(undefined)
    panel?.trigger.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    setReplyId(undefined)
    setAccepted(undefined)
    setPanel(old => old?.kind === 'settings' ? old : undefined)
    setSearchQuery(withoutMentions)
    setThread(undefined)
  }, [account])
  const requiresAccount = panel && ['identity', 'rewards', 'moderation', 'cheer', 'rules', 'people'].includes(panel.kind)
  useEffect(() => {
    if (requiresAccount && account && !self) {
      let current = true
      void ensure().catch(error => { if (current) setFailure(chatError(error)) })
      return () => { current = false }
    }
  }, [panel, account, !!self])

  const audible = prefs.sound || prefs.mentionSound
  useEffect(() => {
    if (!audible) return
    const context = new AudioContext()
    audio.current = context
    return () => {
      audio.current = undefined
      void context.close()
    }
  }, [audible])

  useLayoutEffect(() => {
    if (!missed) return
    document.title = '(' + missed + ') ' + document.title
    // Only a hidden tab counts, so its next change is the viewer's return.
    const back = () => setMissed(0)
    document.addEventListener('visibilitychange', back)
    return () => {
      document.removeEventListener('visibilitychange', back)
      document.title = document.title.replace(/^\(\d+\) /, '')
    }
  }, [missed])

  useLayoutEffect(() => {
    moderation.current = []
    setRows([])
    setActivity([])
    setWatchActivity(false)
    jump()
    setReadMarkId(undefined)
    setSearchOpen(false)
    setSearchQuery('')
    setThread(undefined)
  }, [login])
  useLayoutEffect(() => {
    const controller = new AbortController()
    const insertEarlier = (messages: Row[]) => {
      if (controller.signal.aborted) return
      const allowed = messages.filter(row => !isBlocked(row, latest.current))
      const changes = moderation.current.slice()
      const shared = allowed.filter(row => row.shared)
      sharedHistory.current = new Set(shared.map(row => row.id))
      if (shared.length) setActivity(old => reconcileActivity(old, shared))
      setRows(old => prependHistory(old, allowed, changes, mine, moment.current))
    }
    insertEarlier(earlier ?? [])
    if (!auth && prefs.guestHistory) void guestHistory(login, controller.signal).then(insertEarlier, () => {})
    return () => controller.abort()
  }, [auth, login, earlier, prefs.guestHistory])
  useEffect(() => {
    setNotice('')
    const chat = joinChat(login, incoming => {
      const event = incoming.type === 'message' && sharedHistory.current.has(incoming.message.id)
        ? { ...incoming, message: { ...incoming.message, shared: true } } : incoming
      if (event.type === 'status') {
        if (event.status !== 'joined') setModes({})
        return setStatus(event.status)
      }
      if (event.type === 'modes') return setModes(old => ({ ...old, ...event.changes }))
      if (event.type === 'room') return setRoom(event.id)
      if (event.type === 'notice') return setNotice(event.text)
      const current = latest.current
      if (event.type === 'clear' || event.type === 'delete') recordModeration(event)
      if (event.type === 'message') {
        const { message } = event
        if (mutedRef.current.includes(message.login) || isBlocked(message, current)) return
        const kind = classify(message, current)
        // A blocked person's rows go in too, since the viewer's role, which can show them, is read later. They never make a sound.
        if (kind !== 'hidden' && !silent.current?.has(message.login)) {
          const mention = mine(message)
          if (mention && document.hidden && import.meta.env.MODE !== 'package') setMissed(count => count + 1)
          const now = performance.now()
          // A highlight is silent while chat waits for the picture. Whoever talks to the viewer does so now.
          if (audio.current && (current.sound && !quiet.current && (kind === 'highlight' || isTracked(message.login, current)) ||
            current.mentionSound && mention && now - chimed.current > 5000)) {
            chime(audio.current)
            chimed.current = now
          }
        }
      }
      if (event.type !== 'message' || event.message.bits || event.message.notice || event.message.reward) {
        const time = Date.now()
        setActivity(old => addActivity(old, event, time))
      } else if (event.message.shared) {
        setActivity(old => reconcileActivity(old, [event.message]))
      }
      setRows(old => updateRows(old, event, current.restore, mine, moment.current))
    })
    const stop = new AbortController()
    onReturn(chat.hurry, stop.signal)
    return () => { stop.abort(); chat.leave() }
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

  const allowed = (row: Row) => !hidden.has(row.login) && classify(row, prefs) !== 'hidden'
  const visible = timing.shown.filter(allowed)
  const loaded = visible.filter(row => !row.kept)
  const all = timing.behind ? rows.filter(allowed) : visible
  const stamp = timing.frame?.stamp
  const pending = !timing.delayed || stamp == null ? 0 :
    all.filter(row => !row.removed && row.sentAt != null && row.sentAt > stamp).length
  const atPicture = holding ? new Set(visible.map(row => row.id)) : undefined
  const currentActivity = atPicture ? activity.filter(item => 'message' in item
    ? atPicture.has(item.message.id) : !timing.held && stamp != null && item.at <= stamp) : activity
  const offset = (row: Row) => prefs.timestamps && !row.removed ? timing.position(row.sentAt) : undefined
  const togglePause = () => {
    if (timing.held) {
      timing.resume()
      jump()
    } else timing.pause()
  }
  const closeSearch = () => {
    setSearchOpen(false)
    setSearchQuery('')
  }
  const find = (query: string) => {
    watch?.select('chat')
    setPanel(undefined)
    setSearchOpen(true)
    setSearchQuery(query)
  }
  const catchUp = timing.behind && liveVideo && stream
    ? (trigger: HTMLElement) => setPanel({ kind: 'away', trigger }) : undefined
  useLayoutEffect(() => {
    if (panel?.kind === 'away' && !catchUp) setPanel(undefined)
    if (panel?.kind === 'send' && (watch && watch.tab !== 'chat' || status !== 'joined' && status !== 'unavailable')) {
      setPanel(undefined)
    }
  }, [!!catchUp, panel?.kind, watch?.tab, status])
  const toggleActivity = () => {
    watch?.select('chat')
    setPanel(undefined)
    const changeActivity = modView ? setModActivity : setWatchActivity
    changeActivity(value => !value)
  }
  const viewer = panel?.kind === 'viewer' ? visible.findLast(row => !row.removed && row.login === panel.login) ??
    (panel.listing ? {
      id: '', userId: '', displayName: panel.login, login: panel.login, color: '', first: false, text: '', emotes: [],
    } : undefined) : undefined
  useLayoutEffect(() => {
    if (panel?.kind === 'viewer' && !viewer) setPanel(undefined)
  }, [panel, viewer])
  const threadRows = thread ? threadMessages(visible, thread.id) : undefined
  const closeThread = () => {
    setThread(undefined)
    const target = thread?.trigger.isConnected ? thread.trigger : feed.current
    target?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (thread && !threadRows?.length) setThread(undefined)
  }, [thread, threadRows?.length])
  const inspect = useCallback((login: string, trigger: HTMLButtonElement, id?: string) => {
    setPanel({ kind: 'viewer', login, id, trigger })
  }, [])
  const toggleMark = useCallback((id: string) => {
    setReadMarkId(old => old === id ? undefined : id)
  }, [])
  const openThread = useCallback((id: string, trigger: HTMLButtonElement) => {
    setThread(previous => previous?.trigger === trigger ? undefined : { id, trigger })
  }, [])
  const pinned = prefs.pinned && loaded.findLast(row => !row.earlier && !row.removed && classify(row, prefs) === 'highlight')
  const parents = visible.some(row => row.replyTo) ? new Map(visible.map(row => [row.id, row])) : undefined
  // Back at live, all the lines that had waited are there at once.
  const filtered = (searchQuery.trim()
    ? visible.filter(row => !row.removed && matchesSearch(row, searchQuery, self, row.replyTo ? parents?.get(row.replyTo) : undefined)) : loaded).slice(-chatRows)
  const ordered = prefs.reverse ? filtered.toReversed() : filtered
  const reading = !watch || watch.tab === 'chat' && !watch.hidden
  const boundary = useUnreadBreak(timing.shown, visible, held || searchOpen || !reading)
  const unread = searchOpen ? undefined : boundary
  const groups = prefs.groupConsecutive ? messageGroups(ordered, prefs.reverse, readMarkId, unread) : undefined
  const stripes = useRowStripes(groups ? filtered : rows, prefs.stripes, groups)
  const order = prefs.reverse ? 'Show newest at bottom' : 'Show newest at top'
  const toggle = (kind: 'settings' | 'chatters' | 'tools', trigger: HTMLButtonElement) => setPanel(panel?.kind === kind ? undefined : { kind, trigger })
  const reply = replyId ? visible.find(row => row.id === replyId && !row.removed) : undefined
  const selected = panel?.id ? visible.find(row => row.id === panel.id && !row.removed && !row.notice && !row.shared) : undefined
  const deletion = panel?.kind === 'delete' && self && selected && canDelete(self, selected) ? selected : undefined
  useLayoutEffect(() => {
    if (panel?.kind === 'delete' && !selected) setPanel(undefined)
  }, [panel, selected])
  const replyTo = useCallback((row: Row) => {
    setPanel(undefined)
    setReplyId(row.id)
  }, [])
  const remove = useCallback((row: Row, trigger: HTMLButtonElement) => {
    setPanel({ kind: 'delete', id: row.id, trigger })
  }, [])
  const moderate = useCallback((row: Row, trigger: HTMLButtonElement) => {
    setPanel({ kind: 'moderation', id: row.id, trigger })
  }, [])
  const participant = self?.mod ? selected : undefined
  const message = (row: Row, inThread: boolean) => {
    const group = inThread ? undefined : groups?.get(row.id)
    return <Message key={row.id} row={row} viewer={self?.login} prefs={prefs} emotes={emotes} badges={badges}
      inspect={inspect} offset={offset(row)} seekStamp={timing.seek} parent={row.replyTo ? parents?.get(row.replyTo) : undefined}
      group={group?.position} groupSize={group?.size} tracked={isTracked(row.login, prefs)} marked={row.id === readMarkId} striped={stripes?.get(row.id)}
      onReply={auth ? replyTo : undefined} onDelete={self && canDelete(self, row) ? remove : undefined}
      onModerate={modView && !row.shared && row.userId && row.userId !== self.id &&
        row.userId !== self.channelID ? moderate : undefined}
      onMark={toggleMark} onThread={!inThread && row.replyTo ? openThread : undefined} />
  }
  const lines = useStill(ordered.flatMap(row => {
    const node = message(row, false)
    if (row.id !== readMarkId && row.id !== unread) return [node]
    const divider = row.id !== readMarkId
      ? <div key="unread" class="read-mark unread" role="separator" aria-label="New messages">New messages</div>
      : <div key={'mark:' + row.id} class="read-mark" role="separator" aria-label="Read up to here">
        <span>Read up to here</span>
        <button type="button" class="read-mark-clear" aria-label="Clear read mark" title="Clear read mark"
          onClick={() => setReadMarkId(undefined)}><X size={13} /></button>
      </div>
    return prefs.reverse ? [divider, node] : [node, divider]
  }))
  const applied = (event?: Moderation) => {
    if (event) {
      recordModeration(event)
      setRows(old => updateRows(old, event, latest.current.restore))
      setActivity(old => addActivity(old, event, Date.now()))
    }
    dismiss()
  }
  const needsRules = !!(self && (self.warning || (self.rules.length && accepted !== rulesKey(self))))
  const showRules = panel?.kind === 'rules' || (needsRules && (panel?.kind === 'rewards' || panel?.kind === 'cheer'))
  const tools = <>
    {self && (self.bits !== undefined || self.points !== undefined) ? <div class="chat-balances">
      {self.bits !== undefined && <button type="button" class="chat-balance" title="Bits balance"
        aria-label={self.minimumCheer ? 'Cheer' : 'Buy Bits'} aria-haspopup="dialog" onClick={event => {
          event.currentTarget.focus({ preventScroll: true })
          if (self.minimumCheer) showPanel('cheer', event.currentTarget)
          else buyBits?.()
        }}><Diamond size={17} aria-hidden="true" />{compactCount(String(self.bits))}</button>}
      {self.points !== undefined && <button type="button" class="points-balance" title="Channel Points balance"
        aria-label="Channel Points balance" aria-haspopup="dialog" onClick={event => showPanel('rewards', event.currentTarget)}>
        <Coins size={17} aria-hidden="true" />{compactCount(String(self.points))}</button>}
    </div> : <button type="button" class="chat-icon chat-order" title={order} aria-label={order}
      onClick={() => change({ ...prefs, reverse: !prefs.reverse })}><ArrowDownUp size={17} /></button>}
    <button ref={searchButton} type="button" class="chat-icon" title="Search messages" aria-label="Search messages"
      aria-expanded={searchOpen} onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}>
      <Search size={17} />
    </button>
    <button ref={settingsButton} type="button" class="chat-icon" title="Chat settings" aria-label="Chat settings" aria-haspopup="dialog"
      aria-expanded={panel?.kind === 'settings'} onClick={event => toggle('settings', event.currentTarget)}>
      <Settings size={19} />
    </button>
  </>

  const actions = <>
    <button type="button" class="chat-icon" title="Recent chatters" aria-label="Recent chatters" aria-haspopup="dialog"
      aria-expanded={panel?.kind === 'chatters'} onClick={event => toggle('chatters', event.currentTarget)}>
      <UsersRound size={17} />
    </button>
    <button type="button" class="chat-icon" title="Activity feed" aria-label="Activity feed"
      aria-expanded={showActivity} onClick={toggleActivity}><Activity size={17} /></button>
  </>
  return <RoomShell room={watch} hide={hide} left={prefs.left} catchUp={catchUp}
    heading={hide ? 'Stream Chat' : <a href={channelHref(login)} title="Open channel">#{login}</a>}
    toolsOpen={panel?.kind === 'tools'} tools={button => toggle('tools', button)}
    extra={eligible && <button type="button" class="chat-icon" title="Mod View" aria-label="Mod View"
      aria-pressed={modView} onClick={() => { watch?.select('chat'); setViewChoice(!modView) }}>
      <Shield size={17} />
    </button>}
    panel={panel && <ChatPanel key={panel.kind + ':' + (panel.id ?? '')} panel={panel} dismiss={() => setPanel(undefined)}>
        {panel.kind === 'tools' && <RoomTools paused={timing.held} find={() => find('')}
          pause={() => { watch?.select('chat'); togglePause(); dismiss() }}
          mentions={self ? () => find('to:me') : undefined}
          catchUp={catchUp && (() => catchUp(panel.trigger))}
          people={() => showPanel(account ? 'people' : 'chatters', panel.trigger)}
          settings={() => setPanel({ kind: 'settings', trigger: panel.trigger })}>
          <button type="button" class="room-link" onClick={() => showPanel('rules', panel.trigger)}><BookOpen size={17} />Room rules</button>
          <button type="button" class="room-link" onClick={toggleActivity}>
            <Activity size={17} />{showActivity ? 'Hide activity feed' : 'Show activity feed'}
          </button>
        </RoomTools>}
        {panel.kind === 'away' && liveVideo && stream && <CatchUp video={liveVideo} stream={stream} markers={watch?.markers}
          timing={timing} rows={all} viewer={self} close={dismiss} />}
        {panel.kind === 'send' && <div class="chat-control">
          <p>{timing.frame?.lag ? clock(timing.frame.lag) + ' behind' : 'Chat paused'} · Posting to #{login}</p>
          <div class="chat-control-buttons">
            <button type="button" onClick={dismiss}>Keep draft</button>
            <button type="button" class="primary" onClick={() => { dismiss(); panel.send() }}>Send live</button>
          </div>
        </div>}
        {panel.kind === 'help' && <Help signed={!!auth} mod={self?.mod} />}
        {requiresAccount && account && !self && <div class="chat-control" role="status">
          {failure || 'Loading…'}
          {failure && <button onClick={() => { setFailure(''); setPanel({ ...panel }) }}>Retry</button>}
        </div>}
        {panel.kind === 'rules' && !account && <PublicRules login={login} />}
        {account && self && <>
          {showRules && <Rules account={account} viewer={self} accepted={!needsRules}
            accept={() => { setAccepted(rulesKey(self)); dismiss() }}
            acknowledged={() => { update({ warning: undefined }); if (!self.rules.length) dismiss() }} />}
          {panel.kind === 'identity' && <Identity account={account} viewer={self} login={login} onColor={color => update({ color })} />}
          {panel.kind === 'rewards' && !showRules && <Rewards account={account} viewer={self} guard={bonus.guard} onBalance={onPoints}
            onEmotesChanged={() => setEmoteRevision(n => n + 1)} />}
          {panel.kind === 'cheer' && !showRules && <Cheer account={account} viewer={self} login={login}
            buy={buyBits && (() => { dismiss(); buyBits() })} sent={bits => { update({ bits }); dismiss() }} />}
          {deletion && <DeleteMessage account={account} viewer={self} row={deletion}
            remove={() => applied({ type: 'delete', id: deletion.id })} />}
          {panel.kind === 'delete' && !deletion && <p class="chat-control" role="alert">Action canceled.</p>}
          {panel.kind === 'moderation' && (self.mod && (!panel.id || participant)
            ? <ModeratorTools account={account} viewer={self} row={participant} login={login} modes={modes}
              initial={panel.initial} done={applied} />
            : <p class="chat-control" role="alert">Moderation unavailable.</p>)}
        </>}
        {panel.kind === 'chatters' && <div class="chat-control-buttons chat-people">
          {account && <button onClick={() => showPanel('people', panel.trigger)}>People in chat</button>}
          <button onClick={() => showPanel('moderators', panel.trigger)}>Moderators</button>
          <button onClick={() => showPanel('vips', panel.trigger)}>VIPs</button>
        </div>}
        {(panel.kind === 'moderators' || panel.kind === 'vips' || (panel.kind === 'people' && self)) &&
          <People account={account} viewer={self} login={login} muted={hidden} rows={loaded}
            role={panel.kind === 'people' ? undefined : panel.kind}
            recent={() => showPanel('chatters', panel.trigger)}
            select={name => setPanel({ kind: 'viewer', login: name, trigger: panel.trigger, listing: true })} />}
        {panel.kind === 'chatters' && <RecentChatters rows={loaded} readable={prefs.readable} badges={badges}
          inspect={login => setPanel({ kind: 'viewer', login, trigger: panel.trigger })} />}
        {viewer && <ViewerCard row={viewer} readable={prefs.readable} badges={badges}
          history={visible.filter(row => !row.removed && row.login === viewer.login)}
          tracked={isTracked(viewer.login, prefs)}
          onMute={() => { setMuted(names => [...names.slice(-99), viewer.login]); dismiss() }}
          onModerate={participant && panel.kind === 'viewer' ?
            () => setPanel({ kind: 'moderation', id: participant.id, trigger: panel.trigger }) : undefined}
          onToggleTrack={() => change({ ...prefs, trackedUsers: toggleUserInList(prefs.trackedUsers, viewer.login) })}
          onFilter={() => find('from:' + viewer.login)}
          mention={prefs.anonymous ? undefined : () => {
            setPanel(undefined)
            insert.current?.('@' + viewer.login)
          }} />}
        {panel.kind === 'settings' && <div class="chat-options">
          <ReadingSettings prefs={prefs} change={change} retryBlocked={blocked.retry} openOverlay={watch?.overlay && (() => {
            dismiss()
            watch.overlay?.open()
          })} />
          <button type="button" class="room-link" onClick={() => showPanel(account ? 'people' : 'chatters', panel.trigger)}>
            <UsersRound size={17} />People in chat<ChevronRight size={16} />
          </button>
          <button type="button" class="room-link" aria-label={auth ? 'Room rules' : 'Chat rules'}
            onClick={() => showPanel('rules', panel.trigger)}>
            <BookOpen size={17} />Room rules
          </button>
          <button type="button" class="room-link" onClick={() => showPanel('help', panel.trigger)}>
            <Keyboard size={17} />Shortcuts
          </button>
          <div class="chat-control-buttons">
            {hide && <a href={chatHref(login)} class="open-chat-window" target="_blank" rel="noreferrer noopener"
              onClick={event => {
                if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                openChatWindow(event.currentTarget.href)
                dismiss()
              }}>Popout chat</a>}
            {self?.mod && <button onClick={() => showPanel('moderation', panel.trigger)}>Moderation</button>}
          </div>
          {!!muted.length && <div class="chat-muted"><h3 class="chat-group">Muted in this room</h3>
            {muted.map(name => <button key={name} onClick={() => setMuted(names => names.filter(n => n !== name))}>
              Unmute @{name}
            </button>)}
          </div>}
          {(eligible || prefs.autoModView) && <label class="toggle"><input type="checkbox" checked={prefs.autoModView}
            onChange={event => change({ ...prefs, autoModView: event.currentTarget.checked })} />Start in Mod View where I moderate</label>}
          {canClaim && (liveVideo || bonus.enabled || bonus.stopped) && <label class="toggle"
            onClickCapture={event => { if (!event.isTrusted) event.preventDefault() }}>
            <input type="checkbox" checked={bonus.enabled} onClick={event => {
              if (!event.isTrusted) return
              const autoClaim = event.currentTarget.checked
              bonus.toggle(autoClaim)
              change({ ...prefs, autoClaim })
            }} />Auto-claim free bonuses across channels</label>}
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
      </ChatPanel>}>
        {shared && !searchOpen && !timing.delayed && <TogetherMenu members={shared} login={login} chat />}
        {watch?.projection && <OverScreen projection={watch.projection} timeline={timing.shown} visible={visible}
          held={timing.held || timing.missing} emotes={emotes} hideEmotes={prefs.hideEmotes} badges={badges} />}
        {modView && <div class="moderator-tools" role="group" aria-label="Moderator tools">
          <button onClick={event => showPanel('moderation', event.currentTarget)}>Moderation</button>
          <button onClick={event => showPanel('moderators', event.currentTarget)}>Moderators</button>
          <button onClick={event => showPanel('vips', event.currentTarget)}>VIPs</button>
        </div>}
        <RoomEvents account={account} viewer={self} signIn={!session && !prefs.anonymous ? signIn : undefined}
          login={login} prefs={prefs} rows={rows} emotes={emotes}
          moderation={moderation.current} muted={hidden} onPoints={onPoints}
          hidden={searchOpen || timing.delayed || timing.held}
          actions={actions} fallback={<button type="button" class="room-summary" aria-haspopup="dialog"
            aria-expanded={panel?.kind === 'rules'} onClick={event => showPanel('rules', event.currentTarget)}>
            <Pin size={15} />{auth ? 'Chat rules' : 'Channel rules'}
          </button>} />
        {!searchOpen && timing.behind && <div class="room-sync">
          {timing.frame?.stamp == null ? <span>{timing.missing ? 'Chat paused' : 'No stream clock'}</span>
            : <button type="button" aria-pressed={timing.delayed} onClick={() => { timing.choice(true); timing.resume(); jump() }}>With video</button>}
          <button type="button" aria-pressed={!timing.delayed}
            onClick={() => { timing.choice(false); timing.resume(); jump() }}>Live chat</button>
          <button type="button" class="chat-icon" aria-label="Chat timing options" title="Chat timing options"
            onClick={event => toggle('settings', event.currentTarget)}><SlidersHorizontal size={16} /></button>
        </div>}
        {showActivity && <ActivityFeed items={currentActivity} prefs={prefs} muted={hidden} />}
        {searchOpen && <RoomSearch query={searchQuery} change={setSearchQuery} count={filtered.length}
          mentions={!!self} shown={reading} close={closeSearch} trigger={searchButton} />}
        {pinned && !searchOpen && <div class="pin"><Pin size={16} aria-label="Pinned" /><Message key={pinned.id} row={pinned} viewer={self?.login} prefs={prefs} emotes={emotes} badges={badges}
          inspect={inspect} offset={offset(pinned)} seekStamp={timing.seek} parent={pinned.replyTo ? parents?.get(pinned.replyTo) : undefined} /></div>}
        <div class="chat-panes">
          <div class="chat-feed">
            <div class="messages live-log" ref={feed} role="log" tabIndex={0} style={{ fontSize: prefs.fontSize }}
              onPointerEnter={event => { if (event.pointerType === 'mouse') setHovering(true) }}
              onPointerLeave={() => setHovering(false)}
              aria-label="Messages" aria-keyshortcuts="Enter" onKeyDown={event => messageActionsKeyDown(event, prefs.reverse)}
              onScroll={onScroll}>{lines}</div>
            {!filtered.length && searchQuery.trim() && <p class="chat-empty">No matching messages</p>}
            {(timing.held || !follow || timing.delayed && pending > 0 && timing.frame?.live != null || timing.away) &&
              <div class={'jump-group' + (prefs.reverse ? ' top' : '')}>
                {timing.held || !follow ? <button type="button" class="jump-chat" onClick={timing.held ? togglePause : jump}>
                  {prefs.reverse ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
                  {timing.held ? 'Resume chat' : 'Jump to latest'}
                </button> : <>
                  {timing.away && catchUp && <button type="button" class="jump-chat" title="While you were away"
                    onClick={event => catchUp(event.currentTarget)}>
                    <History size={15} />Catch up
                  </button>}
                  {timing.delayed && pending > 0 && timing.frame?.live != null &&
                    <button type="button" class="jump-chat" onClick={timing.goLive}>
                      <FastForward size={13} />{pending} newer · Go live
                    </button>}
                </>}
              </div>}
          </div>
          {thread && !!threadRows?.length && <ReplyThread key={thread.id} rows={threadRows} viewer={self}
            render={row => message(row, true)} shown={reading} close={closeThread} size={prefs.fontSize} />}
        </div>
        {notice && <p role="status">{notice}</p>}
        {bonus.stopped && <p role="status">Auto-claim stopped. Check your points.</p>}
        {status !== 'joined' && <p role="status">{status === 'unavailable' ? <>
          Guest chat unavailable. <button onClick={() => setAttempt(n => n + 1)}>Retry chat</button>
        </> : 'Connecting…'}</p>}
        {prefs.anonymous ? <>{mode}<div class="chat-actions"><p class="guest"><LockKeyhole size={15} />Anonymous chat</p>{tools}</div></>
          : <Composer emotes={emotes} emoteRevision={emoteRevision} rows={visible} insert={insert} avatar={auth ? avatar : undefined} dockDraft={dockDraft}
            mode={mode} modesId={mode ? modesId : undefined} ready={status === 'joined' || status === 'unavailable'}
            onSearch={find} review={holding ? (trigger, send) => setPanel({ kind: 'send', trigger, send }) : undefined}
            signIn={auth ? undefined : signIn} tools={tools} open={openSelection}
            slow={modes.slow} account={account} viewer={self} accepted={accepted} ensure={ensure}
            reply={reply} replying={!!replyId} cancelReply={() => setReplyId(undefined)} />}
  </RoomShell>
}
