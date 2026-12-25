import { Coins, Diamond, Shield } from 'lucide-preact'
import { previewText } from './filters'
import { withOrigin, type Row } from './history'
import type { ChatEvent, ChatMessage } from './irc'
import { NoticeIcon } from './messages'
import { classify, type Preferences } from './preferences'

/** Only the latest live events from this channel, independent of the scrolling message window. */
export type ActivityItem = { at: number, message: ChatMessage } | { at: number, label: string, login?: string }

type ActivityEvent = Extract<ChatEvent, { type: 'delete' | 'clear' | 'message' }>

/** A moderation entry replaces affected events without retaining their deleted text. */
export const addActivity = (items: ActivityItem[], event: ActivityEvent, at: number): ActivityItem[] => {
  if (event.type === 'message') {
    const { message } = event
    if (!message.notice && !message.bits && !message.reward) return items
    const index = items.findIndex(item => 'message' in item && item.message.id === message.id)
    const prior = items[index]
    if (prior && 'message' in prior) {
      const merged = withOrigin(prior.message, message)
      return merged === prior.message ? items : items.with(index, { ...prior, message: merged })
    }
    return [{ at: message.sentAt ?? at, message }, ...items.slice(0, 49)]
  }
  const keep = items.filter(item => {
    if (!('message' in item)) return true
    const row = item.message
    if (event.type === 'delete') return row.id !== event.id
    if (event.userId && row.userId) return row.userId !== event.userId
    return event.login ? event.login !== row.login : !!event.userId
  })
  const label = event.type === 'delete' ? 'Message removed' : event.login ? 'Messages cleared for @' + event.login : 'Chat cleared'
  return [{ at, label, login: event.login }, ...keep.slice(0, 49)]
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', numberingSystem: 'latn' })

/** Preserve a late origin or deletion in the independent activity list, even after a row scrolls out. */
export const reconcileActivity = (items: ActivityItem[], rows: Row[]) => {
  const changes = new Map<string, Row>()
  for (const row of rows) if (row.shared || row.removed) changes.set(row.id, row)
  if (!changes.size) return items
  let next = items
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (!('message' in item)) continue
    const row = changes.get(item.message.id)
    if (!row || (!row.removed && item.message.shared)) continue
    if (next === items) next = items.slice()
    if (row.removed) next.splice(i, 1)
    else next[i] = { ...item, message: withOrigin(item.message, row) }
  }
  return next
}

/** Apply the same filters as the live log, including mutes on named moderation events. */
export const visibleActivity = (items: ActivityItem[], prefs: Preferences, muted: ReadonlySet<string>) =>
  items.filter(item => 'message' in item
    ? !muted.has(item.message.login) && classify(item.message, prefs) !== 'hidden'
    : !item.login || !muted.has(item.login))

/** The panel follows incoming activity without changing chat order, search or scroll position. */
export const ActivityFeed = ({ items, prefs, muted }: {
  items: ActivityItem[], prefs: Preferences, muted: ReadonlySet<string>,
}) => {
  const visible = visibleActivity(items, prefs, muted)
  return <section class="chat-activity" aria-label="Activity feed" tabIndex={0}>
    <h3>Activity</h3>
    {!visible.length && <p>No recent activity</p>}
    <ol>{visible.map(item => {
      const row = 'message' in item ? item.message : undefined
      const notice = row?.notice
      const summary = 'label' in item ? item.label : notice?.kind === 'announcement'
        ? previewText(item.message.text) || 'Announcement'
        : item.message.reward ? item.message.displayName + ' redeemed Channel Points'
        : notice?.systemMessage || item.message.displayName + ' cheered ' + item.message.bits + ' Bits'
      return <li key={row?.id}>
        {notice ? <NoticeIcon kind={notice.kind} /> : row?.reward ? <Coins size={14} aria-hidden="true" /> : row ? <Diamond size={14} aria-hidden="true" /> : <Shield size={14} aria-hidden="true" />}
        <span>{summary}</span>
        <time dateTime={new Date(item.at).toISOString()}>{clock.format(item.at)}</time>
      </li>
    })}</ol>
  </section>
}
