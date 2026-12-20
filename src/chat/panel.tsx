import type { ButtonHTMLAttributes, ComponentChildren } from 'preact'
import type { Session } from '../auth'
import type { EmoteMap } from './emotes'
import type { Row } from './history'
import type { Preferences } from './preferences'

import {
  ArrowDown, ArrowDownUp, ArrowLeftFromLine, ArrowRightFromLine, ArrowUp, AtSign, LockKeyhole, BookOpen, Pin,
  Activity, Coins, Diamond, Info, Search, Settings, Shield, UsersRound, X,
} from 'lucide-preact'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { channelHref, chatHref, openChatWindow } from '../routes'
import { compactCount } from '../catalog'
import { chatError, type ChatSnapshot, type SaveChat } from './account'
import { useChatAccount } from './use-account'
import { useChatScroll } from './scroll'
import { Composer, rulesKey } from './composer'
import type { ChatSelection } from './commands'
import { canDelete } from './submit'
import { RoomEvents } from './events'
import { People } from './people'
import { ModeratorTools } from './moderation'
import { Identity } from './identity'
import { Rewards } from './rewards'
import { useFreeBonuses } from './points'
import { Cheer, DeleteMessage, Help, PublicRules, Rules } from './controls'
import { joinChat, type ChatModes } from './irc'
import { prependHistory, updateRows, type Moderation } from './history'
import { guestHistory } from './recent'
import { loadEmotes } from './emotes'
import { isGroupedContinuation, matchesSearch, searchesMentions, threadMessages, toggleUserInList } from './filters'
import { classify, isBlocked, isTracked } from './preferences'
import { ChatSize, Message, messageActionsKeyDown, RecentChatters, useRowStripes, ViewerCard, type ChatBadges } from './messages'
import { ActivityFeed, addActivity, reconcileActivity, type ActivityItem } from './activity'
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
  snapshot?: ChatSnapshot
  liveVideo?: HTMLVideoElement
  saveChat: SaveChat
  buyBits?: () => void
}
type ChatFlag =
  | 'anonymous' | 'left' | 'pauseHover' | 'reverse' | 'timestamps' | 'stripes' | 'readable' | 'theater'
  | 'groupConsecutive' | 'hideBadges' | 'hideEmotes' | 'roleStyle'
  | 'first' | 'pinned' | 'sound' | 'restore'
  | 'hideBots' | 'hideCommands' | 'hideActions' | 'hideShared'

