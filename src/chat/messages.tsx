import type { ComponentChildren } from 'preact'
import type { EmoteMap } from './emotes'
import { rowStripes, type Row } from './history'
import type { ChatBadge, ChatGif, ChatNoticeKind, TwitchEmote } from './irc'
import type { Preferences } from './preferences'

import {
  AtSign, Badge, BadgeCheck, Bot, Check, CircleAlert, Copy, Crown, Diamond, Ellipsis, Gem, Gift, Info, Coins, Radio,
  Megaphone, MessageSquareReply, Minus, Plus, Reply, Search, Shield, Star, Sword, Trash2, UsersRound, Zap,
} from 'lucide-preact'
import { memo } from 'preact/compat'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'

import { tokenize } from './emotes'
import { renderEmotes } from './emote-images'
import { isCorsImageOrigin } from '../player/pip-composite'
import { ChatterList, groupRecent } from './chatter-groups'
import { linkOrMention, previewText, primaryRole, splitSpoilers } from './filters'
import { classify, nameColor } from './preferences'
import { clock as vodClock } from '../replay'
import { channelHref, shareLink, targetOf, chatDestination, dropsLink, dropsRoute } from '../routes'
import { Avatar, useBack } from '../ui'
import './message-actions.css'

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

/** Use the room's exact badge version, with the same local fallback on video and in chat. */
export const BadgeIcon = ({ badge, badges, cors }: { badge: ChatBadge, badges?: ChatBadges, cors?: boolean }) => {
  const [failed, setFailed] = useState('')
  const [noCors, setNoCors] = useState('')
  const { set, months } = badge
  const image = badges?.get(set + '/' + badge.version) ?? (badge.url ? { url: badge.url, title: badge.title ?? '' } : undefined)
  const id = set === 'bot' || set === 'chatbot' ? 'bot-badge' : set
  const [name, Icon, background] = Object.hasOwn(symbols, id)
    ? symbols[id]!
    : [badge.title || (set.startsWith('twitch:') ? 'Badge' : id.replace(/[-_]/g, ' ')), Badge, '#53535f'] as const
  const title = image?.title || (months ? name + ' (' + months + (months === 1 ? ' month)' : ' months)') : name)
  const useCors = !!cors && !!image && noCors !== image.url && isCorsImageOrigin(image.url)
  if (image && image.url !== failed) return <img key={useCors ? 'cors' : 'nocors'} class="chat-badge" alt={title} title={title}
    loading="lazy" referrerPolicy="no-referrer" crossOrigin={useCors ? 'anonymous' : undefined} src={image.url}
    onError={() => { if (useCors) setNoCors(image.url); else setFailed(image.url) }} />
  return <span class="chat-badge" style={{ background }} title={title} role="img" aria-label={title}>
    <Icon size={15} strokeWidth={2.5} aria-hidden="true" />
  </span>
}

type Inspect = (login: string, trigger: HTMLButtonElement, messageId?: string) => void
type AuthorProps = { row: Row, readable: boolean, badges?: ChatBadges, hideBadges?: boolean, inspect?: Inspect, list?: boolean }

const Author = ({ row, readable, badges, hideBadges, inspect, list }: AuthorProps) => {
  const name = <bdi style={{ color: nameColor(row.color, readable) }}>{row.displayName}</bdi>
  return <>
    {!hideBadges && row.badges?.map(badge => <BadgeIcon key={badge.set} badge={badge} badges={badges} />)}
    {inspect && !row.removed && /^[a-z0-9_]{1,25}$/.test(row.login) ?
      <button type="button" class="chat-name" aria-haspopup="dialog" tabIndex={list ? 0 : -1}
        onClick={event => inspect(row.login, event.currentTarget, list ? undefined : row.id)}>{name}</button> : name}
  </>
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', numberingSystem: 'latn' })
const exactClock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', numberingSystem: 'latn',
})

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

// Keep text and spoilers intact. Only explicit web addresses become links, and none trigger a preview request.
const linkText = (text: string, viewer?: string) => {
  if (!text.includes('://') && !text.includes('@')) return text
  return text.split(linkOrMention).map((part, index) => {
    if (index % 2 === 0) return part
    if (part.startsWith('@')) {
      return viewer && part.slice(1).toLowerCase() === viewer ? <mark class="mention">{part}</mark> : part
    }
    const address = part.replace(/[.,!?;:]+$/, '')
    const url = URL.parse(address)
    if (!url || url.username || url.password || !['https:', 'http:'].includes(url.protocol)) return part
    const dropAddress = address.replace(/[)\]}]+$/, '')
    const drops = dropsLink(dropAddress === address ? url : dropAddress)
    if (drops) return <><a href={dropsRoute(drops)} dir="ltr">{dropAddress}</a>{part.slice(dropAddress.length)}</>
    const target = targetOf(address)
    return <><a href={target ? shareLink(target) : chatDestination(url) ?? url.href} target="_blank" rel="noopener noreferrer nofollow ugc"
      dir="ltr">{address}</a>{part.slice(address.length)}</>
  })
}

