import type { Library, Recording } from './twitch'
import { chapterFields, chaptersOf, compactCount, eligible, publicQuery, type ChapterList } from './catalog'
import { clock } from './replay'
import { targetOf } from './routes'

/** Account lists may supply just the thumbnail, title and duration. */
export type LibraryCard = Recording & { game?: string }
export type VideoType = 'ARCHIVE' | 'HIGHLIGHT' | 'UPLOAD'
export type VideoSort = 'TIME' | 'VIEWS'
export type ClipPeriod = 'ALL_TIME' | 'LAST_MONTH' | 'LAST_WEEK' | 'LAST_DAY'
type PageSize = 4 | 48 | 100

const videoTypes = new Set<VideoType>(['ARCHIVE', 'HIGHLIGHT', 'UPLOAD'])
const videoSorts = new Set<VideoSort>(['TIME', 'VIEWS'])
const clipPeriods = new Set<ClipPeriod>(['ALL_TIME', 'LAST_MONTH', 'LAST_WEEK', 'LAST_DAY'])
const limits = new Set([4, 48, 100])

const buildQuery = (kind: Library['kind'], limit: PageSize, type: VideoType, sort: VideoSort, period: ClipPeriod) => {
  if (!limits.has(limit) || !videoTypes.has(type) || !videoSorts.has(sort) || !clipPeriods.has(period)) {
    throw Error('Invalid shelf filter.')
  }
  return kind === 'videos'
    ? `query TallyBroadcasts($login: String!) {
    user(login: $login) { login videos(first: ${limit}, type: ${type}, sort: ${sort}) { pageInfo { hasNextPage } edges { node {
      id title lengthSeconds viewCount publishedAt previewThumbnailURL(width: 480, height: 270)
      ${chapterFields}
      game { displayName slug } resourceRestriction { type }
    } } } }
  }`
    : `query TallyClips($login: String!) {
    user(login: $login) { login clips(first: ${limit}, criteria: { filter: ${period} }) { pageInfo { hasNextPage } edges { node {
      slug title durationSeconds viewCount createdAt thumbnailURL(width: 480, height: 270) game { displayName slug }
    } } } }
  }`
}

type Item = {
  id?: string, slug?: string, title?: string, lengthSeconds?: number, durationSeconds?: number, viewCount?: number,
  publishedAt?: string, createdAt?: string, previewThumbnailURL?: string, thumbnailURL?: string,
  resourceRestriction?: { type: string } | null, game?: { displayName?: string, slug?: string }, isMature?: boolean,
  moments?: ChapterList
}
type Shelf = { pageInfo?: { hasNextPage?: boolean }, edges?: { node?: Item | null }[] }
type Response = { user?: { login?: string, videos?: Shelf, clips?: Shelf } }

const thumbnail = (src?: string) => {
  const url = typeof src === 'string' && URL.parse(src)
  return url && url.origin === 'https://static-cdn.jtvnw.net' && !url.username && !url.password && !url.search && !url.hash
    ? url.href : ''
}

const isAllowedRestriction = (restriction: Item['resourceRestriction']) =>
  restriction === null || (typeof restriction?.type === 'string' && /^SUB_ONLY(?:_|$)/.test(restriction.type))

/** Read a single shelf with type, sort or period filters and optional 100-item expansion. */
export const publicRecordingsPage = async (
  { kind, login }: Library,
  { type = 'ARCHIVE', sort = 'TIME', period = 'ALL_TIME', limit = 48 }: {
    type?: VideoType, sort?: VideoSort, period?: ClipPeriod, limit?: PageSize,
  },
  signal: AbortSignal,
): Promise<{ items: LibraryCard[], hasMore: boolean }> => {
  signal.throwIfAborted()
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') throw Error('Invalid channel.')
  const query = buildQuery(kind, limit, type, sort, period)
  const { user } = await publicQuery<Response>(query, { login }, signal)
  signal.throwIfAborted()
  const shelf = user?.[kind]
  const rows = shelf?.edges
  if (user?.login?.toLowerCase() !== login || !Array.isArray(rows)) throw Error('List unavailable.')

  const videos = kind === 'videos'
  const cards = new Map<string, LibraryCard>()
  for (const row of rows.slice(0, limit)) {
    const node = row?.node
    if (!node || node.isMature || !eligible(node.game) || (videos && !isAllowedRestriction(node.resourceRestriction))) continue
    const id = videos ? node.id : node.slug
    if (typeof id !== 'string' || !(videos ? /^\d{1,24}$/ : /^[\w-]{1,128}$/).test(id)) continue
    const title = typeof node.title === 'string' ? node.title.trim() : ''
    if (/\b18\s*\+/.test(title)) continue
    const seconds = videos ? node.lengthSeconds : node.durationSeconds
    const date = videos ? node.publishedAt : node.createdAt
    const count = node.viewCount
    cards.set(id, {
      target: videos ? { kind: 'video', id, seconds: 0 } : { kind: 'clip', id },
      title: title.slice(0, 200), thumbnail: thumbnail(videos ? node.previewThumbnailURL : node.thumbnailURL),
      duration: seconds && Number.isFinite(seconds) && seconds > 0 ? clock(seconds) : '',
      ...(videos && { chapters: chaptersOf(node.moments?.edges, seconds) ?? [] }),
      views: count != null && Number.isSafeInteger(count) && count >= 0
        ? compactCount(String(count)) + (count === 1 ? ' view' : ' views') : '',
      date: typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : undefined,
      game: typeof node.game?.displayName === 'string' ? node.game.displayName.slice(0, 100) : undefined,
    })
  }
  return {
    items: [...cards.values()],
    hasMore: limit < 100 && shelf?.pageInfo?.hasNextPage === true,
  }
}

/** Read a single shelf on demand, including subscriber-only archives that play through CloudFront. */
export const publicRecordings = async (library: Library, signal: AbortSignal) =>
  (await publicRecordingsPage(library, {}, signal)).items
