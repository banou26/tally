import type { Library, Recording } from './twitch'
import { compactCount, eligible, publicQuery } from './catalog'
import { clock } from './replay'
import { targetOf } from './routes'

/** Account lists may supply just the thumbnail, title and duration. */
export type LibraryCard = Recording & { views?: string, date?: string, game?: string }

const queries = {
  videos: `query TallyBroadcasts($login: String!) {
    user(login: $login) { login videos(first: 24, type: ARCHIVE, sort: TIME) { edges { node {
      id title lengthSeconds viewCount publishedAt previewThumbnailURL(width: 480, height: 270)
      game { displayName slug } resourceRestriction { type }
    } } } }
  }`,
  clips: `query TallyClips($login: String!) {
    user(login: $login) { login clips(first: 24, criteria: { filter: ALL_TIME }) { edges { node {
      slug title durationSeconds viewCount createdAt thumbnailURL(width: 480, height: 270) game { displayName slug }
    } } } }
  }`,
}

type Item = {
  id?: string, slug?: string, title?: string, lengthSeconds?: number, durationSeconds?: number, viewCount?: number,
  publishedAt?: string, createdAt?: string, previewThumbnailURL?: string, thumbnailURL?: string,
  resourceRestriction?: { type: string } | null, game?: { displayName?: string, slug?: string }, isMature?: boolean,
}
type Shelf = { edges?: { node?: Item | null }[] }
type Response = { user?: { login?: string, videos?: Shelf, clips?: Shelf } }

const thumbnail = (src?: string) => {
  const url = typeof src === 'string' && URL.parse(src)
  return url && url.origin === 'https://static-cdn.jtvnw.net' && !url.username && !url.password && !url.search && !url.hash
    ? url.href : ''
}

/** Read a single shelf on demand. An explicit null restriction is required for guest recordings. */
export const publicRecordings = async ({ kind, login }: Library, signal: AbortSignal) => {
  signal.throwIfAborted()
  if (!/^[a-z0-9_]{1,25}$/.test(login) || targetOf(login)?.kind !== 'live') throw Error('Invalid channel.')
  const { user } = await publicQuery<Response>(queries[kind], { login }, signal)
  signal.throwIfAborted()
  const rows = user?.[kind]?.edges
  if (user?.login?.toLowerCase() !== login || !Array.isArray(rows)) throw Error('List unavailable.')

  const videos = kind === 'videos'
  const cards = new Map<string, LibraryCard>()
  for (const row of rows.slice(0, 24)) {
    const node = row?.node
    if (!node || node.isMature || !eligible(node.game) || (videos && node.resourceRestriction !== null)) continue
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
      views: count != null && Number.isSafeInteger(count) && count >= 0
        ? compactCount(String(count)) + (count === 1 ? ' view' : ' views') : '',
      date: typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : undefined,
      game: typeof node.game?.displayName === 'string' ? node.game.displayName.slice(0, 100) : undefined,
    })
  }
  return [...cards.values()]
}
