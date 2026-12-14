import { publicQuery } from '../catalog'
import type { Row } from './history'
import type { ChatBadge, TwitchEmote } from './irc'

/** One recorded VOD chat message positioned on the video timeline in seconds. */
export type VodComment = Row & { offsetSeconds: number }

export const maxVodComments = 1500
export const maxVisibleVodRows = 300

const query = `query TallyVideoComments($id: ID!, $offset: Int!) {
  video(id: $id) {
    comments(contentOffsetSeconds: $offset) {
      edges {
        node {
          id
          contentOffsetSeconds
          commenter { id login displayName }
          message {
            fragments { text emote { emoteID } }
            userColor
            userBadges { setID version }
          }
        }
      }
    }
  }
}`

type FragmentNode = { text?: unknown, emote?: { emoteID?: unknown } | null } | null
type BadgeNode = { setID?: unknown, version?: unknown } | null
type CommentNode = {
  id?: unknown
  contentOffsetSeconds?: unknown
  commenter?: { id?: unknown, login?: unknown, displayName?: unknown } | null
  message?: { fragments?: FragmentNode[] | null, userColor?: unknown, userBadges?: BadgeNode[] | null } | null
} | null
type CommentsResponse = {
  video?: { comments?: { edges?: Array<{ node?: CommentNode } | null> | null } | null } | null
}

const cleanText = (value: string) => value.replace(/[\r\n\t]+/g, ' ')

/** Parse Twitch VOD comments GQL payload into chronological VodComment rows. */
export const parseVodComments = (data: CommentsResponse): VodComment[] => {
  const edges = data?.video?.comments?.edges
  if (!Array.isArray(edges)) return []
  const items: VodComment[] = []
  for (const edge of edges) {
    const node = edge?.node
    if (!node || typeof node.id !== 'string' || !node.id || node.id.length > 128) continue
    if (typeof node.contentOffsetSeconds !== 'number' || !Number.isFinite(node.contentOffsetSeconds) || node.contentOffsetSeconds < 0) continue
    const fragments = Array.isArray(node.message?.fragments) ? node.message.fragments : []
    let text = ''
    const emotes: TwitchEmote[] = []
    for (const frag of fragments) {
      const part = typeof frag?.text === 'string' ? cleanText(frag.text) : ''
      if (!part) continue
      const start = text.length
      text += part
      const emoteId = frag?.emote?.emoteID
      if (typeof emoteId === 'string' && /^[\w-]{1,128}$/.test(emoteId)) {
        emotes.push({ id: emoteId, start, end: text.length })
      }
    }
    if (!text.trim()) continue
    const rawLogin = typeof node.commenter?.login === 'string' ? node.commenter.login.trim().toLowerCase() : ''
    const login = /^[a-z0-9_]{1,25}$/.test(rawLogin) ? rawLogin : ''
    const rawDisplay = typeof node.commenter?.displayName === 'string' ? node.commenter.displayName.trim().slice(0, 60) : ''
    const displayName = rawDisplay || login || 'Viewer'
    const userId = typeof node.commenter?.id === 'string' ? node.commenter.id.slice(0, 48) : ''
    const rawColor = typeof node.message?.userColor === 'string' ? node.message.userColor.trim() : ''
    const color = /^#[\da-f]{6}$/i.test(rawColor) ? rawColor : ''
    const rawBadges = Array.isArray(node.message?.userBadges) ? node.message.userBadges : []
    const badges: ChatBadge[] = []
    for (const badge of rawBadges) {
      const set = typeof badge?.setID === 'string' ? badge.setID.trim().slice(0, 64) : ''
      const version = typeof badge?.version === 'string' ? badge.version.trim().slice(0, 64) : ''
      if (set && version) badges.push({ set, version })
    }
    items.push({
      id: node.id,
      login,
      userId,
      displayName,
      color,
      first: false,
      text,
      emotes,
      ...(badges.length ? { badges } : {}),
      offsetSeconds: node.contentOffsetSeconds,
    })
  }
  return items.sort((a, b) => a.offsetSeconds - b.offsetSeconds)
}

/** Fetch VOD chat comments starting at integer offsetSeconds (never using after cursors). */
export const vodComments = async (
  videoId: string,
  offsetSeconds: number,
  signal: AbortSignal,
): Promise<{ comments: VodComment[], nextOffset?: number }> => {
  signal.throwIfAborted()
  if (!/^\d{1,24}$/.test(videoId)) throw Error('Chat replay unavailable.')
  const offset = Number.isFinite(offsetSeconds) ? Math.max(0, Math.floor(offsetSeconds)) : 0
  const data = await publicQuery<CommentsResponse>(query, { id: videoId, offset }, signal)
  if (!Array.isArray(data?.video?.comments?.edges)) throw Error('Chat replay unavailable.')
  const comments = parseVodComments(data)
  if (!comments.length) return { comments }
  const lastOffset = comments.at(-1)!.offsetSeconds
  return {
    comments,
    nextOffset: Math.max(offset + 1, Math.floor(lastOffset) + 1),
  }
}

/** Deduplicate and retain a bounded window closest to centerSeconds. */
export const mergeVodComments = (
  existing: readonly VodComment[],
  incoming: readonly VodComment[],
  centerSeconds: number,
  limit = maxVodComments,
): VodComment[] => {
  const byId = new Map<string, VodComment>()
  for (const item of existing) byId.set(item.id, item)
  for (const item of incoming) if (!byId.has(item.id)) byId.set(item.id, item)
  const items = [...byId.values()]
  if (items.length <= limit) return items.sort((a, b) => a.offsetSeconds - b.offsetSeconds)
  return items
    .sort((a, b) => Math.abs(a.offsetSeconds - centerSeconds) - Math.abs(b.offsetSeconds - centerSeconds))
    .slice(0, limit)
    .sort((a, b) => a.offsetSeconds - b.offsetSeconds)
}

/** Return up to limit comments up to and including the active playback offset. */
export const visibleVodComments = (
  comments: readonly VodComment[],
  seconds: number,
  limit = maxVisibleVodRows,
): VodComment[] => {
  const pos = Number.isFinite(seconds) ? Math.max(0, seconds) : 0
  const visible: VodComment[] = []
  for (const item of comments) {
    if (item.offsetSeconds > pos + 0.001) break
    visible.push(item)
  }
  return visible.slice(-limit)
}
