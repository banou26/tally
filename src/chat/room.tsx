import type { ComponentChildren, RefObject } from 'preact'
import { createPortal } from 'preact/compat'
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import {
  AtSign, ChevronRight, Ellipsis, History, MessageSquareText, PanelLeftClose, PanelRightClose, Pause, Play, Search, Settings, UsersRound, X,
} from 'lucide-preact'
import type { Preferences } from './preferences'
import type { Projection } from './over-screen'
import { ChatResize } from './resize'
import { ChatSize } from './messages'
import { searchesMentions } from './filters'
import { useBack } from '../ui'

/** The watch page controls the selected tab. A standalone chat window has no tabs. */
export type RoomTab = 'chat' | 'moments' | 'channel'

/** Marker times use the current player's media timeline. Reveal later labels only on request. */
export type Room = {
  hidden?: boolean
  fullscreen?: Element | null
  resize?: { width: number, change: (width: number) => void }
  projection?: Projection
  overlay?: { enabled: boolean, toggle: () => void, open: () => void }
  tab: RoomTab
  select: (tab: RoomTab) => void
  moments: ComponentChildren
  channel: ComponentChildren
  markers: readonly { label: string, time: number, image?: string }[]
  openSettings: () => void
  settingsRequest?: number
}

/** Honor a new request from Settings, without reopening an earlier request on the next channel. */
export const useRequestedSettings = (request: number | undefined, open: (button: HTMLButtonElement) => void) => {
  const trigger = useRef<HTMLButtonElement>(null)
  const previous = useRef(request)
  useLayoutEffect(() => {
    if (request && request !== previous.current && trigger.current) open(trigger.current)
    previous.current = request
  }, [request])
  return trigger
}

type ShellProps = {
  room?: Room
  replay?: boolean
  heading: ComponentChildren
  hide?: () => void
  left: boolean
  panel: ComponentChildren
  toolsOpen: boolean
  tools: (button: HTMLButtonElement) => void
  extra?: ComponentChildren
  catchUp?: (button: HTMLButtonElement) => void
  children: ComponentChildren
}

const tabs = ['chat', 'moments', 'channel'] as const

// Fullscreen only paints descendants of the player. Move the portal's host,
// keeping the same room, scroll anchor, composer and pending actions mounted.
const ChatHost = ({ fullscreen, replay, children }: {
  fullscreen?: Element | null, replay?: boolean, children: ComponentChildren,
}) => {
  const anchor = useRef<HTMLTemplateElement>(null)
  const [host] = useState(() => {
    const aside = document.createElement('aside')
    aside.className = 'chat'
    aside.setAttribute('aria-label', replay ? 'Chat replay' : 'Stream chat')
    return aside
  })
  useLayoutEffect(() => {
    if (fullscreen) fullscreen.append(host)
    else anchor.current!.before(host)
    return () => host.remove()
  }, [host, fullscreen])
  return <><template ref={anchor} />{createPortal(children, host)}</>
}

/** Keep chat mounted so tab switches never tear down the room, log, reply or draft. */
export const RoomShell = ({ room, heading, replay, hide, left, panel, toolsOpen, tools, extra, catchUp, children }: ShellProps) => {
  const id = useId()
  const selected = room?.tab ?? 'chat'
  const Close = left ? PanelLeftClose : PanelRightClose
  return <ChatHost replay={replay} fullscreen={room?.fullscreen}>
    {room?.resize && <ChatResize {...room.resize} left={left} fullscreen={room.fullscreen} controls={id + 'surface'} />}
    <div class="chat-surface" id={id + 'surface'}>
      <div class="chat-head">
        {room ? <div role="tablist" aria-label="Watch panel" onKeyDown={event => {
          const index = tabs.indexOf(selected)
          const target = event.key === 'ArrowRight' ? (index + 1) % tabs.length
            : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : undefined
          if (target == null) return
          event.preventDefault()
          event.stopPropagation()
          room.select(tabs[target]!)
          event.currentTarget.querySelectorAll('button')[target]?.focus({ preventScroll: true })
        }}>
          {tabs.map(tab => <button type="button" role="tab" key={tab} id={id + tab}
            aria-selected={selected === tab} aria-controls={id + tab + '-body'} tabIndex={selected === tab ? 0 : -1}
            onClick={() => room.select(tab)}>
            {tab === 'chat' ? replay ? 'Replay' : 'Chat' : tab === 'moments' ? 'Moments' : 'Channel'}
          </button>)}
        </div> : <strong>{heading}</strong>}
        <div class="chat-head-tools">
          {extra}
          {room?.overlay && <button type="button" class="chat-icon screen-toggle" aria-label="Over-screen chat messages"
            title={room.overlay.enabled ? 'Hide messages over video' : 'Show messages over video'}
            aria-pressed={room.overlay.enabled} onClick={room.overlay.toggle}><MessageSquareText size={17} /></button>}
          <button type="button" class="chat-icon" title="More chat tools" aria-label="More chat tools" aria-haspopup="dialog"
            aria-expanded={toolsOpen} onClick={event => tools(event.currentTarget)}><Ellipsis size={18} /></button>
          {hide && <button type="button" class="chat-icon" title="Hide chat" aria-label="Hide chat" onClick={hide}>
            <Close size={17} />
          </button>}
        </div>
      </div>
      {panel}
      <div class="chat-body" role={room ? 'tabpanel' : undefined} id={id + 'chat-body'}
        aria-labelledby={room ? id + 'chat' : undefined} hidden={selected !== 'chat'}>{children}</div>
      {room && tabs.slice(1).map(tab => <div key={tab} class={'room-content room-' + tab}
        id={id + tab + '-body'} role="tabpanel" aria-labelledby={id + tab} hidden={selected !== tab}>
        {selected === tab && (tab === 'channel' ? room.channel : <>
          {room.moments}
          {catchUp && <button type="button" class="room-link" onClick={event => catchUp(event.currentTarget)}>
            <History size={17} />While you were away<ChevronRight size={16} />
          </button>}
        </>)}
      </div>)}
    </div>
  </ChatHost>
}

