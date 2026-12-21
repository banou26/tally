import { readBytes } from '../player/request'
import { earlierMessage, type ChatBadge, type ChatMessage, type TwitchEmote } from './irc'

/** A pin can predate the loaded history. Read its original emote spans with the same fragment fields. */
export const contentFields = `content {
  text fragments { text content {
    ... on Emote { emoteID: id }
    ... on CheermoteToken { bitsAmount }
  } }
}`

/** Include under the channel owner's user selection in a signed-in request. */
export const recentFields = `
  channel {
    id
    recentChatMessages {
      id sentAt deletedAt
      sourceChannel { id }
      sender { id login displayName }
      senderChatColor
      senderBadges { setID version title imageURL(size: DOUBLE) }
      parentMessage { id deletedAt sender { id } }
      threadParentMessage { id deletedAt }
      ${contentFields}
    }
  }
`

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {}
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
const accountId = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)
const badgePart = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,80}$/.test(value)
const badgeImage = /^https:\/\/static-cdn\.jtvnw\.net\/badges\/v1\/[\w-]{1,80}\/[124]$/

const senderBadges = (badges: unknown) => {
  const result: ChatBadge[] = []
  if (!Array.isArray(badges)) return result
  for (const badge of badges.slice(0, 24)) {
    const { setID: set, version, title, imageURL: url } = fields(badge)
    if (!badgePart(set) || !badgePart(version) || result.some(item => item.set === set)) continue
    if (url != null && (typeof url !== 'string' || !badgeImage.test(url))) continue
    const label = typeof title === 'string' && title.trim().slice(0, 100)
    result.push({ set, version, ...(url ? { url } : {}), ...(label ? { title: label } : {}) })
    if (result.length === 6) break
  }
  return result
}

// A partial fragment list can shift every subsequent emote onto the wrong word.
const tokens = (text: string, fragments: unknown) => {
  const plain = { emotes: [] }
  if (!Array.isArray(fragments) || fragments.length > text.length) return plain
  const emotes: TwitchEmote[] = []
  let start = 0
  let bits = 0
  for (const part of fragments) {
    const { text: word, content } = fields(part)
    if (typeof word !== 'string' || !word || !text.startsWith(word, start)) return plain
    const { emoteID, bitsAmount } = fields(content)
    const end = start + word.length
    if (validId(emoteID)) emotes.push({ id: emoteID, start, end })
    if (typeof bitsAmount === 'number' && Number.isSafeInteger(bitsAmount) && bitsAmount > 0) bits += bitsAmount
    start = end
  }
  if (start !== text.length) return plain
  return { emotes, ...(bits && bits <= 99_999_999 ? { bits } : {}) }
}

const message = (id: string, row: Record<string, unknown>): ChatMessage | undefined => {
  const sender = fields(row.sender)
  const login = typeof sender.login === 'string' && sender.login.toLowerCase()
  if (!login || !/^[a-z0-9_]{1,25}$/.test(login)) return
  const { text, fragments } = fields(row.content)
  if (typeof text !== 'string' || text.length > 1200 || !text.trim() || /[\r\n]/.test(text)) return
  const userId = typeof sender.id === 'string' && /^\d{1,20}$/.test(sender.id) ? sender.id : ''
  const displayName = typeof sender.displayName === 'string' && sender.displayName.trim().slice(0, 64)
  const color = typeof row.senderChatColor === 'string' && /^#[\da-f]{6}$/i.test(row.senderChatColor)
    ? row.senderChatColor.toLowerCase() : ''
  const badges = senderBadges(row.senderBadges)
  const sentAt = typeof row.sentAt === 'string' ? Date.parse(row.sentAt) : NaN
  const parent = fields(row.parentMessage)
  const root = fields(row.threadParentMessage)
  const recipient = fields(parent.sender).id
  const replyTo = validId(parent.id) && parent.deletedAt === null ? parent.id : undefined
  return {
    id, login, userId, displayName: displayName || login, text, color, first: false, ...tokens(text, fragments),
    ...(badges.length ? { badges } : {}),
    ...(Number.isFinite(sentAt) ? { sentAt } : {}),
    ...(replyTo && { replyTo }),
    ...(replyTo && root.deletedAt === null && validId(root.id) && { replyRoot: root.id }),
    ...(replyTo && accountId(recipient) && { replyUserId: recipient }),
  }
}

/** Match the source to the verified room. A missing or null source is local. */
export const twitchHistory = (input: unknown, channelID: string): ChatMessage[] => {
  if (!Array.isArray(input) || input.length > 300) return []
  const rows = new Map<string, ChatMessage | null>()
  for (const item of input) {
    const row = fields(item)
    const { id, sourceChannel } = row
    if (!validId(id)) continue
    const source = fields(sourceChannel).id
    // A stale copy cannot restore a deletion or make an ambiguous origin eligible for moderation.
    if (row.deletedAt != null || (sourceChannel != null && !accountId(source))) {
      rows.set(id, null)
      continue
    }
    const result = rows.has(id) ? rows.get(id) : message(id, row)
    if (!result) continue
    if (source && source !== channelID) result.shared = true
    rows.set(id, result)
  }
  return [...rows.values()].filter(row => row !== null)
    .sort((a, b) => (a.sentAt ?? 0) - (b.sentAt ?? 0)).slice(-25)
}

/** Guests can explicitly opt in to a public IRC history service. No viewer identity travels with the request. */
export const guestHistory = async (login: string, cancel: AbortSignal) => {
  if (!/^[a-z0-9_]{1,25}$/.test(login)) return []
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(5500)])
  const response = await fetch('https://recent-messages.robotty.de/api/v2/recent-messages/' + login +
    '?limit=50&hide_moderated_messages=true&hide_moderation_messages=true', {
    signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    return []
  }
  const bytes = await readBytes(new Response(response.body), signal, 512 * 1024)
  const { messages } = JSON.parse(new TextDecoder().decode(bytes))
  if (!Array.isArray(messages)) return []
  return messages.slice(-50).flatMap(line => earlierMessage(line, login) ?? [])
}
