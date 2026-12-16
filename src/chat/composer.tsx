import type { ButtonHTMLAttributes, ComponentChildren, Ref } from 'preact'
import { Clock3, Smile, UserRoundPen, X } from 'lucide-preact'
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Avatar } from '../ui'
import type { Row } from './history'
import { complete, draftEmotes, type EmoteMap } from './emotes'
import { ownEmotes } from './own-emotes'
import { parseSearchCommand, previewText } from './filters'
import { chatError, ChatError, type ChatAccount, type ChatViewer } from './account'
import { sendMessage } from './submit'

/** Panel commands stay local. Only /me is a public action. */
export type Shortcut = 'identity' | 'rules' | 'chatters' | 'people' | 'help' | 'rewards' | 'cheer' | 'moderation'

const shortcuts: Record<string, Shortcut> = {
  '/help': 'help', '/chatters': 'chatters', '/mods': 'people', '/vips': 'people', '/rules': 'rules',
  '/color': 'identity', '/identity': 'identity', '/points': 'rewards', '/cheer': 'cheer', '/mod': 'moderation',
}

const EmotePicker = ({ emotes, select, close, loading }: {
  emotes: EmoteMap, select: (code: string) => void, close: () => void, loading: boolean,
}) => {
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => field.current?.focus(), [])
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(48)
  const search = query.trim().toLowerCase()
  const [provider, setProvider] = useState('')
  const providers = [...new Set([...emotes.values()].map(item => item.provider))]
  const matches = [...emotes.values()].filter(emote =>
    (!provider || provider === emote.provider) && emote.code.toLowerCase().includes(search))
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
    {providers.length > 1 && <div class="emote-providers">{['', ...providers].map(name =>
      <button key={name} type="button" aria-pressed={provider === name} onClick={() => {
        setProvider(name)
        setLimit(48)
        field.current?.focus()
      }}>{name || 'All'}</button>)}</div>}
    <div class="emote-grid" key={search + provider}>
      {matches.slice(0, limit).map(({ code, provider, url }) =>
        <button type="button" class="chat-icon" key={code} title={code + ' · ' + provider} onClick={() => select(code)}>
          <img alt={code} loading="lazy" referrerPolicy="no-referrer" src={url} />
        </button>)}
      {matches.length > limit && <button type="button" onClick={() => setLimit(limit + 48)}>More emotes</button>}
      {!matches.length && <span role="status">{loading ? 'Loading emotes…' : 'No matching emotes'}</span>}
    </div>
  </div>
}

type Options = {
  emotes: EmoteMap, rows: Row[], onSearch: (query: string) => void,
  signIn?: ButtonHTMLAttributes<HTMLButtonElement>, ready: boolean, tools: ComponentChildren,
  insert: Ref<(text: string) => void>, avatar?: string, modesId?: string,
  account?: ChatAccount, viewer?: ChatViewer, ensure: (refresh?: boolean) => Promise<ChatViewer>,
  accepted?: string, slow?: number, reply?: Row, replying: boolean, cancelReply: () => void,
  open: (kind: Shortcut, trigger: HTMLElement) => void,
}

/** Agree again when a channel's rules or the signed-in viewer change. */
export const rulesKey = (viewer: ChatViewer) => JSON.stringify([viewer.id, viewer.channelID, viewer.rules])

/** A failed or superseded submission leaves the current draft in this composer. */
export const Composer = ({ emotes, rows, open, onSearch, signIn, ready, tools, insert, avatar, modesId,
  account, viewer, ensure, accepted, reply, replying, cancelReply, slow }: Options) => {
  const [draft, setDraft] = useState('')
  const [choosing, setChoosing] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const cycle = useRef<{ start: number, end: number, prefix: string, matches: string[], index: number } | undefined>(undefined)
  const revision = useRef(0)
  const remaining = 500 - [...draft].length
  const valid = !!draft.trim() && remaining >= 0
  const [own, setOwn] = useState<EmoteMap>()
  const [loading, setLoading] = useState(false)
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [locked, setLocked] = useState(false)
  const [lastSent, setLastSent] = useState(0)
  const [cooldown, setCooldown] = useState(0)
  const history = useRef<string[]>([])
  const browsing = useRef<{ index: number, original: string } | undefined>(undefined)
  const busy = useRef(false)
  const target = useRef(reply)
  target.current = reply
  const picker = useMemo(() => own ? new Map([...emotes, ...own]) : emotes, [emotes, own])
  const hasEmotes = account || emotes.size > 0 || rows.some(row => !row.removed && row.emotes.length)
  const edit = (text: string) => {
    revision.current++
    setDraft(text)
    setFeedback('')
    setLocked(false)
  }

  useLayoutEffect(() => {
    history.current = []
    browsing.current = undefined
    setLastSent(0)
    setOwn(undefined)
    if (signIn) {
      edit('')
      setChoosing(false)
      cycle.current = undefined
    }
    return () => { revision.current++ }
  }, [account])

  useLayoutEffect(() => setOwn(undefined), [viewer?.id])
  useEffect(() => {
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
  }, [choosing, account, viewer?.id])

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

  const reset = () => { cycle.current = undefined; browsing.current = undefined }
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
      const matches = complete(prefix, draftEmotes(picker, rows), names)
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

  const submit = async () => {
    const field = input.current
    if (!field || busy.current || !valid || locked || field.value !== draft) return
    const message = draft.trim()
    const search = parseSearchCommand(message)
    if (search.matched) {
      edit('')
      reset()
      setChoosing(false)
      onSearch(search.query)
      return
    }
    const name = message.split(/\s/, 1)[0]!.toLowerCase()
    if (Object.hasOwn(shortcuts, name)) {
      const panel = shortcuts[name]!
      if (!signIn || ['help', 'chatters', 'rules'].includes(panel)) {
        edit('')
        open(panel, field)
      }
      return
    }
    if (/^[/.]/.test(message) && !/^\/me\s+\S/i.test(message)) return setFeedback('Unknown command. Try /help.')
    if (!account || !ready || cooldown || (replying && !reply)) return
    const token = ++revision.current
    const unchanged = () => field.isConnected && field.value === draft && token === revision.current
    const current = () => unchanged() && target.current?.id === reply?.id
    busy.current = true
    setPending(true)
    setFeedback('')
    setChoosing(false)
    let sending = false
    try {
      const active = await ensure()
      if (!current()) return
      if (active.warning || (active.rules.length && accepted !== rulesKey(active))) return open('rules', field)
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
        await ensure(true).then(() => { if (current()) open('rules', field) }, () => {})
      }
    } finally {
      busy.current = false
      if (field.isConnected) setPending(false)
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
    {choosing && <EmotePicker loading={loading} emotes={draftEmotes(picker, rows)} select={select} close={close} />}
    <form class="compose" onSubmit={event => {
      event.preventDefault()
      void submit()
    }}>
      <div class="draft">
        {!signIn && <button type="button" class="chat-icon" aria-label="Chat identity"
          title="Chat identity" aria-haspopup="dialog" disabled={pending} onClick={event => open('identity', event.currentTarget)}>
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
          : <button type="submit" class="primary" disabled={!valid || pending || locked || !ready || !!cooldown || (replying && !reply)}
            aria-busy={pending}>{cooldown ? <><Clock3 size={13} /> {cooldown}s</> : pending ? 'Sending…' : 'Chat'}</button>}
      </div>
    </form>
  </div>
}
