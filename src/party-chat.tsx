import type { Chat } from '@banou/watch-together/chat'
import { CHAT_MAX_CHARS } from '@banou/watch-together/chat'
import { CornerUpLeft, MessageCircle, Send, X } from 'lucide-preact'
import { createPortal } from 'preact/compat'
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { OverScreen } from './chat/over-screen'
import type { OverlayOptions } from './chat/overlay-options'
import type { Row } from './chat/history'
import { useBack } from './ui'

type Props = {
  chat: Chat
  name: (member: string) => string
  revision: number
  open: boolean
  visible: boolean
  toggle: (open: boolean) => void
  /** Where the picture stands on the watch page, also while nothing plays. In Browse there is none. */
  surface: Element | null
  video?: HTMLVideoElement
  settings: OverlayOptions
  /** For a guest on another page than the leader's. */
  back?: () => void
}

const noEmotes = new Map()

/** Party messages use the FKN room only. Leaving the room unmounts the draft and clears the library's history. */
export const PartyChat = ({ chat, name, revision, open, visible, toggle, surface, video, settings, back }: Props) => {
  const [lines, setLines] = useState(chat.lines)
  const [draft, setDraft] = useState('')
  const [failed, setFailed] = useState(false)
  const [project, setProject] = useState(false)
  const [read, setRead] = useState(0)
  const log = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const pinned = useRef(true)
  const showing = open && visible
  const latest = lines.at(-1)?.seq ?? 0
  const unread = lines.filter(line => !line.self && line.seq > read).length
  useLayoutEffect(() => chat.subscribe(() => setLines(chat.lines())), [chat])
  useLayoutEffect(() => {
    if (!showing) return
    pinned.current = true
    field.current?.focus({ preventScroll: true })
  }, [showing])
  useBack(showing, () => toggle(false))
  useLayoutEffect(() => {
    if (!showing || !log.current || !pinned.current) return
    log.current.scrollTop = log.current.scrollHeight
    setRead(latest)
  }, [showing, latest])
  const screen = useMemo(() => ({
    ...settings, verticalPosition: settings.verticalPosition === 'top' ? 'bottom' as const : 'top' as const,
    hideBots: false, hideBotReplies: false, hideViewerMentions: false,
  }), [settings])
  const rows: Row[] = project ? lines.slice(-20).map(line => ({
    id: 'party-' + line.seq, login: '', userId: '', displayName: name(line.from), color: '#8ededa',
    text: line.text, first: false, emotes: [],
  })) : []
  const host = document.fullscreenElement ?? surface?.closest('.watch') ?? document.body
  const toLeader = back && <button type="button" class="party-back" onClick={back}><CornerUpLeft size={16} />Back to party</button>
  return <>
    {visible && createPortal(showing ?
      <section class="party-chat" aria-label="Party chat" onKeyDown={event => {
        if (event.key === 'Escape' && !event.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          toggle(false)
        }
      }}>
        <div class="party-chat-head"><MessageCircle size={18} /><strong>Party chat</strong>{toLeader}
          <button type="button" class="icon-button" aria-label="Close party chat" onClick={() => toggle(false)}><X size={17} /></button>
        </div>
        <div class="party-lines" role="log" aria-label="Party messages" ref={log} onScroll={event => {
          const node = event.currentTarget
          pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 12
          if (pinned.current) setRead(latest)
        }}>
          {!lines.length && <p>Start the conversation</p>}
          {lines.map(line => <p key={line.seq} data-own={line.self || undefined}>
            <bdi>{name(line.from)}{line.self && ' (you)'}</bdi> <span dir="auto">{line.text}</span>
          </p>)}
        </div>
        {unread > 0 && <button type="button" onClick={() => {
          if (log.current) log.current.scrollTop = log.current.scrollHeight
        }}>{unread} new</button>}
        <form onSubmit={event => {
          event.preventDefault()
          if (!draft.trim() || !event.isTrusted) return
          if (!chat.send(draft)) return setFailed(true)
          pinned.current = true
          setDraft('')
          setFailed(false)
          field.current?.focus({ preventScroll: true })
        }}>
          <input aria-label="Message your party" placeholder="Message your party" autoComplete="off" ref={field}
            maxLength={CHAT_MAX_CHARS} value={draft} onInput={event => { setDraft(event.currentTarget.value); setFailed(false) }} />
          <button class="primary" disabled={!draft.trim()} aria-label="Send to party"><Send size={17} /></button>
        </form>
        {failed && <p role="alert">Couldn’t send. Try again.</p>}
        <label><input type="checkbox" checked={project} onChange={event => setProject(event.currentTarget.checked)} />
          Show party messages over video</label>
      </section> : <div class="party-tools">{toLeader}
        <button type="button" class="party-chat-open" aria-label="Open party chat" title="Party chat"
          onClick={() => toggle(true)}><MessageCircle size={20} />{unread > 0 && <span>{unread}</span>}</button></div>, host)}
    {project && video && <OverScreen key={revision} party projection={{ video, settings: screen }}
      timeline={rows} visible={rows} held={false} emotes={noEmotes} hideEmotes />}
  </>
}
