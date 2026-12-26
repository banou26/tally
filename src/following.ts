import type { Frame } from '@fkn/lib'
import type { Session } from './auth'
import type { Channel, FollowingTab, Recording } from './twitch'
import type { Category } from './catalog'
import type { Card } from './card-fields'
import { accountRequest } from './account-requests'
import { count, eligible, followedQuery, parseFollowed, viewerCount } from './catalog'
import { attribute, avatar, batch, channelLabel, gameSlug, hasVerifiedBadge, image, isFatalFrameError, preview, readOptions, target, text } from './card-fields'
import { durationSeconds } from './media'
import { delay } from './delay'
import { directoryPage, recordingStats, streams } from './twitch'
import { storyHint, type StoryHint } from './stories'

/** After this long, who is live is worth another look. */
export const oldAfter = 150_000

/** `whole` means that every followed channel left out of `follows` is offline. */
export type AccountRail = { avatar?: string, follows?: Channel[], whole?: boolean, stories?: StoryHint }
export type FollowedVideo = Recording & {
  target: { kind: 'video', id: string, seconds: number }
  channel?: string
  name: string
  verified?: boolean
  verifiedAt?: number[]
  avatar?: string
  game: string
  gameSlug?: string
  views: string
  progress?: number
  continueWatching: boolean
}
/** A timeline continuation belongs only to the viewer who received it. */
export type BroadcastCursor = { viewer: string, after: string }
export type FollowingPage = {
  channels: Channel[]
  games: Category[]
  videos: FollowedVideo[]
  recommended?: Channel[]
  account: AccountRail
  /** Some of it did not load. */
  failed?: boolean
  next?: number | BroadcastCursor
}

const side = 'nav a[data-test-selector="followed-channel"]'
const online = 'article:has(' + preview + ')'
const videoCards = 'main article:has(' + preview + '[href^="/videos/"])'
const liveShelf = 'main div:has(> header [data-a-target="live-channels-header"]) ' + online
const recommended = 'main .tw-transition-group .tw-tower ' + online
const resumeRows = 'main header:has([data-a-target="followed-videos-continue-watching-header"]) + * article'
const latestRows = 'main header:has([data-a-target="followed-videos-header"]) + * article'

/** What Twitch shows in a tab without anything to list. A page with neither this nor a card has not loaded. */
const nothing: Record<FollowingTab, string> = {
  // An Overview has this text from the start, with placeholders beside it until it has loaded.
  overview: 'main:not(:has(.tw-placeholder)) [data-a-target="no-videos-text"]', videos: '[data-a-target="no-videos-text"]',
  // The list and its loading cards are a tower. In its place is a sentence when nobody is live.
  live: 'header:has([data-a-target="live-channels-header"]) + :not(:has(.tw-tower))',
  games: '[data-a-target="find-out-more-button"]', channels: '[data-test-selector="no-follow-users"]',
}

const unique = <T>(rows: T[], key: (row: T) => string) => [...new Map(rows.map(row => [key(row), row])).values()]
// Twitch can list a recording in both shelves. Only merge repeats within the same shelf.
const videoKey = (row: FollowedVideo) => (row.continueWatching ? 'resume/' : 'latest/') + row.target.id

const channelCard = async (card: Card, sidebar = false): Promise<Channel | undefined> => {
  const link = target(await card.getAttribute('href', readOptions))
  if (link?.kind !== 'live') return
  const [label, src, game, number] = await Promise.all([
    channelLabel(card, sidebar ? '[data-a-target="side-nav-title"]' : 'strong', 60),
    attribute(card, 'img', 'src'),
    sidebar ? text(card, '.side-nav-card__metadata p') : '',
    sidebar ? text(card, '[data-a-target="side-nav-live-status"] span', 24) : '',
  ])
  if (!eligible({ slug: game })) return
  const verified = label.verified || (sidebar
    ? await card.locator('.side-nav-card__title').count() > 0 && await hasVerifiedBadge(card.locator('.side-nav-card__title').first())
    : await hasVerifiedBadge(card))
  // An offline row has a word there.
  const viewers = count(viewerCount(number))
  return { login: link.id, name: label.name || link.id, avatar: avatar(src), thumbnail: '', game, title: '',
    live: !!viewers, viewers, ...(verified && { verified: true }) }
}

/** Reuse only the marked following rows in the page the viewer has already permitted. */
export const accountRail = async (frame: Frame, signal: AbortSignal): Promise<AccountRail> => {
  const [src, { rows, failed, next }, stories] = await Promise.all([
    attribute(frame, '[data-a-target="user-menu-toggle"] img', 'src'),
    batch(frame.locator(side), signal, card => channelCard(card, true), 0, 12),
    storyHint(frame).catch(() => undefined),
  ])
  signal.throwIfAborted()
  // Twitch lists live channels first. Once an offline one follows, nobody live is missing.
  const whole = !failed && !next && rows.some(row => !row.live)
  return { avatar: avatar(src), follows: rows.length ? rows : undefined, whole, stories }
}

