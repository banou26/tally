import type { ComponentChildren } from 'preact'
import type { EmoteMap } from './emotes'
import type { Row } from './history'
import type { ChatBadge, ChatNoticeKind, TwitchEmote } from './irc'
import type { Preferences } from './preferences'

import {
  AtSign, Badge, BadgeCheck, Bot, Crown, Diamond, Gem, Gift, Info, Megaphone, MessageSquareReply, Search, Star,
  Sword, UsersRound, Zap,
} from 'lucide-preact'
import { memo } from 'preact/compat'
import { useState } from 'preact/hooks'

import { tokenize } from './emotes'
import { previewText, primaryRole, splitSpoilers } from './filters'
import { classify, nameColor } from './preferences'
import { clock as vodClock } from '../replay'
import { channelHref, targetOf } from '../routes'
import { Avatar } from '../ui'

/** Public channel artwork supersedes a global match for the same badge set and version. */
export type ChatBadges = ReadonlyMap<string, { url: string, title: string }>

const symbols: Record<string, [string, typeof Badge, string]> = {
  moderator: ['Moderator', Sword, '#00a403'],
  broadcaster: ['Broadcaster', Megaphone, '#e91916'],
  vip: ['VIP', Gem, '#de1289'],
  partner: ['Verified', BadgeCheck, '#9147ff'],
  subscriber: ['Subscriber', Star, '#7c53cc'],
  founder: ['Founder', Star, '#5a43c4'],
  premium: ['Prime Gaming', Crown, '#087fe1'],
  turbo: ['Turbo', Zap, '#7643bb'],
  'sub-gifter': ['Gift giver', Gift, '#a24bc4'],
  bits: ['Bits', Diamond, '#6653bf'],
  'bot-badge': ['Chat bot', Bot, '#008f97'],
}

const BadgeIcon = ({ badge, badges }: { badge: ChatBadge, badges?: ChatBadges }) => {
  const [failed, setFailed] = useState('')
  const { set, months } = badge
  const image = badges?.get(set + '/' + badge.version) ?? (badge.url ? { url: badge.url, title: badge.title ?? '' } : undefined)
  const id = set === 'bot' || set === 'chatbot' ? 'bot-badge' : set
  const [name, Icon, background] = Object.hasOwn(symbols, id)
    ? symbols[id]!
    : [badge.title || (set.startsWith('twitch:') ? 'Badge' : id.replace(/[-_]/g, ' ')), Badge, '#53535f'] as const
  const title = image?.title || (months ? name + ' (' + months + (months === 1 ? ' month)' : ' months)') : name)
  if (image && image.url !== failed) return <img class="chat-badge" alt={title} title={title}
    loading="lazy" referrerPolicy="no-referrer" src={image.url} onError={() => setFailed(image.url)} />
  return <span class="chat-badge" style={{ background }} title={title} role="img" aria-label={title}>
    <Icon size={15} strokeWidth={2.5} aria-hidden="true" />
  </span>
}

type Inspect = (login: string, trigger: HTMLButtonElement) => void
type AuthorProps = { row: Row, readable: boolean, badges?: ChatBadges, hideBadges?: boolean, inspect?: Inspect, list?: boolean }

