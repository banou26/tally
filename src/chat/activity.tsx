import { Coins, Diamond, Shield } from 'lucide-preact'
import { previewText } from './filters'
import type { ChatEvent, ChatMessage } from './irc'
import { NoticeIcon } from './messages'
import { classify, type Preferences } from './preferences'

/** Only the latest live events from this channel, independent of the scrolling message window. */
export type ActivityItem = { at: number, message: ChatMessage } | { at: number, label: string }

type ActivityEvent = Extract<ChatEvent, { type: 'delete' | 'clear' | 'message' }>

/** A moderation entry replaces affected events without retaining their deleted text. */
export const addActivity = (items: ActivityItem[], event: ActivityEvent, at: number): ActivityItem[] => {
  if (event.type === 'message') {
    const { message } = event
    if (!message.notice && !message.bits && !message.reward) return items
    return [{ at: message.sentAt ?? at, message }, ...items.slice(0, 49)]
  }
  const keep = items.filter(item => {
    if (!('message' in item)) return true
    const row = item.message
    if (event.type === 'delete') return row.id !== event.id
    if (event.userId && row.userId) return row.userId !== event.userId
    return event.login ? event.login !== row.login : false
  })
  const label = event.type === 'delete' ? 'Message removed' : event.login ? 'Messages cleared for @' + event.login : 'Chat cleared'
  return [{ at, label }, ...keep.slice(0, 49)]
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', numberingSystem: 'latn' })

/** The panel follows incoming activity without changing chat order, search or scroll position. */
export const ActivityFeed = ({ items, prefs }: { items: ActivityItem[], prefs: Preferences }) => {
  const visible = items.filter(item => !('message' in item) || classify(item.message, prefs) !== 'hidden')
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