/** What the Live tab says about the channels that the viewer follows. */
export const liveTab = ({ channels, failed, next }: FollowingPage): AccountRail => ({ follows: channels, whole: !failed && !next })

/** Ask a page that is already open for the viewer who of the channels they follow is live. */
export const followedLive = async (frame: Frame, signal: AbortSignal, viewer: string): Promise<AccountRail> => {
  const list = parseFollowed(await accountRequest(frame, signal, followedQuery, {}), viewer)
  if (!list) throw Error('Followed channels unavailable.')
  return list
}

const category = async (card: Card): Promise<Category | undefined> => {
  const selector = 'a[data-a-target="tw-box-art-card-link"]'
  const slug = gameSlug(await attribute(card, selector, 'href'))
  if (!slug || !eligible({ slug })) return
  const [name, art, viewers] = await Promise.all([
    text(card, 'h2, h3, [data-a-target="tw-card-title"]'), attribute(card, selector + ' img', 'src'),
    text(card, 'p.game-card__ellipsis, p', 40),
  ])
  const cover = image(art)
  if (!name || !cover) return
  return { name, slug, cover, viewers: count(viewerCount(viewers)), tags: [] }
}

/** A proportional cue is approximate. Missing, invalid and completed cues start at the beginning. */
export const resumeCue = (duration: string, position: string | null, max: string | null) => {
  const size = durationSeconds(duration)
  const value = Number(position)
  if (!size || !position || !/^\d+(?:\.\d+)?$/.test(position) || max !== '100' || value <= 0 || value >= 100) return
  const seconds = Math.floor(size * value / 100)
  if (seconds > 0 && seconds < size) return { seconds, progress: value }
}

const recording = async (card: Card, lang: string | null): Promise<FollowedVideo | undefined> => {
  const link = card.locator(preview).first()
  const dest = target(await link.getAttribute('href', readOptions))
  if (dest?.kind !== 'video') return
  const gameLink = '[data-a-target="preview-card-game-link"]'
  const author = 'a[data-a-target="preview-card-channel-link"]'
  const [title, href, game] = await Promise.all([text(card, 'h4', 200), attribute(card, gameLink, 'href'), text(card, gameLink)])
  const slug = gameSlug(href)
  if (!title || !eligible({ slug: slug || game })) return
  const bar = '[role="progressbar"][aria-valuemin="0"]'
  const [label, login, photo, picture, position, total, { duration, views, date }] = await Promise.all([
    channelLabel(card, author, 60), attribute(card, author, 'href'), attribute(card, '.preview-card-avatar img', 'src'),
    attribute(link, 'img', 'src'), attribute(link, bar, 'aria-valuenow'), attribute(link, bar, 'aria-valuemax'),
    recordingStats(link, lang),
  ])
  const owner = target(login)
  const cue = resumeCue(duration, position, total)
  return {
    target: { ...dest, seconds: cue?.seconds ?? dest.seconds }, progress: cue?.progress, continueWatching: !!cue,
    title, name: label.name, ...(label.verified && { verified: true, verifiedAt: label.verifiedAt }), avatar: avatar(photo),
    channel: owner?.kind === 'live' ? owner.id : undefined,
    game, gameSlug: slug, thumbnail: image(picture), duration: durationSeconds(duration) ? duration : '', views, date,
  }
}

// Twitch mounts more followed channels when its last row enters view. Every
// Show more opens a fresh document, so reach the requested offset there too.
const revealFollows = async (viewport: HTMLIFrameElement, cards: Card, count: number, offset: number, limit: number, signal: AbortSignal) => {
  const width = viewport.clientWidth
  const end = offset + limit
  let idle = 0
  for (let i = 0; count <= end && idle < 16 && i < 32; i++) {
    signal.throwIfAborted()
    const height = Math.min(20000, 1800 + i * 1200)
    viewport.style.height = height + 'px'
    viewport.style.transformOrigin = 'top left'
    viewport.style.transform = 'scale(' + Math.min(1, innerWidth / width, innerHeight / height) + ')'
    await delay(125, signal)
    const latest = await cards.count()
    idle = latest > count ? 0 : idle + 1
    count = latest
  }
  // This offset was already seen on the preceding page. A short fresh
  // document is an incomplete read, not evidence the rest disappeared.
  if (offset && count <= offset) throw Error('Followed channels incomplete.')
}

