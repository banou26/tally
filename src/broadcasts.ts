import { accountRequest, accountRequests } from './account-requests'
import type { Session } from './auth'
import { avatar, image, isFatalFrameError } from './card-fields'
import { chapterFields, chaptersOf, eligible, followedLiveField, parseFollowed, viewsCount, type ChapterList, type Followed } from './catalog'
import { accountRail, type BroadcastCursor, type FollowedVideo, type FollowingPage } from './following'
import { clock } from './replay'
import { targetOf } from './routes'

// The Following videos connection spans all followed channels, including those that are offline.
// Only the signed-in Twitch page requests another page. Continue Watching is a separate connection.
const query = (first: boolean) => `query TallyFollowingBroadcasts($cursor: Cursor) {
  currentUser {
    id
    ${first ? followedLiveField : ''}
    followedVideos(first: 50, after: $cursor, types: [ARCHIVE]) {
      pageInfo { hasNextPage }
      edges { cursor node {
        id title broadcastType status createdAt publishedAt lengthSeconds viewCount
        previewThumbnailURL(width: 480, height: 270)
        owner { login displayName profileImageURL(width: 70) roles { isPartner } }
        game { displayName slug }
        ${chapterFields}
        self { viewingHistory { position } }
      } }
    }
  }
}`

type Broadcast = {
  id?: string, title?: string, broadcastType?: string, status?: string,
  createdAt?: string, publishedAt?: string, lengthSeconds?: number, viewCount?: number, previewThumbnailURL?: string,
  owner?: { login?: string, displayName?: string, profileImageURL?: string, roles?: { isPartner?: boolean } },
  moments?: ChapterList
  game?: { displayName?: string, slug?: string } | null,
  self?: { viewingHistory?: { position?: number } | null },
}
type Result = Followed & {
  currentUser?: { id?: string, followedVideos?: {
    edges?: ({ cursor?: string, node?: Broadcast | null } | null)[], pageInfo?: { hasNextPage?: boolean }
  } | null } | null
}

const text = (value?: string) => typeof value === 'string' ? value.trim() : ''
const recording = (item: Broadcast): FollowedVideo | undefined => {
  const { id, owner, lengthSeconds: length } = item
  const channel = text(owner?.login).toLowerCase()
  const game = text(item.game?.displayName).slice(0, 100)
  const slug = text(item.game?.slug)
  if (item.broadcastType !== 'ARCHIVE' || item.status !== 'RECORDED' || typeof id !== 'string' || !/^\d{1,24}$/.test(id) ||
    !/^[a-z0-9_]{1,25}$/.test(channel) || targetOf(channel)?.kind !== 'live' || !eligible({ slug: slug || game })) return
  const name = text(owner?.displayName).slice(0, 60) || channel
  const duration = length && Number.isSafeInteger(length) && length > 0 ? length : 0
  const at = item.self?.viewingHistory?.position
  const seconds = at && Number.isSafeInteger(at) && at > 0 && at < duration ? at : 0
  const date = [item.createdAt, item.publishedAt].find(value => typeof value === 'string' && Number.isFinite(Date.parse(value)))
  return {
    target: { kind: 'video', id, seconds }, title: text(item.title).slice(0, 200) || name, date,
    channel, name, avatar: avatar(text(owner?.profileImageURL)), verified: owner?.roles?.isPartner === true,
    thumbnail: image(text(item.previewThumbnailURL)), duration: duration ? clock(duration) : '',
    views: viewsCount(item.viewCount), game, chapters: chaptersOf(item.moments?.edges, duration) ?? [],
    gameSlug: /^[\p{L}\p{N}_-]{1,130}$/u.test(slug) ? slug : undefined,
    progress: seconds ? Math.floor(100 * seconds / duration) : undefined, continueWatching: false,
  }
}

/** Advance by the last raw edge, even when every recording on this page was filtered out. */
export const parseBroadcasts = ({ currentUser }: Result, previous?: BroadcastCursor): FollowingPage & { next?: BroadcastCursor } => {
  const viewer = currentUser?.id
  if (currentUser === null || previous && viewer && previous.viewer !== viewer) {
    throw Object.assign(Error('Twitch session ended.'), { status: 401 })
  }
  const list = currentUser?.followedVideos
  const edges = list?.edges
  const more = list?.pageInfo?.hasNextPage
  if (typeof viewer !== 'string' || !/^[1-9]\d{0,19}$/.test(viewer) || !Array.isArray(edges) || typeof more !== 'boolean') {
    throw Error('Broadcasts unavailable.')
  }
  let next: BroadcastCursor | undefined
  if (more && edges.length) {
    const after = edges.findLast(edge => edge?.cursor)?.cursor
    if (typeof after !== 'string' || !after) throw Error('Missing broadcast cursor.')
    if (after !== previous?.after) next = { viewer, after }
  }
  const videos = new Map<string, FollowedVideo>()
  for (const edge of edges) {
    const row = edge?.node && recording(edge.node)
    if (row) videos.set(row.target.id, row)
  }
  const account = previous ? undefined : parseFollowed({ currentUser }, viewer)
  return { videos: [...videos.values()], channels: [], games: [], account: account ?? {}, next }
}

/** Fill the viewer's local month, showing each page as it arrives. Show more fills the
 * month at the end of the list. Keep one directory open for the whole sequence. */
export const broadcastMonth = async (session: Session, signal: AbortSignal, prior: FollowingPage | undefined,
  show: (data: FollowingPage, loading: boolean) => void) => {
  const oldest = prior?.videos.findLast(row => row.date)?.date
  const start = oldest ? new Date(oldest) : new Date()
  start.setDate(1)
  start.setHours(0, 0, 0, 0)
  const videos = new Map(prior?.videos.map(row => [row.target.id, row]))
  const seen = new Set<string>()
  let cursor = typeof prior?.next === 'object' ? prior.next : undefined
  const done = new AbortController()
  const read = accountRequests(session, AbortSignal.any([signal, done.signal]), 'broadcasts')
  try {
    await read(async (frame, active) => {
      let rail = prior?.account
      do {
        active.throwIfAborted()
        if (cursor) seen.add(cursor.after)
        const [response, account] = await Promise.all([
          accountRequest<Result>(frame, active, query(!cursor), { cursor: cursor?.after ?? null }),
          !cursor && accountRail(frame, active).catch(error => {
            if (active.aborted || isFatalFrameError(error)) throw error
          }),
        ])
        active.throwIfAborted()
        const page = parseBroadcasts(response, cursor)
        // The avatar can appear before Twitch has drawn the sidebar.
        if (!rail) rail = account && account.whole ? account : { ...account, ...page.account }
        for (const row of page.videos) videos.set(row.target.id, row)
        cursor = page.next && !seen.has(page.next.after) ? page.next : undefined
        const last = page.videos.findLast(row => row.date)?.date
        const loading = !!cursor && (!last || Date.parse(last) >= start.getTime())
        show({ ...page, account: rail, next: cursor, videos: [...videos.values()] }, loading)
        if (!loading) break
      } while (cursor)
    })
  } finally { done.abort() }
}
