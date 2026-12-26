import type { ButtonHTMLAttributes, ComponentChildren, Ref } from 'preact'
import { Clock3, Search, Smile, UserRound, X } from 'lucide-preact'
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Avatar, onPress, useBack } from '../ui'
import type { Row } from './history'
import { complete, draftEmotes, type EmoteMap } from './emotes'
import { EmoteImage } from './emote-images'
import { ownEmotes } from './own-emotes'
import { parseSearchCommand, previewText, searchesMentions } from './filters'
import { chatError, ChatError, type ChatAccount, type ChatViewer } from './account'
import { sendMessage } from './submit'
import { chatCommands, selectChatCommand, type ChatSelection } from './commands'
import { virtualGridRange } from './virtual-grid'
import { revealChat } from './chat-panel'

const EmotePicker = ({ emotes, select, close, loading, recent }: {
  recent: readonly string[]
  emotes: EmoteMap, select: (code: string) => void, close: () => void, loading: boolean,
}) => {
  const field = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // Opening the quick drawer alone should not summon a phone keyboard.
    const first = matchMedia('(pointer: coarse)').matches
      ? scroller.current?.querySelector<HTMLButtonElement>('button') : field.current
    first?.focus({ preventScroll: true })
  }, [])
  const [library, setLibrary] = useState(false)
  const [query, setQuery] = useState('')
  const [provider, setProvider] = useState('')
  const [scrollTop, setScrollTop] = useState(0)
  const [box, setBox] = useState({ width: 280, height: 210 })
  const search = query.trim().toLowerCase()
  const providers = useMemo(() => [...new Set([...emotes.values()].map(item => item.provider))], [emotes])
  const compact = !library && !search && !provider
  const matches = useMemo(() => {
    if (compact) {
      const priority = new Set(recent)
      return [...recent.flatMap(code => emotes.get(code) ?? []), ...[...emotes.values()].filter(item => !priority.has(item.code))]
    }
    return [...emotes.values()].filter(emote =>
      (!provider || provider === emote.provider) && emote.code.toLowerCase().includes(search))
  }, [emotes, provider, search, recent, compact])

  useLayoutEffect(() => {
    const node = scroller.current
    if (!node) return
    setScrollTop(0)
    const measure = () => {
      const width = node.clientWidth
      const height = node.clientHeight
      if (width > 0 || height > 0) setBox(old => old.width === width && old.height === height ? old : { width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [search, provider, compact])

  const size = compact ? 44 : 36
  const range = virtualGridRange({ ...box, scrollTop, total: matches.length, cellSize: size, rowHeight: size })
  // Returning to the same offset within a frame can coalesce away the scroll event on the old grid.
  const resultsKey = Number(compact) + ':' + provider + ':' + search

  return <div class={'emote-picker' + (compact ? ' quick-emotes' : '')} role="group" aria-label="Emotes">
    <div>
      <input ref={field} type="search" aria-label="Search emotes" placeholder={compact ? 'Quick emotes' : 'Search emotes'} value={query}
        onInput={event => setQuery(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.isComposing || !matches[0]) return
          event.preventDefault()
          select(matches[0].code)
        }} />
      {compact && <button type="button" class="chat-icon" aria-label="All emotes" title="All emotes"
        onClick={() => { setLibrary(true); field.current?.focus({ preventScroll: true }) }}><Search size={16} /></button>}
      <button type="button" class="chat-icon" aria-label="Close emotes" onClick={close}><X size={18} /></button>
    </div>
    {!compact && providers.length > 1 && <div class="emote-providers">{['', ...providers].map(name =>
      <button key={name} type="button" aria-pressed={provider === name} onClick={() => {
        setProvider(name)
        field.current?.focus()
      }}>{name || 'All'}</button>)}</div>}
    <div key={resultsKey} class="emote-grid" ref={scroller} onScroll={event => setScrollTop(event.currentTarget.scrollTop)}>
      {matches.length ? <div class="emote-grid-spacer" style={{ height: range.totalHeight + 'px' }}>
        <div class="emote-grid-window" style={{
          transform: 'translateY(' + range.offsetTop + 'px)',
          gridAutoRows: size + 'px',
          gridTemplateColumns: 'repeat(' + range.cols + ', minmax(0, 1fr))',
        }}>
          {matches.slice(range.startIndex, range.endIndex).map(emote =>
            <button type="button" class="chat-icon" key={emote.code} title={emote.code + ' · ' + emote.provider} onClick={() => select(emote.code)}>
              <EmoteImage emote={emote} lazy />
            </button>)}
        </div>
      </div> : <span role="status">{loading ? 'Loading emotes…' : 'No matching emotes'}</span>}
    </div>
  </div>
}

type Options = {
  emotes: EmoteMap, emoteRevision: number, rows: Row[], onSearch: (query: string) => void,
  signIn?: ButtonHTMLAttributes<HTMLButtonElement>, ready: boolean, tools: ComponentChildren,
  insert: Ref<(text: string) => void>, avatar?: string, modesId?: string, mode?: ComponentChildren,
  account?: ChatAccount, viewer?: ChatViewer, ensure: (refresh?: boolean) => Promise<ChatViewer>,
  accepted?: string, slow?: number, reply?: Row, replying: boolean, cancelReply: () => void,
  open: (selection: ChatSelection, trigger: HTMLElement) => void,
  review?: (trigger: HTMLInputElement, send: () => void) => void
  dockDraft?: { text: string }
}

/** Agree again when a channel's rules or the signed-in viewer change. */
export const rulesKey = (viewer: ChatViewer) => JSON.stringify([viewer.id, viewer.channelID, viewer.rules])

/** A failed or superseded submission leaves the current draft in this composer. */
export const Composer = ({ emotes, emoteRevision, rows, open, onSearch, signIn, ready, tools, insert, avatar, modesId, mode,
  account, viewer, ensure, accepted, reply, replying, cancelReply, slow, review, dockDraft }: Options) => {
  const [draft, setDraft] = useState(dockDraft?.text ?? '')
  const [choosing, setChoosing] = useState(false)
  const listId = useId()
  const [active, setActive] = useState<number>()
  const commands = useMemo(() => chatCommands(!!account, viewer?.mod), [!!account, viewer?.mod])
  const suggestions = active == null || choosing ? [] : commands.filter(([name]) => name.startsWith(draft.toLowerCase()))
  const expanded = suggestions.length > 0
  const selected = active != null ? suggestions[active]?.[0] : undefined
  useLayoutEffect(() => {
    if (selected) document.getElementById(listId + active)?.scrollIntoView({ block: 'nearest' })
  }, [listId, active, selected])
  const input = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (choosing || expanded) revealChat(box.current!)
  }, [choosing, expanded])
  const cycle = useRef<{ start: number, end: number, prefix: string, matches: string[], index: number } | undefined>(undefined)
  const revision = useRef(0)
  const remaining = 500 - [...draft].length
  const valid = !!draft.trim() && remaining >= 0
  const [own, setOwn] = useState<EmoteMap>()
  const [loading, setLoading] = useState(false)
  const [pending, setPending] = useState<'Sending…' | 'Checking…'>()
  const [feedback, setFeedback] = useState('')
  const [locked, setLocked] = useState(false)
  const [lastSent, setLastSent] = useState(0)
  const [cooldown, setCooldown] = useState(0)
  const history = useRef<string[]>([])
  const recent = useRef<string[]>([])
  const browsing = useRef<{ index: number, original: string } | undefined>(undefined)
  const busy = useRef(false)
  const target = useRef(reply)
  target.current = reply
  const picker = useMemo(() => own ? new Map([...emotes, ...own]) : emotes, [emotes, own])
  const hasEmotes = account || emotes.size > 0 || rows.some(row => !row.removed && row.emotes.length)
  const edit = (text: string) => {
    revision.current++
    setActive(undefined)
    setDraft(text)
    setFeedback('')
    setLocked(false)
  }

  useLayoutEffect(() => {
    history.current = []
    recent.current = []
    browsing.current = undefined
    setLastSent(0)
    if (signIn) {
      edit(dockDraft?.text ?? '')
      setChoosing(false)
      cycle.current = undefined
    }
    return () => { revision.current++ }
  }, [account])

  // A reply without its context or an uncertain send must never come back
  // as a fresh message. Only carry ordinary unsent text through the dock.
  useLayoutEffect(() => {
    if (dockDraft) dockDraft.text = replying || pending || locked ? '' : draft
  }, [dockDraft, draft, replying, pending, locked])

  useLayoutEffect(() => setOwn(undefined), [account, viewer?.id, viewer?.channelID, emoteRevision])
  useLayoutEffect(() => {
    if (!choosing || !account || !viewer || own) return
    const controller = new AbortController()
    setLoading(true)
    void ownEmotes(account, viewer, controller.signal).then(items => {
      if (!controller.signal.aborted) setOwn(items)
    }, () => {}).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => {
      controller.abort()
      setLoading(false)
    }
  }, [choosing, account, viewer?.id, viewer?.channelID, emoteRevision, own])

  useLayoutEffect(() => {
    if (replying) input.current?.focus({ preventScroll: true })
  }, [replying, reply?.id])

  useEffect(() => {
    if (!feedback || locked) return
    const timer = setTimeout(() => setFeedback(''), 6000)
    return () => clearTimeout(timer)
  }, [feedback, locked])

  useEffect(() => {
    if (!slow || !lastSent || viewer?.vip || viewer?.mod) return setCooldown(0)
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((lastSent + slow * 1000 - Date.now()) / 1000))
      setCooldown(seconds)
      if (!seconds) clearInterval(timer)
    }
    const timer = setInterval(tick, 500)
    tick()
    return () => clearInterval(timer)
  }, [slow, lastSent, viewer?.vip, viewer?.mod])

  useEffect(() => {
    if (!choosing) return
    const events = new AbortController()
    onPress(({ target }) => {
      if (target instanceof Element && box.current?.contains(target) && target.closest('.emote-picker, .chat-emotes')) return
      setChoosing(false)
    }, events.signal)
    return () => events.abort()
  }, [choosing])
  useBack(choosing, () => {
    setChoosing(false)
    box.current?.querySelector<HTMLElement>('.chat-emotes')?.focus({ preventScroll: true })
  })
  useBack(expanded, () => setActive(undefined))

  const close = () => {
    setChoosing(false)
    input.current?.focus()
  }

  const select = (code: string) => {
    if (!code.startsWith('@')) recent.current = [code, ...recent.current.filter(item => item !== code)].slice(0, 12)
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

  const reset = () => { cycle.current = undefined; browsing.current = undefined }
  const insertCommand = (name: string) => {
    reset()
    edit(name + ' ')
    input.current?.focus({ preventScroll: true })
  }
  const tab = (field: HTMLInputElement, reverse: boolean) => {
    const caret = field.selectionStart
    if (caret === null || caret !== field.selectionEnd) return
    let state = cycle.current
    if (!state || state.end !== caret) {
      if (reverse || /^\S/.test(draft.slice(caret))) return
      const prefix = /\S+$/.exec(draft.slice(0, caret))?.[0]
      if (!prefix) return
      const names = rows.filter(row => !row.removed && row.login).flatMap(row =>
        row.displayName.toLowerCase() === row.login ? [row.displayName] : [row.displayName, row.login])
      // Freeze the order for this word while new messages and provider results arrive.
      const matches = caret === prefix.length && prefix.startsWith('/')
        ? commands.map(([name]) => name).filter(name => name.startsWith(prefix.toLowerCase()))
        : complete(prefix, draftEmotes(picker, rows), names)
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

  const submit = async (confirmed = false) => {
    const field = input.current
    if (!field || busy.current || !valid || locked || field.value !== draft) return
    const message = draft.trim()
    const search = parseSearchCommand(message, !!account)
    if (search.matched) {
      if (!viewer && searchesMentions(search.query)) {
        if (!account) return setFeedback('Sign in to chat.')
        const token = ++revision.current
        busy.current = true
        setPending('Checking…')
        setFeedback('')
        try {
          await ensure()
        } catch (error) {
          if (revision.current === token) setFeedback(chatError(error, 'Chat identity unavailable. Try again.'))
          return
        } finally {
          busy.current = false
          if (field.isConnected) setPending(undefined)
        }
        if (!field.isConnected || revision.current !== token || field.value !== draft) return
      }
      edit('')
      reset()
      setChoosing(false)
      onSearch(search.query)
      return
    }
    if (/^[/.]/.test(message) && !/^\/me\s+\S/i.test(message)) {
      setActive(undefined)
      const selection = selectChatCommand(message, rows, !!account, viewer)
      if (typeof selection === 'string') return setFeedback(selection)
      edit('')
      reset()
      setChoosing(false)
      return open(selection, field)
    }
    if (!account || !ready || cooldown || (replying && !reply)) return
    if (review && !confirmed) {
      const version = revision.current
      return review(field, () => {
        if (field.isConnected && revision.current === version && target.current?.id === reply?.id) void submit(true)
      })
    }
    const token = ++revision.current
    const unchanged = () => field.isConnected && field.value === draft && token === revision.current
    const current = () => unchanged() && target.current?.id === reply?.id
    busy.current = true
    setPending('Sending…')
    setFeedback('')
    setChoosing(false)
    let sending = false
    try {
      const active = await ensure()
      if (!current()) return
      if (active.warning || (active.rules.length && accepted !== rulesKey(active))) return open({ kind: 'rules' }, field)
      sending = true
      await sendMessage(account, active, message, reply?.id, current)
      if (!field.isConnected) return
      setLastSent(Date.now())
      history.current = [...history.current.slice(-19), draft]
      if (unchanged()) {
        if (current()) cancelReply()
        reset()
        edit('')
        field.focus({ preventScroll: true })
      }
    } catch (error) {
      if (!unchanged()) return
      setFeedback(chatError(error, sending ? 'Send unconfirmed. Check chat.' : 'Chat unavailable. Try again.'))
      setLocked(error instanceof ChatError ? error.state === 'locked' : sending)
      if (error instanceof ChatError && error.state === 'review') {
        await ensure(true).then(() => { if (current()) open({ kind: 'rules' }, field) }, () => {})
      }
    } finally {
      busy.current = false
      if (field.isConnected) setPending(undefined)
    }
  }

  return <div class="chat-entry" ref={box} onKeyDown={event => {
    if (event.key !== 'Escape' || event.defaultPrevented || (!choosing && !replying)) return
    event.preventDefault()
    event.stopPropagation()
    if (choosing) close()
    else cancelReply()
  }}>
    {replying && <div class="reply-to">
      <span>{reply ? <>Replying to <strong>@{reply.login}</strong><small>{previewText(reply.text)}</small></> : 'Original message unavailable.'}</span>
      <button type="button" class="chat-icon" aria-label="Cancel reply" onClick={cancelReply}><X size={16} /></button>
    </div>}
    {feedback && <div class="compose-feedback" role="status">{feedback}</div>}
    {choosing && <EmotePicker recent={recent.current} loading={loading} emotes={draftEmotes(picker, rows)} select={select} close={close} />}
    {expanded && <div class="chat-commands" id={listId} role="listbox" aria-label="Chat commands">
      {suggestions.map(([name, description], i) => <button key={name} id={listId + i} role="option"
        type="button" tabIndex={-1} aria-selected={active === i}
        onMouseDown={event => event.preventDefault()} onClick={() => insertCommand(name)}>
        <strong>{name}</strong><span>{description}</span>
      </button>)}
    </div>}
    {mode}
    <form class="compose" onSubmit={event => {
      event.preventDefault()
      void submit()
    }}>
      <div class="draft">
        {!signIn && <button type="button" class="chat-icon" aria-label="Chat identity"
          title="Chat identity" aria-haspopup="dialog" disabled={!!pending} onClick={event => open({ kind: 'identity' }, event.currentTarget)}>
          {avatar ? <Avatar name="Twitch" src={avatar} size={20} /> : <UserRound size={17} />}
        </button>}
        <input ref={input} aria-label={signIn ? 'Chat draft' : 'Message'} placeholder="Send a message" autoComplete="off" value={draft}
          aria-describedby={modesId} role={expanded ? 'combobox' : undefined}
          aria-autocomplete={expanded ? 'list' : undefined} aria-expanded={expanded || undefined}
          aria-controls={expanded ? listId : undefined} aria-activedescendant={selected ? listId + active : undefined}
          onInput={event => {
            const value = event.currentTarget.value
            reset()
            edit(value)
            if (/^\/[a-z]*$/i.test(value)) setActive(-1)
          }}
          onBlur={() => { reset(); setActive(undefined) }} onPointerDown={reset}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.isComposing || event.repeat)) { event.preventDefault(); return }
            if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
            const field = event.currentTarget
            if (expanded && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault()
              const count = suggestions.length
              setActive(event.key === 'ArrowDown' ? ((active ?? -1) + 1) % count : active! <= 0 ? count - 1 : active! - 1)
              return
            }
            if (selected && (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey))) {
              event.preventDefault()
              return insertCommand(selected)
            }
            if (expanded && event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              return setActive(undefined)
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              void submit()
              return
            }
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              const past = history.current
              const step = event.key === 'ArrowUp' ? -1 : 1
              const position = browsing.current ?? { index: past.length, original: draft }
              if (past.length && (browsing.current || !draft || field.selectionStart === 0)) {
                event.preventDefault()
                position.index = Math.min(past.length, Math.max(0, position.index + step))
                browsing.current = position.index < past.length ? position : undefined
                edit(past[position.index] ?? position.original)
              }
              return
            }
            if (event.key === 'Tab') {
              if (tab(field, event.shiftKey)) event.preventDefault()
              return
            }
            if (event.key === 'Escape' && cycle.current) {
              event.preventDefault()
              event.stopPropagation()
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
          : <button type="submit" class="primary" disabled={!valid || !!pending || locked || !ready || !!cooldown || (replying && !reply)}
            aria-busy={!!pending}>{cooldown ? <><Clock3 size={13} /> {cooldown}s</> : pending ?? 'Chat'}</button>}
      </div>
    </form>
  </div>
}