/** Read the active tab only. An overview can also contain unrelated recommendations. */
export const followingPage = (session: Session, tab: FollowingTab, signal: AbortSignal, offset = 0,
  first?: (page: FollowingPage) => void, onSidebar?: (rail: AccountRail) => void, limit = tab === 'overview' ? 48 : 24) =>
  directoryPage<FollowingPage>(session, { kind: 'following', tab }, signal, async (frame, active, attempt, viewport) => {
    const page: FollowingPage = { channels: [], games: [], videos: [], account: {} }
    const overview = tab === 'overview'
    const selector = tab === 'live' ? 'main ' + online : tab === 'channels' ? 'main .user-card a:has(strong)'
      : tab === 'games' ? 'main .game-card:has([data-a-target="tw-box-art-card-link"])' : tab === 'videos' ? videoCards : liveShelf
    const cards = frame.locator(selector)
    const [count, hasVideos, hasRecommendations] = await Promise.all([
      cards.count(), overview && frame.locator(videoCards).count(), overview && frame.locator(recommended).count(),
    ])
    // Continue watching has a request of its own, and nothing shows that it is still on its way.
    const early = attempt < 12 && (overview || tab === 'videos')
    if (!count && !hasVideos && !hasRecommendations && (early || !await frame.locator(nothing[tab]).count())) {
      // Look again until the last time, or until Twitch shows an error. After one it does not try again by itself.
      if (attempt < 30 && !await frame.locator('main [data-a-target="core-error-message"]').count()) return
      onSidebar?.(await accountRail(frame, active))
      throw Error('Twitch did not load the list.')
    }
    // These sections come from the same already authorized page. Publish the
    // first usable group without waiting for recommendations or the sidebar.
    let shown = false
    const show = (patch: Partial<FollowingPage>) => {
      if (shown || !first || offset || active.aborted) return
      shown = true
      first({ ...page, ...patch })
    }
    const readMain = async () => {
      if (count && (overview || tab === 'live')) {
        // Twitch can mount the rest of a full page only when its last row enters view.
        if (limit === Infinity && count >= 24) await revealFollows(viewport, cards, count, offset, limit, active)
        const result = await streams(cards, active, offset, limit, rows => show({ channels: unique(rows, row => row.login) }))
        page.channels = unique(result.rows, row => row.login)
        if (!overview) {
          page.next = result.next
          page.failed = result.failed
        }
        if (overview && page.channels.length) show({ channels: page.channels })
      } else if (tab === 'games') {
        const result = await batch(cards, active, category, offset, 24, rows => show({ games: unique(rows, row => row.slug) }))
        page.games = unique(result.rows, row => row.slug)
        page.next = result.next
      } else if (tab === 'channels') {
        const read = (card: Card) => channelCard(card)
        const showRows = (rows: Channel[]) => show({ channels: unique(rows, row => row.login) })
        let start = offset
        let initial: Channel[] = []
        if (count && count <= offset + 24) {
          if (!offset) {
            start = Math.min(6, count)
            initial = (await batch(cards, active, read, 0, start)).rows
            if (initial.length) showRows(initial)
          }
          await revealFollows(viewport, cards, count, offset, limit, active)
        }
        const result = await batch(cards, active, read, start, offset + 24 - start, showRows)
        page.channels = unique([...initial, ...result.rows], row => row.login)
        page.next = result.next
      }
    }
    const readVideos = async () => {
      if (!hasVideos && tab !== 'videos') return
      const videos = frame.locator(videoCards)
      // A progress bar on a recently published recording does not by itself
      // put it on Twitch's Continue Watching shelf.
      const [resume, latest, total, lang] = await Promise.all([
        frame.locator(resumeRows).count(), frame.locator(latestRows).count(), videos.count(), attribute(frame, 'html', 'lang'),
      ])
      const result = await batch(videos, active, async (card, index) => {
        const row = await recording(card, lang)
        if (row && resume + latest === total) row.continueWatching = index < resume
        return row
      }, offset, overview ? 8 : 24, rows => show({ videos: unique(rows, videoKey) }))
      page.videos = unique(result.rows, videoKey)
      if (!overview) page.next = result.next
    }
    const [rail, suggestions] = await Promise.all([
      accountRail(frame, active).then(rail => {
        active.throwIfAborted()
        onSidebar?.(rail)
        return rail
      }).catch(error => {
        if (active.aborted || isFatalFrameError(error)) throw error
        return {}
      }),
      hasRecommendations ? streams(frame.locator(recommended), active, 0, 4) : undefined,
      readMain(), readVideos(),
    ])
    page.account = rail
    if (suggestions) {
      const followed = new Set(page.channels.map(row => row.login))
      page.recommended = unique(suggestions.rows, row => row.login).filter(row => !followed.has(row.login))
    }
    return page
  })

/** A later page may overlap if Twitch reorders the directory between requests. */
export const appendFollowing = (before: FollowingPage, next: FollowingPage): FollowingPage => ({
  ...next,
  failed: before.failed || next.failed,
  channels: unique([...before.channels, ...next.channels], row => row.login),
  games: unique([...before.games, ...next.games], row => row.slug),
  videos: unique([...before.videos, ...next.videos], videoKey),
})
