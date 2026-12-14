import type { EmoteMap } from './emotes'
import type { Row } from './history'
import type { ChatBadge } from './irc'
import type { Preferences } from './preferences'

import { AtSign, Badge, BadgeCheck, Bot, Crown, Diamond, Gem, Gift, Megaphone, MessageSquareReply, Star, Sword, Zap } from 'lucide-preact'
import { memo } from 'preact/compat'
import { useState } from 'preact/hooks'

import { tokenize } from './emotes'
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
type AuthorProps = { row: Row, readable: boolean, badges?: ChatBadges, inspect?: Inspect, list?: boolean }

const Author = ({ row, readable, badges, inspect, list }: AuthorProps) => {
  const name = <bdi style={{ color: nameColor(row.color, readable) }}>{row.displayName}</bdi>
  return <>
    {row.badges?.map(badge => <BadgeIcon key={badge.set} badge={badge} badges={badges} />)}
    {inspect && !row.removed && /^[a-z0-9_]{1,25}$/.test(row.login) ?
      <button type="button" class="chat-name" aria-haspopup="dialog" tabIndex={list ? 0 : -1}
        onClick={event => inspect(row.login, event.currentTarget)}>{name}</button> : name}
  </>
}

/** Show only the identity from the latest visible line. Opening a card makes no profile request. */
export const ViewerCard = ({ row, readable, badges, mention }: AuthorProps & { mention?: () => void }) => {
  const target = targetOf(row.login)
  return <div class="viewer-card">
    <div>
      <Avatar name={row.displayName} size={42} />
      <div><Author row={row} readable={readable} badges={badges} />
        {row.displayName.toLowerCase() !== row.login && <small>@{row.login}</small>}
      </div>
    </div>
    <div>
      {target?.kind === 'live' && <a href={channelHref(target.id)}>View channel</a>}
      {mention && <button type="button" onClick={mention}><AtSign size={15} />Mention</button>}
    </div>
  </div>
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', numberingSystem: 'latn' })

/** A reply preview comes from the visible room history. Removed and filtered messages cannot resurface as quotes. */
export const Message = memo(({ row, parent, prefs, emotes, badges, inspect, offset, seek }: {
  row: Row, parent?: Row, prefs: Preferences, emotes: EmoteMap, badges?: ChatBadges, inspect: Inspect,
  offset?: number, seek?: (seconds: number) => void,
}) => <div class={row.removed ? 'removed' : classify(row, prefs)}>
  {parent && !parent.removed && !row.removed && <div class="reply-preview">
    <MessageSquareReply size={15} aria-hidden="true" />Replying to @<bdi>{parent.displayName}</bdi>: {parent.text}
  </div>}
  {offset !== undefined && seek && (
    <button type="button" class="vod-time" title={'Jump to ' + vodClock(offset)} onClick={() => seek(offset)}>
      {vodClock(offset)}
    </button>
  )}
  {offset === undefined && prefs.timestamps && row.sentAt && <time dateTime={new Date(row.sentAt).toISOString()}>{clock.format(row.sentAt)}</time>}
  <Author row={row} readable={prefs.readable} badges={badges} inspect={inspect} />{': '}
  {row.removed && <em>Removed </em>}
  {(!row.removed || prefs.restore) && <span class="chat-text" dir="auto">{tokenize(row.text, row.emotes, emotes).map(token =>
    typeof token === 'string' ? token :
      <img class="emote" alt={token.code} title={token.code + ' · ' + token.provider} referrerPolicy="no-referrer" src={token.url} />,
  )}</span>}
</div>)

/** The latest visible message for each login supplies a current name and badges. */
export const RecentChatters = ({ rows, readable, badges, inspect }: { rows: Row[], readable: boolean, badges?: ChatBadges, inspect: Inspect }) => {
  const [search, setSearch] = useState('')
  const authors = new Map<string, Row>()
  for (const row of rows) if (!row.removed) authors.set(row.login, row)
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
