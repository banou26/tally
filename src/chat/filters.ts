import type { Row } from './history'
import type { ChatBadge, ChatGif, ChatMessage, TwitchEmote } from './irc'

export const KNOWN_BOTS: ReadonlySet<string> = new Set([
  'nightbot',
  'streamelements',
  'moobot',
  'fossabot',
  'wizebot',
  'streamlabs',
  'sery_bot',
  'soundalerts',
  'botrixoficial',
  'kofistreambot',
  'commanderroot',
  'pokemoncommunitygame',
  'creatisbot',
  'pretzelrocks',
])

export type ChatRole = 'broadcaster' | 'moderator' | 'vip' | 'subscriber'

export type TextSegment = {
  text: string
  spoiler: boolean
  emotes: TwitchEmote[]
  gif?: string
}

const botBadges = new Set(['bot-badge', 'bot', 'chatbot'])

/** Detect explicit bot badges or known public chat bots without misclassifying the broadcaster. */
export const isBotMessage = (message: ChatMessage): boolean => {
  if (message.badges?.some(badge => badge.set === 'broadcaster')) return false
  return Boolean(
    message.badges?.some(badge => botBadges.has(badge.set)) ||
    KNOWN_BOTS.has(message.login.toLowerCase()),
  )
}

/** Return the highest-priority viewer role present on the message badges. */
export const primaryRole = (badges?: readonly ChatBadge[]): ChatRole | undefined => {
  if (!badges?.length) return
  if (badges.some(badge => badge.set === 'broadcaster')) return 'broadcaster'
  if (badges.some(badge => badge.set === 'moderator')) return 'moderator'
  if (badges.some(badge => badge.set === 'vip')) return 'vip'
  if (badges.some(badge => badge.set === 'founder' || badge.set === 'subscriber')) return 'subscriber'
}

const normalizeHandle = (value: string) => value.trim().replace(/^@+/, '').toLowerCase()

/** Parse comma-separated usernames into a normalized lowercase set. */
export const parseUserList = (value: string): Set<string> => {
  const users = new Set<string>()
  for (const part of value.split(',')) {
    const handle = normalizeHandle(part)
    if (handle) users.add(handle)
  }
  return users
}

/** Add or remove a login in a comma-separated user list while keeping clean formatting. */
export const toggleUserInList = (value: string, login: string): string => {
  const target = normalizeHandle(login)
  const items = [...parseUserList(value)]
  if (!target) return items.join(', ')
  const index = items.indexOf(target)
  if (index >= 0) items.splice(index, 1)
  else items.push(target)
  return items.join(', ')
}

const sliceEmotes = (native: readonly TwitchEmote[], start: number, end: number): TwitchEmote[] =>
  native
    .filter(span => span.start >= start && span.end <= end)
    .map(span => ({ id: span.id, start: span.start - start, end: span.end - start }))

/** Preserve native emote offsets and only expose GIFs completely outside spoilers. */
export const splitSpoilers = (text: string, native: readonly TwitchEmote[], gifs?: readonly ChatGif[]): TextSegment[] => {
  if (!text) return []
  const segments: TextSegment[] = []
  const visible = (start: number, end: number) => {
    const plain = (until: number) => {
      if (start < until) segments.push({ text: text.slice(start, until), spoiler: false, emotes: sliceEmotes(native, start, until) })
    }
    if (gifs) for (const gif of gifs) {
      if (gif.start < start || gif.end > end) continue
      plain(gif.start)
      segments.push({ text: text.slice(gif.start, gif.end), spoiler: false, emotes: [], gif: gif.url })
      start = gif.end
    }
    plain(end)
  }
  let cursor = 0
  for (const match of text.matchAll(/\|\|([^\r\n]+?)\|\|/g)) {
    const index = match.index
    const full = match[0]
    const inner = match[1]!
    if (index > cursor) visible(cursor, index)
    const innerStart = index + 2
    const innerEnd = innerStart + inner.length
    segments.push({ text: inner, spoiler: true, emotes: sliceEmotes(native, innerStart, innerEnd) })
    cursor = index + full.length
  }
  if (cursor < text.length) visible(cursor, text.length)
  return segments
}

/** Secondary views have no reveal control. Never quote the concealed portion there. */
export const previewText = (text: string) => text.replace(/\|\|[^\r\n]+?\|\|/g, '[spoiler]')