type ToolsProps = {
  paused: boolean
  pause: () => void
  find: () => void
  mentions?: () => void
  catchUp?: () => void
  people: () => void
  settings: () => void
  children?: ComponentChildren
}

/** Common live and replay actions stay in a single panel over the conversation. */
export const RoomTools = ({ paused, pause, find, mentions, catchUp, people, settings, children }: ToolsProps) =>
  <div class="room-tools">
    <button type="button" class="room-link" onClick={find}><Search size={17} />Search messages</button>
    {mentions && <button type="button" class="room-link" onClick={mentions}><AtSign size={17} />Your mentions</button>}
    <button type="button" class="room-link" onClick={pause}>
      {paused ? <><Play size={17} />Resume chat</> : <><Pause size={17} />Pause chat</>}
    </button>
    {catchUp && <button type="button" class="room-link" onClick={catchUp}><History size={17} />While you were away</button>}
    <button type="button" class="room-link" onClick={people}><UsersRound size={17} />People in chat</button>
    <button type="button" class="room-link" onClick={settings}><Settings size={17} />Chat settings</button>
    {children}
  </div>

type SearchProps = {
  query: string
  change: (text: string) => void
  count: number
  thread?: boolean
  mentions?: boolean
  /** Another tab hides the chat with everything that is open in it. */
  shown: boolean
  close: () => void
  trigger: RefObject<HTMLButtonElement | null>
}

/** Removing the identity constraint preserves any word and sender filters. */
export const withoutMentions = (query: string) =>
  query.split(/\s+/).filter(token => token.toLowerCase() !== 'to:me').join(' ').trim()

/** Search stays local to the currently visible time and room. */
export const RoomSearch = ({ query, change, count, thread, mentions, shown, close, trigger }: SearchProps) => {
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => field.current?.focus({ preventScroll: true }), [])
  const active = searchesMentions(query)
  const dismiss = () => {
    close()
    trigger.current?.focus({ preventScroll: true })
  }
  useBack(shown, dismiss)
  return <div class="chat-search">
    <label>
      <Search size={16} aria-hidden="true" />
      <input ref={field} type="search" aria-label={thread ? 'Search thread' : 'Search messages'} placeholder={thread ? 'Search this thread' : 'Find in chat'}
        value={query} onInput={event => change(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.isComposing) return
          event.preventDefault()
          event.stopPropagation()
          dismiss()
        }} />
    </label>
    {query.trim() && <small aria-live="polite">{count}</small>}
    {mentions && <button type="button" class="chat-icon" aria-label="Mentions and replies" title="Mentions and replies"
      aria-pressed={active} onClick={() => {
        change(active ? withoutMentions(query) : ('to:me ' + query).trim())
        field.current?.focus({ preventScroll: true })
      }}><AtSign size={16} /></button>}
    <button type="button" class="chat-icon" aria-label="Close search" title="Close search" onClick={dismiss}><X size={17} /></button>
  </div>
}

/** The first screen of settings covers frequent adjustments. The remaining controls scroll in place. */
export const ReadingSettings = ({ prefs, change, replay, retryBlocked, openOverlay }: {
  prefs: Preferences, change: (next: Preferences) => void, replay?: boolean, retryBlocked?: () => void, openOverlay?: () => void,
}) => <>
  {retryBlocked && <p role="status">Couldn’t load the people you blocked. <button type="button" onClick={retryBlocked}>Retry</button></p>}
  <ChatSize prefs={prefs} change={change} />
  {openOverlay && <button class="room-link" type="button" aria-haspopup="dialog" onClick={openOverlay}>
    <MessageSquareText size={17} />Customize over-screen messages<ChevronRight size={16} />
  </button>}
  <label class="toggle"><input type="checkbox" checked={prefs.timestamps}
    onChange={event => change({ ...prefs, timestamps: event.currentTarget.checked })} />Show timestamps</label>
  {!replay && <>
    <label class="toggle"><input type="checkbox" checked={prefs.sync}
      onChange={event => change({ ...prefs, sync: event.currentTarget.checked })} />Sync chat after rewind</label>
    <label class="toggle"><input type="checkbox" checked={prefs.mentions}
      onChange={event => change({ ...prefs, mentions: event.currentTarget.checked })} />Highlight mentions</label>
  </>}
</>