const settingsGroups: ReadonlyArray<{ heading: string, items: ReadonlyArray<[ChatFlag, string]> }> = [
  {
    heading: 'Layout & display',
    items: [
      ['anonymous', 'Anonymous chat'],
      ['left', 'Chat on the left'],
      ['reverse', 'Newest first'],
      ['pauseHover', 'Pause scrolling on hover'],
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
      ['hideShared', 'Hide messages from other channels'],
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

const withoutMentions = (query: string) => query.split(/\s+/).filter(token => token.toLowerCase() !== 'to:me').join(' ').trim()

const chime = (context: AudioContext) => {
  const note = context.createOscillator()
  const gain = context.createGain()
  note.connect(gain).connect(context.destination)
  gain.gain.setValueAtTime(0.06, context.currentTime)
  gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18)
  note.start()
  note.stop(context.currentTime + 0.2)
}

type Panel = { trigger: HTMLElement } & (ChatSelection | { kind: 'settings', id?: never })

const titles: Record<Panel['kind'], string> = {
  settings: 'Chat settings', people: 'People in chat', chatters: 'Recent chatters', viewer: 'Viewer card', identity: 'Chat identity',
  rules: 'Chat rules', delete: 'Delete message', help: 'Chat commands', rewards: 'Channel Points',
  moderation: 'Moderation', cheer: 'Cheer', moderators: 'Moderators', vips: 'VIPs',
}

const ChatPanel = ({ panel, dismiss, children }: { panel: Panel, dismiss: () => void, children: ComponentChildren }) => {
  const box = useRef<HTMLDivElement>(null)
  const title = titles[panel.kind]
  const close = () => {
    dismiss()
    panel.trigger.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    const root = box.current!
    const outside = (event: Event) => {
      const target = event.target as Node
      // A toolbar button toggles its panel. Returning to the draft abandons an open command review.
      if (root.contains(target) || (panel.trigger instanceof HTMLButtonElement && panel.trigger.contains(target))) return
      dismiss()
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
  const atTop = ['chatters', 'people', 'viewer', 'moderators', 'vips'].includes(panel.kind)
  return <div class="chat-panel" data-edge={atTop ? 'top' : 'bottom'} ref={box} role="dialog" tabIndex={-1} aria-label={title}>
    <div class="chat-panel-head">
      <strong>{title}</strong>
      <button class="chat-icon" aria-label="Close" title="Close" onClick={close}><X size={18} /></button>
    </div>
    {children}
    {panel.kind === 'settings' && <button class="chat-done" onClick={close}>Done</button>}
  </div>
}

/** A single, native chat surface remains mounted through account, transport and room failures. */
export const Chat = ({ login, session, signIn, prefs, change, hide, badges, avatar, snapshot, saveChat, buyBits, liveVideo }: Options) => {
  const [panel, setPanel] = useState<Panel>()
  const { feed, follow, jump, setHovering, onScroll } = useChatScroll(prefs.reverse, prefs.pauseHover)
  const insert = useRef<((text: string) => void) | null>(null)
  const [readMarkId, setReadMarkId] = useState<string>()
  const [activity, setActivity] = useState<ActivityItem[]>([])
  const sharedHistory = useRef(new Set<string>())
  const [watchActivity, setWatchActivity] = useState(false)
  const [modActivity, setModActivity] = useState(true)
  const [viewChoice, setViewChoice] = useState<boolean>()
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [thread, setThread] = useState<{ id: string, search?: string }>()
  const searchInput = useRef<HTMLInputElement>(null)
  const searchButton = useRef<HTMLButtonElement>(null)
  const audio = useRef<AudioContext | undefined>(undefined)
  const [accepted, setAccepted] = useState<string>()
  const [replyId, setReplyId] = useState<string>()
  const [muted, setMuted] = useState<string[]>([])
  const mutedRef = useRef(muted)
  mutedRef.current = muted
  const [failure, setFailure] = useState('')
  const latest = useRef(prefs)
  latest.current = prefs
  const [rows, setRows] = useState<Row[]>([])
  const stripes = useRowStripes(rows, prefs.stripes)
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
  const mode = modeLabel(modes)
  const [emotes, setEmotes] = useState<EmoteMap>(new Map())
  const [emoteRevision, setEmoteRevision] = useState(0)
  const auth = prefs.anonymous ? undefined : session
  const { account, viewer: self, recent: earlier, ensure, update } = useChatAccount(auth, login, room, snapshot, saveChat)
  const eligible = self?.mod && room === self.channelID
  const modView = eligible && (viewChoice ?? prefs.autoModView)
  const showActivity = modView ? modActivity : watchActivity
  useLayoutEffect(() => {
    setViewChoice(undefined)
    setModActivity(true)
  }, [account, self?.id, eligible, prefs.autoModView])
  const onPoints = useCallback((points: number) => update({ points }), [update])
  const canClaim = self?.points != null && room === self.channelID
  const watching = canClaim && !panel && status === 'joined'
  const bonus = useFreeBonuses(account, self, watching ? liveVideo : undefined, onPoints)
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
    setThread(old => old?.search ? { ...old, search: withoutMentions(old.search) } : old)
  }, [account])
  const requiresAccount = panel && ['identity', 'rewards', 'moderation', 'cheer', 'rules', 'people'].includes(panel.kind)
  useEffect(() => {
    if (requiresAccount && account && !self) {
      let current = true
      void ensure().catch(error => { if (current) setFailure(chatError(error)) })
      return () => { current = false }
    }
  }, [panel, account, !!self])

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
    setWatchActivity(false)
    jump()
    setReadMarkId(undefined)
    setSearchOpen(false)
    setSearchQuery('')
    setThread(undefined)
  }, [login])
  useLayoutEffect(() => {
    if (searchOpen) searchInput.current?.focus({ preventScroll: true })
  }, [searchOpen])
  useLayoutEffect(() => {
    const controller = new AbortController()
    const insertEarlier = (messages: Row[]) => {
      if (controller.signal.aborted) return
      const allowed = messages.filter(row => !isBlocked(row, latest.current))
      const changes = moderation.current.slice()
      const shared = allowed.filter(row => row.shared)
      sharedHistory.current = new Set(shared.map(row => row.id))
      if (shared.length) setActivity(old => reconcileActivity(old, shared))
      setRows(old => prependHistory(old, allowed, changes))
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
        if (mutedRef.current.includes(event.message.login) || isBlocked(event.message, current)) return
        const kind = classify(event.message, current)
        if (kind !== 'hidden' && (kind === 'highlight' || isTracked(event.message.login, current)) && current.sound && audio.current) {
          chime(audio.current)
        }
      }
      if (event.type !== 'message' || event.message.bits || event.message.notice || event.message.reward) {
        const time = Date.now()
        setActivity(old => addActivity(old, event, time))
      } else if (event.message.shared) {
        setActivity(old => reconcileActivity(old, [event.message]))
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

  const visible = rows.filter(row => !muted.includes(row.login) && classify(row, prefs) !== 'hidden')
  const viewer = panel?.kind === 'viewer' ? visible.findLast(row => !row.removed && row.login === panel.login) ??
    (panel.listing ? {
      id: '', userId: '', displayName: panel.login, login: panel.login, color: '', first: false, text: '', emotes: [],
    } : undefined) : undefined
  useLayoutEffect(() => {
    if (panel?.kind === 'viewer' && !viewer) setPanel(undefined)
  }, [panel, viewer])
  const threadRows = thread ? threadMessages(visible, thread.id) : undefined
  const backToChat = () => {
    setSearchQuery(thread?.search ?? '')
    setSearchOpen(!!thread?.search)
    setThread(undefined)
  }
  useLayoutEffect(() => {
    if (thread && !threadRows?.length) backToChat()
  }, [thread, threadRows?.length])
  const inspect = useCallback((login: string, trigger: HTMLButtonElement, id?: string) => {
    setPanel({ kind: 'viewer', login, id, trigger })
  }, [])
  const toggleMark = useCallback((id: string) => {
    setReadMarkId(old => old === id ? undefined : id)
  }, [])
  const openThread = useCallback((id: string) => {
    setThread({ id, search: searchQuery || undefined })
    setSearchOpen(false)
    setSearchQuery('')
  }, [searchQuery])
  const pinned = prefs.pinned && visible.findLast(row => !row.earlier && !row.removed && classify(row, prefs) === 'highlight')
  const parents = visible.some(row => row.replyTo) ? new Map(visible.map(row => [row.id, row])) : undefined
  const scope = threadRows?.length ? threadRows : visible
  const filtered = searchQuery.trim()
    ? scope.filter(row => matchesSearch(row, searchQuery, self, row.replyTo ? parents?.get(row.replyTo) : undefined)) : scope
  const mentions = searchesMentions(searchQuery)
  const ordered = prefs.reverse ? filtered.toReversed() : filtered
  const order = prefs.reverse ? 'Show newest at bottom' : 'Show newest at top'
  const toggle = (kind: 'settings' | 'chatters', trigger: HTMLButtonElement) => setPanel(panel?.kind === kind ? undefined : { kind, trigger })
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
    {auth && <button type="button" class="chat-icon" title="Chat rules" aria-label="Chat rules" aria-haspopup="dialog"
      aria-expanded={panel?.kind === 'rules'} onClick={event => showPanel('rules', event.currentTarget)}><BookOpen size={18} /></button>}
    <button type="button" class="chat-icon" title="Chat settings" aria-label="Chat settings" aria-haspopup="dialog"
      aria-expanded={panel?.kind === 'settings'} onClick={event => toggle('settings', event.currentTarget)}>
      <Settings size={19} />
    </button>
  </>

  return <aside class="chat" aria-label="Stream chat">
    <div class="chat-surface">
      <div class="chat-head">
        {hide && <button type="button" class="chat-icon" title="Hide chat" aria-label="Hide chat" onClick={hide}>
          {prefs.left ? <ArrowLeftFromLine size={18} /> : <ArrowRightFromLine size={18} />}
        </button>}
        <strong>{hide ? 'Stream Chat' : <a href={channelHref(login)} title="Open channel">#{login}</a>}</strong>
        <div class="chat-head-tools">
          {eligible && <button type="button" class="chat-icon" title="Mod View" aria-label="Mod View"
            aria-pressed={modView} onClick={() => setViewChoice(!modView)}><Shield size={18} /></button>}
          <button type="button" class="chat-icon" title="Activity feed" aria-label="Activity feed"
            aria-expanded={showActivity} onClick={() => (modView ? setModActivity : setWatchActivity)(value => !value)}>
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
      {panel && <ChatPanel key={panel.kind + ':' + (panel.id ?? '')} panel={panel} dismiss={() => setPanel(undefined)}>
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
          <People account={account} viewer={self} login={login} muted={muted} rows={visible}
            role={panel.kind === 'people' ? undefined : panel.kind}
            recent={() => showPanel('chatters', panel.trigger)}
            select={name => setPanel({ kind: 'viewer', login: name, trigger: panel.trigger, listing: true })} />}
        {panel.kind === 'chatters' && <RecentChatters rows={visible} readable={prefs.readable} badges={badges}
          inspect={login => setPanel({ kind: 'viewer', login, trigger: panel.trigger })} />}
        {viewer && <ViewerCard row={viewer} readable={prefs.readable} badges={badges}
          history={visible.filter(row => !row.removed && row.login === viewer.login)}
          tracked={isTracked(viewer.login, prefs)}
          onMute={() => { setMuted(names => [...names.slice(-99), viewer.login]); dismiss() }}
          onModerate={participant && panel.kind === 'viewer' ?
            () => setPanel({ kind: 'moderation', id: participant.id, trigger: panel.trigger }) : undefined}
          onToggleTrack={() => change({ ...prefs, trackedUsers: toggleUserInList(prefs.trackedUsers, viewer.login) })}
          onFilter={() => {
            setPanel(undefined)
            setThread(undefined)
            setSearchOpen(true)
            setSearchQuery('from:' + viewer.login)
          }}
          mention={prefs.anonymous ? undefined : () => {
            setPanel(undefined)
            insert.current?.('@' + viewer.login)
          }} />}
        {panel.kind === 'settings' && <div class="chat-options">
          <div class="chat-control-buttons">
            {hide && <a href={chatHref(login)} class="open-chat-window" target="_blank" rel="noreferrer noopener"
              onClick={event => {
                if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                openChatWindow(event.currentTarget.href)
                dismiss()
              }}>Popout chat</a>}
            <button onClick={() => showPanel('rules', panel.trigger)}>Chat rules</button>
            <button onClick={() => showPanel('help', panel.trigger)}>Chat commands</button>
            {self?.mod && <button onClick={() => showPanel('moderation', panel.trigger)}>Moderation</button>}
          </div>
          {!!muted.length && <div class="chat-muted"><h3 class="chat-group">Muted in this room</h3>
            {muted.map(name => <button key={name} onClick={() => setMuted(names => names.filter(n => n !== name))}>
              Unmute @{name}
            </button>)}
          </div>}
          <ChatSize prefs={prefs} change={change} />
          {(eligible || prefs.autoModView) && <label class="toggle"><input type="checkbox" checked={prefs.autoModView}
            onChange={event => change({ ...prefs, autoModView: event.currentTarget.checked })} />Start in Mod View where I moderate</label>}
          {canClaim && (liveVideo || bonus.enabled || bonus.stopped) && <label class="toggle"
            onClickCapture={event => { if (!event.isTrusted) event.preventDefault() }}>
            <input type="checkbox" checked={bonus.enabled} onClick={event => {
              if (event.isTrusted) bonus.toggle(event.currentTarget.checked)
            }} />Auto-claim free bonuses in this room</label>}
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
      <div class="chat-body">
        {modView && <div class="moderator-tools" role="group" aria-label="Moderator tools">
          <button onClick={event => showPanel('moderation', event.currentTarget)}>Moderation</button>
          <button onClick={event => showPanel('moderators', event.currentTarget)}>Moderators</button>
          <button onClick={event => showPanel('vips', event.currentTarget)}>VIPs</button>
        </div>}
        <RoomEvents account={account} viewer={self} login={login} prefs={prefs} rows={rows}
          moderation={moderation.current} muted={muted} onPoints={onPoints} />
        {showActivity && <ActivityFeed items={activity} prefs={prefs} muted={muted} />}
        {searchOpen && <div class="chat-search">
          <input ref={searchInput} type="search" aria-label="Search messages" placeholder={threadRows?.length ? 'Search this thread' : 'Search messages or from:user'}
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
          {self && <button type="button" class="chat-icon" aria-label="Mentions and replies" title="Mentions and replies"
            aria-pressed={mentions} onClick={() => {
              setSearchQuery(mentions ? withoutMentions(searchQuery) : ('to:me ' + searchQuery).trim())
              searchInput.current?.focus({ preventScroll: true })
            }}><AtSign size={16} /></button>}
          <button type="button" class="chat-icon" aria-label="Close search" title="Close search" onClick={() => {
            setSearchOpen(false)
            setSearchQuery('')
            searchButton.current?.focus({ preventScroll: true })
          }}><X size={16} /></button>
        </div>}
        {threadRows && threadRows.length > 0 && <div class="chat-thread-bar">
          <span>Thread ({threadRows.length})</span>
          <button type="button" onClick={backToChat}>{thread?.search ? 'Back to search' : 'Back to all chat'}</button>
        </div>}
        {pinned && <div class="pin"><Pin size={16} aria-label="Pinned" /><Message key={pinned.id} row={pinned} viewer={self?.login} prefs={prefs} emotes={emotes} badges={badges}
          inspect={inspect} parent={pinned.replyTo ? parents?.get(pinned.replyTo) : undefined} /></div>}
        <div class="chat-feed">
          <div class="messages live-log" ref={feed} role="log" tabIndex={0} style={{ fontSize: prefs.fontSize }}
            onPointerEnter={event => { if (event.pointerType === 'mouse') setHovering(true) }}
            onPointerLeave={() => setHovering(false)}
            aria-label="Messages" aria-keyshortcuts="Enter" onKeyDown={event => messageActionsKeyDown(event, prefs.reverse)}
            onScroll={onScroll}>
            {ordered.flatMap((row, index) => {
              const grouped = !prefs.reverse && prefs.groupConsecutive && isGroupedContinuation(ordered[index - 1], row)
              const marked = row.id === readMarkId
              const node = <Message key={row.id} row={row} viewer={self?.login} prefs={prefs} emotes={emotes} badges={badges}
                inspect={inspect} parent={row.replyTo ? parents?.get(row.replyTo) : undefined}
                grouped={grouped} tracked={isTracked(row.login, prefs)} marked={marked} striped={stripes?.get(row.id)}
                onReply={auth ? replyTo : undefined} onDelete={self && canDelete(self, row) ? remove : undefined}
                onModerate={modView && !row.shared && row.userId && row.userId !== self.id &&
                  row.userId !== self.channelID ? moderate : undefined}
                onMark={toggleMark} onThread={!thread && row.replyTo ? openThread : undefined} />
              if (!marked) return [node]
              const divider = <div key={'mark:' + row.id} class="read-mark" role="separator" aria-label="Read up to here">
                <span>Read up to here</span>
                <button type="button" class="read-mark-clear" aria-label="Clear read mark" title="Clear read mark"
                  onClick={() => setReadMarkId(undefined)}><X size={13} /></button>
              </div>
              return prefs.reverse ? [divider, node] : [node, divider]
            })}
          </div>
          {!follow && <button class={'jump-chat' + (prefs.reverse ? ' top' : '')} onClick={jump}>
            {prefs.reverse ? <ArrowUp size={16} /> : <ArrowDown size={16} />} Jump to latest
          </button>}
        </div>
        {notice && <p role="status">{notice}</p>}
        {bonus.stopped && <p role="status">Auto-claim stopped. Check your points.</p>}
        {status !== 'joined' && <p role="status">{status === 'unavailable' ? <>
          Guest chat unavailable. <button onClick={() => setAttempt(n => n + 1)}>Retry chat</button>
        </> : 'Connecting…'}</p>}
        {mode && <div class="chat-modes" role="status" aria-label="Chat modes" aria-atomic="true">
          <Info size={20} aria-hidden="true" /><span id={modesId}>{mode}</span>
        </div>}
        {prefs.anonymous ? <div class="chat-actions"><p class="guest"><LockKeyhole size={15} />Anonymous chat</p>{tools}</div>
          : <Composer emotes={emotes} emoteRevision={emoteRevision} rows={visible} insert={insert} avatar={auth ? avatar : undefined}
            modesId={mode ? modesId : undefined} ready={status === 'joined' || status === 'unavailable'}
            onSearch={query => {
              setThread(undefined)
              setSearchOpen(true)
              setSearchQuery(query)
            }}
            signIn={auth ? undefined : signIn} tools={tools} open={openSelection}
            slow={modes.slow} account={account} viewer={self} accepted={accepted} ensure={ensure}
            reply={reply} replying={!!replyId} cancelReply={() => setReplyId(undefined)} />}
      </div>
    </div>
  </aside>
}
