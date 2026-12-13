import type { ButtonHTMLAttributes, ComponentChildren, Ref } from 'preact'
import type { Session } from '../auth'
import type { EmoteMap } from './emotes'
import type { Row } from './history'
import type { Preferences } from './preferences'

import {
  ArrowDown, ArrowDownUp, ArrowLeftFromLine, ArrowRightFromLine, ArrowUp, LockKeyhole, Pin,
  Settings, Smile, UserRoundPen, UsersRound, X,
} from 'lucide-preact'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { AttachedChat } from '../attached'
import { joinChat } from './irc'
import { updateRows } from './history'
import { complete, draftEmotes, loadEmotes } from './emotes'
import { classify } from './preferences'
import { Message, RecentChatters, ViewerCard, type ChatBadges } from './messages'
import './chat.css'

type Options = {
  prefs: Preferences
  change: (next: Preferences) => void
  login: string
  session?: Session
  signIn: ButtonHTMLAttributes<HTMLButtonElement>
  hide?: () => void
  badges?: ChatBadges
}
const labels = {
  anonymous: 'Anonymous chat', left: 'Chat on the left', reverse: 'Newest first',
  timestamps: 'Show timestamps',
  stripes: 'Alternate row colors', readable: 'Readable names', restore: 'Show removed messages',
  first: 'Highlight first messages', pinned: 'Pin latest highlight', sound: 'Sound on highlights', theater: 'Theater mode',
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
          <img alt={code} src={url} loading="lazy" referrerPolicy="no-referrer" />
        </button>)}
      {matches.length > limit && <button type="button" onClick={() => setLimit(limit + 48)}>More emotes</button>}
      {!matches.length && <span role="status">No matching emotes</span>}
    </div>
  </div>
}

type Editor = 'chat' | 'identity'