/** Web links are a single token, so an address in one can never mention a viewer. */
export const linkOrMention = /(https?:\/\/[^\s<>"']+|(?<![\p{L}\p{N}_@])@[a-z0-9_]{1,25}(?![\p{L}\p{N}_]))/giu

/** Resolve local searches before sending anything to Twitch. */
export const parseSearchCommand = (draft: string, connected = false): { matched: true, query: string } | { matched: false } => {
  if (connected && /^\/mentions$/i.test(draft.trim())) return { matched: true, query: 'to:me' }
  const match = /^\/search(?:\s+(.*))?$/i.exec(draft.trim())
  if (!match) return { matched: false }
  return { matched: true, query: (match[1] ?? '').trim() }
}

type Recipient = { id: string, login: string }

/** Only a whole recipient filter needs a signed-in identity. */
export const searchesMentions = (query: string) => /(?:^|\s)to:me(?:$|\s)/i.test(query)

/** Whether someone else mentions the viewer or replies to them. */
export const addressedTo = (row: Row, viewer?: Recipient, parent?: Row) => {
  if (!viewer || row.removed || row.userId === viewer.id || row.login === viewer.login) return false
  if (row.replyTo && (row.replyUserId ?? (!parent?.removed && parent?.userId)) === viewer.id) return true
  if (!row.text.includes('@')) return false
  const handle = '@' + viewer.login
  for (const [word] of previewText(row.text).matchAll(linkOrMention)) if (word.toLowerCase() === handle) return true
  return false
}

/** Match all terms against one visible row. A direct reply can outlive its parent in a busy room. */
export const matchesSearch = (row: Row, query: string, viewer?: Recipient, parent?: Row): boolean => {
  const trimmed = query.trim()
  if (!trimmed) return true
  const login = row.login.toLowerCase()
  const display = row.displayName.toLowerCase()
  const body = row.text.toLowerCase()
  const notice = (row.notice?.systemMessage ?? '').toLowerCase()
  for (const token of trimmed.split(/\s+/)) {
    if (token.toLowerCase() === 'to:me') {
      if (!addressedTo(row, viewer, parent)) return false
      continue
    }
    const from = /^from:@?([a-z0-9_]+)$/i.exec(token)
    if (from) {
      if (login !== from[1]!.toLowerCase()) return false
      continue
    }
    const term = token.toLowerCase()
    if (!body.includes(term) && !display.includes(term) && !login.includes(term) && !notice.includes(term)) {
      return false
    }
  }
  return true
}

/** Return all non-removed messages sharing the root reply chain of anchorId in chronological order. */
export const threadMessages = (rows: readonly Row[], anchorId: string): Row[] => {
  const byId = new Map(rows.map(row => [row.id, row]))
  const rootOf = (id: string): string => {
    let current = id
    const seen = new Set<string>([current])
    while (true) {
      const row = byId.get(current)
      if (row?.replyRoot) return row.replyRoot
      const parentId = row?.replyTo
      if (!parentId || seen.has(parentId)) return current
      seen.add(parentId)
      current = parentId
    }
  }
  const root = rootOf(anchorId)
  return rows.filter(row => !row.removed && rootOf(row.id) === root)
}

type TimedRow = Row & { offsetSeconds?: number }
const plain = (row: Row) => !row.reward && !row.removed && !row.notice && !row.replyTo && !row.bits && !row.action

/** Only plain messages by the same author within two minutes join, in either display order. */
export const isGroupedContinuation = (prev: TimedRow | undefined, row: TimedRow): boolean => {
  if (!prev || prev.shared !== row.shared || !plain(prev) || !plain(row)) return false
  if (!prev.login || prev.login !== row.login || prev.userId && row.userId && prev.userId !== row.userId) return false
  if (prev.offsetSeconds != null && row.offsetSeconds != null) return Math.abs(row.offsetSeconds - prev.offsetSeconds) <= 120
  if (prev.sentAt != null && row.sentAt != null) return Math.abs(row.sentAt - prev.sentAt) <= 120_000
  return true
}

/** Mark joined rows in place so each message keeps its own playback target,
 * moderation actions and scroll anchor. A read mark divides the group. */
export const messageGroups = (rows: readonly TimedRow[], reverse: boolean, mark?: string, unread?: string) => {
  const groups = new Map<string, { position: 'start' | 'middle' | 'end', size: number }>()
  let start = 0
  for (let i = 1; i <= rows.length; i++) {
    const preceding = rows[reverse ? i : i - 1]?.id
    if (i < rows.length && preceding !== mark && preceding !== unread && isGroupedContinuation(rows[i - 1], rows[i]!)) continue
    if (i - start > 1) {
      for (let j = start; j < i; j++) {
        groups.set(rows[j]!.id, { position: j === start ? 'start' : j === i - 1 ? 'end' : 'middle', size: i - start })
      }
    }
    start = i
  }
  return groups
}