const Author = ({ row, readable, badges, hideBadges, inspect, list }: AuthorProps) => {
  const name = <bdi style={{ color: nameColor(row.color, readable) }}>{row.displayName}</bdi>
  return <>
    {!hideBadges && row.badges?.map(badge => <BadgeIcon key={badge.set} badge={badge} badges={badges} />)}
    {inspect && !row.removed && /^[a-z0-9_]{1,25}$/.test(row.login) ?
      <button type="button" class="chat-name" aria-haspopup="dialog" tabIndex={list ? 0 : -1}
        onClick={event => inspect(row.login, event.currentTarget)}>{name}</button> : name}
  </>
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', numberingSystem: 'latn' })

const Spoiler = ({ children }: { children: ComponentChildren }) => {
  const [open, setOpen] = useState(false)
  return <button type="button" class={'chat-spoiler' + (open ? ' revealed' : '')}
    aria-pressed={open} aria-label={open ? 'Hide spoiler' : 'Reveal spoiler'}
    title={open ? 'Click to hide spoiler' : 'Click to reveal spoiler'}
    onClick={event => {
      event.stopPropagation()
      setOpen(value => !value)
    }}>{children}</button>
}

const MessageText = ({ text, native, emotes, hideEmotes }: {
  text: string, native: readonly TwitchEmote[], emotes: EmoteMap, hideEmotes: boolean,
}) => <>
  {splitSpoilers(text, native).map((segment, index) => {
    const content = hideEmotes ? segment.text
      : tokenize(segment.text, segment.emotes, emotes).map(token =>
        typeof token === 'string' ? token :
          <img class="emote" alt={token.code} title={token.code + ' · ' + token.provider} referrerPolicy="no-referrer" src={token.url} />)
    return segment.spoiler ? <Spoiler key={index}>{content}</Spoiler> : content
  })}
</>

export const NoticeIcon = ({ kind }: { kind: ChatNoticeKind }) => {
  if (kind === 'sub' || kind === 'resub') return <Star size={14} aria-hidden="true" />
  if (kind === 'subgift' || kind === 'submysterygift') return <Gift size={14} aria-hidden="true" />
  if (kind === 'raid') return <UsersRound size={14} aria-hidden="true" />
  if (kind === 'announcement') return <Megaphone size={14} aria-hidden="true" />
  return <Info size={14} aria-hidden="true" />
}

/** Show identity, tracking, session message history and mention tools from loaded chat rows. */
export const ViewerCard = ({ row, readable, badges, mention, history, tracked, onToggleTrack, onFilter }: AuthorProps & {
  mention?: () => void
  history?: Row[]
  tracked?: boolean
  onToggleTrack?: () => void
  onFilter?: () => void
}) => {
  const target = targetOf(row.login)
  const entries = history?.filter(item => !item.removed && (item.text || item.notice?.systemMessage))
  return <div class="viewer-card">
    <div class="viewer-head">
      <Avatar name={row.displayName} size={42} />
      <div><Author row={row} readable={readable} badges={badges} />
        {row.displayName.toLowerCase() !== row.login && <small>@{row.login}</small>}
      </div>
    </div>
    <div class="viewer-actions">
      {target?.kind === 'live' && <a href={channelHref(target.id)}>View channel</a>}
      {onToggleTrack && <button type="button" class={tracked ? 'primary' : undefined} aria-pressed={tracked}
        onClick={onToggleTrack}><Star size={15} fill={tracked ? 'currentColor' : 'none'} />{tracked ? 'Tracked' : 'Track'}</button>}
      {onFilter && <button type="button" onClick={onFilter}><Search size={15} />Filter chat</button>}
      {mention && <button type="button" onClick={mention}><AtSign size={15} />Mention</button>}
    </div>
    {entries && entries.length > 0 && <div class="viewer-history">
      <small>Messages this session ({entries.length})</small>
      <ul>{entries.slice(-50).map(item => <li key={item.id}>
        {item.sentAt && <time dateTime={new Date(item.sentAt).toISOString()}>{clock.format(item.sentAt)}</time>}
        <span>{previewText(item.notice && !item.text ? item.notice.systemMessage : item.text)}</span>
      </li>)}</ul>
    </div>}
  </div>
}

/** A reply preview comes from the visible room history. Removed and filtered messages cannot resurface as quotes. */
export const Message = memo(({ row, parent, prefs, emotes, badges, inspect, offset, seek, grouped, tracked, marked, onMark, onThread }: {
  row: Row, parent?: Row, prefs: Preferences, emotes: EmoteMap, badges?: ChatBadges, inspect: Inspect,
  offset?: number, seek?: (seconds: number) => void,
  grouped?: boolean, tracked?: boolean, marked?: boolean,
  onMark?: (id: string) => void, onThread?: (id: string) => void,
}) => {
  const notice = !row.removed ? row.notice : undefined
  const classes = [
    row.removed ? 'removed' : classify(row, prefs),
    tracked && !row.removed && 'tracked',
    grouped && !row.removed && !notice && 'grouped',
    row.action && !row.removed && 'chat-action',
    row.bits && !row.removed && 'chat-cheer',
    notice && 'chat-notice notice-' + notice.kind,
    marked && 'read-marked',
  ].filter(Boolean).join(' ')
  const role = prefs.roleStyle && !row.removed && !notice ? primaryRole(row.badges) : undefined
  const announcement = notice?.kind === 'announcement' ? (notice.color ?? 'primary') : undefined

  const handleClick = onMark ? (event: MouseEvent) => {
    if (window.getSelection()?.toString()) return
    if ((event.target as Element | null)?.closest('a, button, input, .chat-spoiler')) return
    onMark(row.id)
  } : undefined

  const replyPreview = parent && !parent.removed && !row.removed && (onThread ?
    <button type="button" class="reply-preview" title="View conversation thread"
      onClick={event => { event.stopPropagation(); onThread(row.id) }}>
      <MessageSquareReply size={15} aria-hidden="true" />Replying to @<bdi>{parent.displayName}</bdi>: {previewText(parent.text)}
    </button> :
    <div class="reply-preview">
      <MessageSquareReply size={15} aria-hidden="true" />Replying to @<bdi>{parent.displayName}</bdi>: {previewText(parent.text)}
    </div>)

  if (notice) {
    return <div class={classes} data-announcement={announcement} onClick={handleClick}>
      <div class="notice-head">
        <NoticeIcon kind={notice.kind} />
        {!row.text && offset === undefined && prefs.timestamps && row.sentAt &&
          <time dateTime={new Date(row.sentAt).toISOString()}>{clock.format(row.sentAt)}</time>}
        <span>{notice.systemMessage || 'Announcement'}</span>
      </div>
      {row.text && <div class="notice-body">
        {offset === undefined && prefs.timestamps && row.sentAt &&
          <time dateTime={new Date(row.sentAt).toISOString()}>{clock.format(row.sentAt)}</time>}
        {row.login && <><Author row={row} readable={prefs.readable} badges={badges} hideBadges={prefs.hideBadges} inspect={inspect} />{': '}</>}
        <span class="chat-text" dir="auto"><MessageText text={row.text} native={row.emotes} emotes={emotes} hideEmotes={prefs.hideEmotes} /></span>
      </div>}
    </div>
  }

  return <div class={classes} data-role={role} onClick={handleClick}>
    {replyPreview}
    {offset !== undefined && seek && (
      <button type="button" class="vod-time" title={'Jump to ' + vodClock(offset)} onClick={() => seek(offset)}>
        {vodClock(offset)}
      </button>
    )}
    {offset === undefined && prefs.timestamps && row.sentAt &&
      <time dateTime={new Date(row.sentAt).toISOString()}>{clock.format(row.sentAt)}</time>}
    {!grouped && <><Author row={row} readable={prefs.readable} badges={badges} hideBadges={prefs.hideBadges} inspect={inspect} />{row.action ? ' ' : ': '}</>}
    {!row.removed && row.bits && <span class="chat-bits" aria-label={row.bits.toLocaleString('en-US') + ' Bits'}>
      <Diamond size={13} aria-hidden="true" />{row.bits.toLocaleString('en-US')}
    </span>}
    {!row.removed && row.bits && ' '}
    {row.removed && <em>Removed </em>}
    {(!row.removed || prefs.restore) && <span class="chat-text" dir="auto">
      <MessageText text={row.text} native={row.emotes} emotes={emotes} hideEmotes={prefs.hideEmotes} />
    </span>}
  </div>
})

/** The latest visible message for each login supplies a current name and badges. */
export const RecentChatters = ({ rows, readable, badges, inspect }: { rows: Row[], readable: boolean, badges?: ChatBadges, inspect: Inspect }) => {
  const [search, setSearch] = useState('')
  const authors = new Map<string, Row>()
  for (const row of rows) if (!row.removed && row.login) authors.set(row.login, row)
  const query = search.trim().toLowerCase()
  const matches = [...authors.values()].filter(row => row.login.includes(query) || row.displayName.toLowerCase().includes(query))
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
  return <div class="chatters-list">
    <input type="search" aria-label="Find a chatter" placeholder="Find a chatter" value={search}
      onInput={event => setSearch(event.currentTarget.value)} />
    {matches.length ? <ul>{matches.map(row =>
      <li key={row.login}><Author list row={row} readable={readable} badges={badges} inspect={inspect} /></li>)}</ul>
      : <p role="status">{query ? 'No matches' : 'No recent chatters'}</p>}
  </div>
}