/** Use the same readable text sizes for replay and live chat. */
export const ChatSize = ({ prefs, change }: { prefs: Preferences, change: (next: Preferences) => void }) =>
  <div class="chat-size">
    <span>Message size</span>
    <button type="button" class="chat-icon" aria-label="Smaller messages" disabled={prefs.fontSize <= 12}
      onClick={() => change({ ...prefs, fontSize: prefs.fontSize - 1 })}><Minus size={17} /></button>
    <select aria-label="Chat font size" value={String(prefs.fontSize)}
      onChange={event => change({ ...prefs, fontSize: Number(event.currentTarget.value) })}>
      {[12, 13, 14, 15, 16, 17, 18, 19, 20].map(n => <option key={n} value={String(n)}>{n}px</option>)}
    </select>
    <button type="button" class="chat-icon" aria-label="Larger messages" disabled={prefs.fontSize >= 20}
      onClick={() => change({ ...prefs, fontSize: prefs.fontSize + 1 })}><Plus size={17} /></button>
  </div>

const Gif = ({ caption, url }: { caption: string, url: string }) => {
  const [shown, show] = useState(() => !document.documentElement.hasAttribute('data-reduce') &&
    !Reflect.get(navigator, 'connection')?.saveData &&
    !matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-data: reduce)').matches)
  const [failed, fail] = useState(false)
  if (failed) return <>{caption}</>
  return <button type="button" class="chat-gif" aria-label={shown ? 'Hide GIF' : 'Show GIF'} title={caption}
    onClick={event => { event.stopPropagation(); show(!shown) }}>
    {shown ? <img alt={caption} loading="lazy" referrerPolicy="no-referrer" src={url} onError={() => fail(true)} /> : caption}
  </button>
}

