import { ArrowDown, MessageSquareReply, Search, X } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useBack } from '../ui'
import type { ChatViewer } from './account'
import { matchesSearch } from './filters'
import type { Row } from './history'
import { messageActionsKeyDown } from './messages'
import { RoomSearch } from './room'
import { useChatScroll } from './scroll'

/** A second view over the room's visible rows. It never changes the room's
 * query, scroll position, socket or draft, and never announces a row twice. */
export const ReplyThread = ({ rows, viewer, render, shown, close, size }: {
  rows: Row[], viewer?: ChatViewer, render: (row: Row) => ComponentChildren, shown: boolean, close: () => void, size: number,
}) => {
  const [query, setQuery] = useState<string>()
  const search = useRef<HTMLButtonElement>(null)
  const { feed, follow, jump, onScroll } = useChatScroll(false, false)
  useLayoutEffect(() => { feed.current?.focus({ preventScroll: true }) }, [])
  useBack(shown, close)
  const closeSearch = () => {
    setQuery(undefined)
    queueMicrotask(() => search.current?.focus({ preventScroll: true }))
  }
  const parents = new Map(rows.map(row => [row.id, row]))
  const matches = query?.trim() ? rows.filter(row =>
    matchesSearch(row, query, viewer, row.replyTo ? parents.get(row.replyTo) : undefined)) : rows
  return <section class="reply-thread" aria-label="Reply thread" onKeyDown={event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
    event.stopPropagation()
    event.preventDefault()
    if (query !== undefined) closeSearch()
    else close()
  }}>
    <div class="chat-thread-bar">
      {query == null ? <><MessageSquareReply size={16} aria-hidden="true" /><strong>Thread</strong>
        <small>{rows.length}</small></> :
        <RoomSearch query={query} change={setQuery} count={matches.length} thread
          mentions={!!viewer} shown={shown} close={closeSearch} trigger={search} />}
      <button type="button" ref={search} hidden={query != null} class="chat-icon" aria-label="Search thread"
        title="Search thread" onClick={() => setQuery('')}><Search size={16} /></button>
      <button type="button" class="chat-icon" aria-label="Close thread" title="Close thread"
        onClick={close}><X size={17} /></button>
    </div>
    <div class="messages thread-messages" ref={feed} role="group" aria-label="Thread messages" tabIndex={0}
      style={{ fontSize: size }} onScroll={onScroll} onKeyDown={event => messageActionsKeyDown(event)}>
      {matches.map(render)}
      {!matches.length && <p role="status">No matching replies</p>}
    </div>
    {!follow && matches.length > 0 && <button type="button" class="jump-chat" onClick={jump}>
      <ArrowDown size={15} />Latest reply
    </button>}
  </section>
}