const Composer = ({ emotes, rows, open, signIn, ready, tools, insert }: {
  emotes: EmoteMap, rows: Row[], open: (editor: Editor) => void, signIn?: Options['signIn'], ready: boolean, tools: ComponentChildren,
  insert: Ref<(text: string) => void>,
}) => {
  const [copyError, setCopyError] = useState(false)
  const [draft, setDraft] = useState('')
  const [choosing, setChoosing] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const cycle = useRef<{ start: number, end: number, prefix: string, matches: string[], index: number } | undefined>(undefined)
  const revision = useRef(0)
  const remaining = 500 - [...draft].length
  const copyingDraft = !!draft.trim() && !copyError
  const action = copyingDraft ? 'Copy and open Twitch chat' : 'Open Twitch chat'
  const hasEmotes = emotes.size > 0 || rows.some(row => !row.removed && row.emotes.length)
  const edit = (text: string) => {
    revision.current++
    setDraft(text)
    setCopyError(false)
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
      if (signIn || remaining < 0) return
      if (!copyingDraft) return open('chat')
      const field = input.current
      const copying = ++revision.current
      const current = () => copying === revision.current && field?.isConnected && field.getClientRects().length > 0
      const failed = () => {
        if (!current()) return
        field?.focus()
        field?.select()
        setCopyError(true)
      }
      if (!navigator.clipboard?.writeText) return failed()
      void navigator.clipboard.writeText(draft).then(() => {
        if (current()) open('chat')
      }, failed)
    }}>
      <div class="draft">
        {!signIn && <button type="button" class="chat-icon" aria-label="Chat identity"
          title="Manage badges and name color on Twitch" onClick={() => { revision.current++; open('identity') }}>
          <UserRoundPen size={18} />
        </button>}
        <input ref={input} aria-label={signIn ? 'Chat draft' : 'Message'} placeholder="Draft a message" autoComplete="off" value={draft}
          onInput={event => { reset(); edit(event.currentTarget.value) }}
          onBlur={reset} onPointerDown={reset}
          onKeyDown={event => {
            if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
            const field = event.currentTarget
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
      {copyError && <small role="status">Copy the draft, then open Twitch chat.</small>}
      <div class="chat-actions">
        {tools}
        {remaining < 50 && <small aria-live="polite">{remaining}</small>}
        {signIn ? ready && <button class="primary" {...signIn}>Sign in to chat</button>
          : <button class="primary" disabled={remaining < 0} aria-label={action}
            title={copyingDraft ? 'Copy the draft and open chat on Twitch' : 'Open chat on Twitch'}>
            {copyingDraft ? 'Copy & open' : 'Open chat'}
          </button>}
      </div>
    </form>
  </div>
}

/** Guest chat stays connected while the viewer opens or closes Twitch's own composer. */
export const Chat = ({ login, session, signIn, prefs, change, hide, badges }: Options) => {
  const [panel, setPanel] = useState<Panel>()
  const feed = useRef<HTMLDivElement>(null)
  const insert = useRef<((text: string) => void) | null>(null)
  const [follow, setFollow] = useState(true)
  const audio = useRef<AudioContext | undefined>(undefined)
  const [editor, setEditor] = useState<Editor>()
  const latest = useRef(prefs)
  latest.current = prefs
  const [rows, setRows] = useState<Row[]>([])
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState('connecting')
  const [room, setRoom] = useState('')
  const [notice, setNotice] = useState('')
  const [emotes, setEmotes] = useState<EmoteMap>(new Map())
  const auth = prefs.anonymous ? undefined : session
  useEffect(() => { if (!auth) setEditor(undefined) }, [auth])

  useEffect(() => {
    if (!prefs.sound) return
    const context = new AudioContext()
    audio.current = context
    return () => {
      audio.current = undefined
      void context.close()
    }
  }, [prefs.sound])

  useEffect(() => {
    setRows([])
    setFollow(true)
  }, [login])
  useEffect(() => {
    setNotice('')
    const chat = joinChat(login, event => {
      if (event.type === 'status') return setStatus(event.status)
      if (event.type === 'room') return setRoom(event.id)
      if (event.type === 'notice') return setNotice(event.text)
      const current = latest.current
      if (event.type === 'message') {
        const kind = classify(event.message, current)
        if (kind === 'hidden') return
        if (kind === 'highlight' && current.sound && audio.current) chime(audio.current)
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
  }, [rows, prefs, emotes, follow, status, notice])

  const visible = rows.filter(row => classify(row, prefs) !== 'hidden')
  const viewer = panel?.kind === 'viewer' ? visible.findLast(row => !row.removed && row.login === panel.login) : undefined
  useLayoutEffect(() => {
    if (panel?.kind === 'viewer' && !viewer) setPanel(undefined)
  }, [panel, viewer])
  const inspect = useCallback((login: string, trigger: HTMLButtonElement) => {
    setPanel({ kind: 'viewer', login, trigger })
  }, [])
  const pinned = prefs.pinned && visible.findLast(row => !row.removed && classify(row, prefs) === 'highlight')
  const parents = visible.some(row => row.replyTo) ? new Map(visible.map(row => [row.id, row])) : undefined
  const renderRow = (row: Row) => <Message key={row.id} row={row} prefs={prefs} emotes={emotes} badges={badges}
    inspect={inspect} parent={row.replyTo ? parents?.get(row.replyTo) : undefined} />
  const order = prefs.reverse ? 'Show newest at bottom' : 'Show newest at top'
  const toggle = (kind: 'settings' | 'chatters', trigger: HTMLButtonElement) => setPanel(panel?.kind === kind ? undefined : { kind, trigger })
  const tools = <>
    <button type="button" class="chat-icon chat-order" title={order} aria-label={order} onClick={() => change({ ...prefs, reverse: !prefs.reverse })}>
      <ArrowDownUp size={17} />
    </button>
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
        {auth ? <div class="chat-tabs" role="group" aria-label="Chat view">
          <button aria-pressed={!editor} onClick={() => setEditor(undefined)}>Tally</button>
          <button aria-pressed={!!editor} onClick={() => setEditor(editor ?? 'chat')}>Twitch chat</button>
        </div> : <strong>Stream Chat</strong>}
        <button type="button" class="chat-icon" title="Recent chatters" aria-label="Recent chatters" aria-haspopup="dialog"
          aria-expanded={panel?.kind === 'chatters'} onClick={event => toggle('chatters', event.currentTarget)}>
          <UsersRound size={19} />
        </button>
      </div>
      {panel && <ChatPanel panel={panel} dismiss={() => setPanel(undefined)}>
        {panel.kind === 'chatters' && <RecentChatters rows={visible} readable={prefs.readable} badges={badges} inspect={inspect} />}
        {viewer && <ViewerCard row={viewer} readable={prefs.readable} badges={badges}
          mention={prefs.anonymous || editor ? undefined : () => {
            setPanel(undefined)
            insert.current?.('@' + viewer.login)
          }} />}
        {panel.kind === 'settings' && <div class="chat-options">
          {(Object.keys(labels) as (keyof typeof labels)[]).map(key =>
            <label class="toggle" key={key}><input type="checkbox" checked={prefs[key]}
              onChange={event => change({ ...prefs, [key]: event.currentTarget.checked })} />{labels[key]}</label>)}
          {(['highlight', 'blocked'] as const).map(key => <label key={key}>
            {key === 'highlight' ? 'Highlight words' : 'Blocked words'}
            <input value={prefs[key]} placeholder="Separate with commas" maxLength={300}
              onInput={event => change({ ...prefs, [key]: event.currentTarget.value })} />
          </label>)}
        </div>}
      </ChatPanel>}
      {auth && editor && <AttachedChat session={auth} login={login} identity={editor === 'identity'} />}
      <div class="chat-body" hidden={!!auth && !!editor}>
        {pinned && <div class="pin"><Pin size={16} aria-label="Pinned" />{renderRow(pinned)}</div>}
        <div class="chat-feed">
          <div class={'messages' + (prefs.stripes ? ' stripes' : '')} ref={feed} role="log" tabIndex={0}
            aria-label="Messages" onScroll={event => {
              const el = event.currentTarget
              setFollow(prefs.reverse ? el.scrollTop < 30 : el.scrollHeight - el.scrollTop - el.clientHeight < 30)
            }}>
            {(prefs.reverse ? visible.toReversed() : visible).map(renderRow)}
          </div>
          {!follow && <button class={'jump-chat' + (prefs.reverse ? ' top' : '')} onClick={() => setFollow(true)}>
            {prefs.reverse ? <ArrowUp size={16} /> : <ArrowDown size={16} />} Jump to latest
          </button>}
        </div>
        {notice && <p role="status">{notice}</p>}
        {status !== 'joined' && <p role="status">{status === 'unavailable' ? <>
          Guest chat unavailable. <button onClick={() => setAttempt(n => n + 1)}>Retry chat</button>
        </> : 'Connecting…'}</p>}
        {prefs.anonymous ? <div class="chat-actions"><p class="guest"><LockKeyhole size={15} />Anonymous chat</p>{tools}</div>
          : <Composer emotes={emotes} rows={visible} insert={insert} ready={status === 'joined' || status === 'unavailable'}
            signIn={auth ? undefined : signIn} tools={tools} open={setEditor} />}
      </div>
    </div>
  </aside>
}