/** Compact text inside a pin keeps emotes but cannot nest links or buttons inside its toggle. */
export const MessageText = ({ text, native, emotes, hideEmotes, viewer, compact, gifs }: {
  text: string, native: readonly TwitchEmote[], emotes: EmoteMap, hideEmotes: boolean, viewer?: string,
  compact?: boolean, gifs?: readonly ChatGif[],
}) => <>
  {splitSpoilers(text, native, hideEmotes || compact ? undefined : gifs).map((segment, index) => {
    if (segment.gif) return <Gif key={index} url={segment.gif} caption={segment.text} />
    if (compact && segment.spoiler) return '[spoiler]'
    const plain = (value: string) => compact || segment.spoiler ? value : linkText(value, viewer)
    const content = hideEmotes ? plain(segment.text) : renderEmotes(tokenize(segment.text, segment.emotes, emotes), plain)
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
export const ViewerCard = ({ row, readable, badges, mention, history, tracked, onToggleTrack, onFilter, onModerate, onMute }: AuthorProps & {
  mention?: () => void
  history?: Row[]
  tracked?: boolean
  onToggleTrack?: () => void
  onFilter?: () => void
  onMute?: () => void
  onModerate?: () => void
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
      {onMute && <button type="button" onClick={onMute}>Mute here</button>}
      {onModerate && <button type="button" onClick={onModerate}>Moderate</button>}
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

/** Enter reaches the newest visible message without adding tab stops for each row. */
export const messageActionsKeyDown = (event: KeyboardEvent, reverse = false) => {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const log = event.currentTarget as HTMLElement
  const target = event.target as HTMLElement
  const group = target.closest<HTMLElement>('.message-buttons') ??
    target.closest('.live-time')?.parentElement?.querySelector<HTMLElement>('.message-buttons')
  if (event.repeat && event.key === 'Enter' && (target === log || group)) return event.preventDefault()
  let next: HTMLElement | undefined
  if (target === log && event.key === 'Enter') {
    const { top, bottom } = log.getBoundingClientRect()
    const buttons = Array.from(log.querySelectorAll<HTMLButtonElement>('.message-buttons > button:first-child'))
    if (!reverse) buttons.reverse()
    next = buttons.find(button => {
      const rect = button.getBoundingClientRect()
      return rect.bottom > top && rect.top < bottom
    })
  } else if (!group) return
  else if (event.key === 'Escape') next = log
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    const buttons = Array.from(group.querySelectorAll('button'))
    const timestamp = group.closest('.message-actions')?.parentElement?.querySelector<HTMLButtonElement>('.live-time')
    if (timestamp) buttons.push(timestamp)
    const index = buttons.indexOf(target as HTMLButtonElement)
    next = buttons[(index + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length]
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    const groups = Array.from(log.querySelectorAll<HTMLElement>('.message-buttons'))
    const adjacent = groups[groups.indexOf(group) + (event.key === 'ArrowUp' ? -1 : 1)]
    next = adjacent?.querySelector('button') ?? target
  } else return
  event.preventDefault()
  next?.focus({ preventScroll: next === log })
}

type RowAction = (row: Row, trigger: HTMLButtonElement) => void
type MessageActionsProps = { row: Row, onReply?: (row: Row) => void, onDelete?: RowAction, onModerate?: RowAction }

const MessageActions = ({ row, onReply, onDelete, onModerate }: MessageActionsProps) => {
  const [open, setOpen] = useState(false)
  useBack(open, () => (document.activeElement as HTMLElement).blur())
  const [result, setResult] = useState('')
  useEffect(() => {
    if (!result) return
    const timeout = setTimeout(() => setResult(''), 1800)
    return () => clearTimeout(timeout)
  }, [result])

  const copy = async (button: HTMLButtonElement) => {
    const spoilers = button.closest('.message-actions')?.parentElement?.querySelectorAll('.chat-spoiler')
    let index = 0
    const text = splitSpoilers(row.text, []).map(part =>
      part.spoiler && !spoilers?.[index++]?.classList.contains('revealed') ? '[spoiler]' : part.text).join('')
    try {
      await navigator.clipboard.writeText(text)
      setResult('Copied')
    } catch {
      setResult('Copy failed')
    }
  }
  const CopyIcon = result === 'Copied' ? Check : result ? CircleAlert : Copy
  const label = 'Message actions for @' + row.login
  return <span class="message-actions" onClick={event => event.stopPropagation()}>
    <button class="message-more" type="button" tabIndex={-1} aria-label={label}
      onClick={event => event.currentTarget.nextElementSibling?.querySelector('button')?.focus({ preventScroll: true })}>
      <Ellipsis size={16} aria-hidden="true" />
    </button>
    <span class="message-buttons" role="group" aria-label={label} onFocusIn={() => setOpen(true)} onFocusOut={() => setOpen(false)}>
      {onReply && <button type="button" tabIndex={-1} title="Reply" aria-label={'Reply to @' + row.login}
        onClick={() => onReply(row)}><Reply size={15} aria-hidden="true" /></button>}
      <button type="button" tabIndex={-1} title={result || 'Copy message'}
        aria-label={result || 'Copy message from @' + row.login} onClick={event => void copy(event.currentTarget)}>
        <CopyIcon size={14} aria-hidden="true" />
      </button>
      {onModerate && <button type="button" tabIndex={-1} title="Moderate" aria-label={'Moderate @' + row.login}
        onClick={event => onModerate(row, event.currentTarget)}><Shield size={15} aria-hidden="true" /></button>}
      {onDelete && <button type="button" tabIndex={-1} title="Delete message" aria-label={'Delete message from @' + row.login}
        onClick={event => onDelete(row, event.currentTarget)}><Trash2 size={14} aria-hidden="true" /></button>}
    </span>
  </span>
}

/** Ungrouped messages keep their color through filters. Grouped stripes use the visible runs in chronological order. */
export const useRowStripes = (rows: readonly Row[], enabled: boolean, groups?: ReadonlyMap<string, { size: number }>) => {
  const previous = useRef<ReadonlyMap<string, boolean> | undefined>(undefined)
  const colors = useMemo(() => enabled ? rowStripes(rows, previous.current, groups) : undefined, [rows, enabled, groups])
  useLayoutEffect(() => { previous.current = colors }, [colors])
  return colors
}

/** A reply preview comes from the visible room history. Removed and filtered messages cannot resurface as quotes. */
export const Message = memo(({
  row, parent, prefs, emotes, badges, inspect, offset, seek, seekStamp, group, groupSize, tracked, marked, striped, viewer, onMark, onThread, onReply, onDelete, onModerate,
}: MessageActionsProps & {
  parent?: Row, prefs: Preferences, emotes: EmoteMap, badges?: ChatBadges, inspect: Inspect,
  offset?: number, seek?: (seconds: number) => void, seekStamp?: (sentAt: number) => void,
  group?: 'start' | 'middle' | 'end', groupSize?: number, tracked?: boolean, marked?: boolean, striped?: boolean, viewer?: string,
  onMark?: (id: string) => void, onThread?: (id: string, trigger: HTMLButtonElement) => void,
}) => {
  const notice = !row.removed ? row.notice : undefined
  const kind = row.removed ? 'removed' : classify(row, prefs)
  const classes = [
    kind,
    striped && kind === 'normal' && 'striped',
    group && !prefs.stripes && 'group-shade',
    tracked && !row.removed && 'tracked',
    group && group !== 'start' && 'grouped',
    row.action && !row.removed && 'chat-action',
    row.bits && !row.removed && 'chat-cheer',
    row.reward === 'highlight' && !row.removed && 'chat-highlighted',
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

  const quote = parent && !parent.removed && <>Replying to @<bdi>{parent.displayName}</bdi>: {previewText(parent.text)}</>
  const replyPreview = !row.removed && row.replyTo && (onThread ?
    <button type="button" class="reply-preview" title="View conversation thread"
      onClick={event => { event.stopPropagation(); onThread(row.replyRoot ?? row.replyTo!, event.currentTarget) }}>
      <MessageSquareReply size={15} aria-hidden="true" />{quote || 'View thread'}
    </button> :
    quote && <div class="reply-preview">
      <MessageSquareReply size={15} aria-hidden="true" />{quote}
    </div>)

  const shared = row.shared && !row.removed && <span class="message-origin" title="Shared chat" role="img" aria-label="Shared chat">
    <Radio size={14} aria-hidden="true" />
  </span>
  const actions = onMark && !notice && kind !== 'removed' && kind !== 'hidden' && row.text &&
    /^[a-z0-9_]{1,25}$/.test(row.login) && /^[\w-]{1,128}$/.test(row.id)
  // Keep the same wall clock label as messages enter and leave the live buffer.
  // Local decoder seconds are useful for a recording, but reset on every join.
  const label = offset != null && !seekStamp ? vodClock(offset)
    : row.sentAt != null ? clock.format(row.sentAt) : undefined
  const jump = offset != null && seek ? () => seek(offset)
    : offset != null && row.sentAt != null && seekStamp && !row.removed ? () => seekStamp(row.sentAt!) : undefined
  const instant = jump && seekStamp && row.sentAt != null ? 'Jump to ' + exactClock.format(row.sentAt) : undefined
  const timestamp = prefs.timestamps && label && (jump
    ? <button type="button" class={seekStamp ? 'live-time' : 'vod-time'} tabIndex={actions ? -1 : undefined}
        aria-label={instant} title={instant ?? 'Jump to ' + label} onClick={jump}>{label}</button>
    : <time dateTime={row.sentAt == null ? undefined : new Date(row.sentAt).toISOString()}>{label}</time>)
  if (notice) {
    return <div class={classes} data-announcement={announcement} onClick={handleClick}>
      <div class="notice-head">
        {shared}<NoticeIcon kind={notice.kind} />
        {!row.text && timestamp}
        <span>{notice.systemMessage || 'Announcement'}</span>
      </div>
      {row.text && <div class="notice-body">
        {timestamp}
        {row.login && <><Author row={row} readable={prefs.readable} badges={badges} hideBadges={prefs.hideBadges} inspect={inspect} />{': '}</>}
        <span class="chat-text" dir="auto"><MessageText viewer={prefs.mentions ? viewer : undefined} text={row.text} gifs={row.gifs} native={row.emotes} emotes={emotes} hideEmotes={prefs.hideEmotes} /></span>
      </div>}
    </div>
  }

  const author = <Author row={row} readable={prefs.readable} badges={badges} hideBadges={prefs.hideBadges} inspect={inspect} />
  return <div class={classes} data-role={role} data-group={group} onClick={handleClick}>
    {replyPreview}
    {actions && <MessageActions row={row} onReply={onReply} onDelete={onDelete} onModerate={onModerate} />}
    {group === 'start' && <div class="group-author">{shared}{author}<small>{groupSize} messages</small></div>}
    {timestamp}
    {!group && shared}
    {row.reward && !row.removed && <span class="message-origin" title="Channel Points" role="img"
      aria-label={row.reward === 'highlight' ? 'Highlighted message' : 'Channel Points reward'}><Coins size={14} aria-hidden="true" /></span>}
    {!group ? <>{author}{row.action ? ' ' : ': '}</> :
      group !== 'start' && <span class="announce">{row.displayName}: </span>}
    {!row.removed && row.bits && <span class="chat-bits" aria-label={row.bits.toLocaleString('en-US') + ' Bits'}>
      <Diamond size={13} aria-hidden="true" />{row.bits.toLocaleString('en-US')}
    </span>}
    {!row.removed && row.bits && ' '}
    {row.removed && <em>Removed </em>}
    {(!row.removed || prefs.restore) && <span class="chat-text" dir="auto">
      <MessageText viewer={prefs.mentions ? viewer : undefined} text={row.text} gifs={row.gifs} native={row.emotes} emotes={emotes} hideEmotes={prefs.hideEmotes} />
    </span>}
  </div>
})

/** The latest visible message for each login supplies a current name and badges. */
export const RecentChatters = ({ rows, readable, badges, inspect }: { rows: Row[], readable: boolean, badges?: ChatBadges, inspect: Inspect }) => {
  const lists = useMemo(() => groupRecent(rows), [rows])
  return <ChatterList recent lists={lists}
    render={row => <Author list row={row} readable={readable} badges={badges} inspect={inspect} />} />
}
