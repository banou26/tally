import type { Frame } from '@fkn/lib'
import type { Session } from './auth'
import type { Target } from './routes'

import { accountStatus, allowed, bounded, directoryFrame } from './auth'
import { delay } from './delay'
import type { Card } from './card-fields'
import { attribute, avatar, batch, channelLabel, gameSlug, image, isFatalFrameError, preview, readOptions, site, target, text } from './card-fields'
import { count, eligible, viewerCount, viewsCount, type Chapter } from './catalog'
import { desktopTwitch, targetOf } from './routes'

/** A single card from the directory, the viewer's follows or a search result. */
export type Channel = {
  id?: string
  login: string
  name: string
  thumbnail: string
  live: boolean
  title: string
  game: string
  viewers: string
  avatar?: string
  color?: string
  description?: string
  language?: string
  tags?: string[]
  gameSlug?: string
  verified?: boolean
  verifiedAt?: number[]
  subscribable?: boolean
  mature?: boolean
  startedAt?: string
  banner?: string
  offlineImage?: string
  followers?: number
  joined?: string
}

/** A recording or clip that Twitch lists on the selected channel. */
export type Recording = {
  target: Exclude<Target, { kind: 'live' }>
  channel?: string
  chapters?: Chapter[]
  title: string
  thumbnail: string
  duration: string
  date?: string
  views?: string
}

/** A list request names a Twitch view. Callers cannot supply an arbitrary URL. */
export type Listing = { kind: 'live' } | { kind: 'following', tab?: FollowingTab } | { kind: 'search', query: string }
/** The channel's video or clip tab. */
export type Library = { kind: 'videos' | 'clips', login: string }

export const followingTabs = { overview: 'Overview', live: 'Live', videos: 'Videos', games: 'Categories', channels: 'Channels' } as const
export type FollowingTab = keyof typeof followingTabs
type DirectoryView = Listing | Library

const clipLink = 'a:is([href*="/clip/"], [href^="https://clips.twitch.tv/"])'
const emptyList = {
  // The same graphic offers an all-time link when the chosen period alone is empty.
  clips: 'main img[src*="/pinned-clips/clip.svg"] + div:not(:has(a[href*="range=all"])) strong',
  videos: 'main [data-test-selector="no-videos"]',
  search: 'main .no-search-results',
}
const channelName = 'p[data-a-target="preview-card-channel-link"], a[data-a-target="preview-card-channel-link"]:not(:has(h4))'
const gameName = '[data-a-target="preview-card-game-link"]'
const liveResult = 'search-result-live-channel__name'
const offlineResult = 'search-result-offline-channel__name'

/** Fixed destinations keep navigation in Twitch's web client, which performs its own account requests. */
export const address = (view: DirectoryView) => {
  if (view.kind === 'following') {
    const tab = view.tab ?? 'live'
    if (!Object.hasOwn(followingTabs, tab)) throw Error('Unknown Following view.')
    return site + '/directory/following' + (tab === 'overview' ? '' : '/' + tab)
  }
  if (view.kind === 'live') return site + '/directory/all'
  if (view.kind === 'search') {
    const query = view.query.trim()
    if (!query) throw Error('Enter a channel.')
    return site + '/search?' + new URLSearchParams({ term: query, type: 'channels' })
  }
  if (!/^[a-z0-9_]{1,25}$/.test(view.login) || targetOf(view.login)?.kind !== 'live') throw Error('Invalid channel.')
  return site + '/' + view.login + (view.kind === 'videos' ? '/videos?filter=archives&sort=time' : '/clips?filter=clips&range=all')
}

const cardSelector = (view: Listing | Library) => {
  if (view.kind === 'search') return `main :is([data-test-selector="${liveResult}"],[data-test-selector="${offlineResult}"]):has(a[href])`
  if (view.kind === 'videos') return 'main [data-a-target^="video-tower-card-"] article'
  // The preview link carries the duration and its image alt carries the title, even without a card wrapper.
  if (view.kind === 'clips') return 'main ' + clipLink + ':has(img)'
  return 'main article:has(' + preview + ')'
}

const tags = async (card: Card) => {
  const list = card.locator('a.tw-tag[href*="/directory/all/tags/"]')
  const total = Math.min(3, await list.count())
  const values = await Promise.all(Array.from({ length: total }, (_, i) => (i ? list.nth(i) : list.first()).textContent(readOptions)))
  return [...new Set(values.map(value => value.trim()).filter(value => /^[^:/?&=]{1,34}$/.test(value)))]
}

/** Finds the day in "25. Dez. 2026". Twitch writes it the way the browser does, in the language of its page. */
export const writtenDay = (text: string, lang?: string | null) => {
  // An Arabic page says ar-SA, which has digits and a calendar of its own, but its dates are in plain Arabic.
  const { format } = new Intl.DateTimeFormat(lang?.replace('ar-SA', 'ar'), { year: 'numeric', month: 'short', day: 'numeric' })
  const day = new Date()
  day.setHours(12, 0, 0, 0)
  // Far enough back for the first recordings on Twitch.
  for (let i = 0; i < 6000; i++) {
    if (format(day) === text) return day.toISOString()
    day.setDate(day.getDate() - 1)
  }
}

/** Following and channel video cards show the same length and view count, and the title of their picture is the day. */
export const recordingStats = async (link: Card, lang: string | null) => {
  const stats = link.locator('.tw-media-card-stat')
  const [day, count] = await Promise.all([attribute(link, 'img', 'title'), stats.count()])
  const [duration = '', views = ''] = await Promise.all(
    Array.from({ length: Math.min(2, count) }, (_, i) => stats.nth(i).textContent(readOptions)))
  return { duration: duration.trim(), views: viewsCount(viewerCount(views)), date: day ? writtenDay(day, lang) : undefined }
}

const readCard = async (card: Card, view: Listing | Library, lang: string | null = null): Promise<Channel | Recording | undefined> => {
  const anchor = view.kind === 'search' ? card.locator('a[href]').first() : view.kind === 'clips' ? card : card.locator(preview).first()
  const destination = target(await anchor.getAttribute('href', readOptions))
  if (!destination) return
  if (view.kind === 'search') {
    if (destination.kind !== 'live') return
    const [{ name, verified, verifiedAt }, marker] = await Promise.all([
      channelLabel(anchor, undefined, 60), card.getAttribute('data-test-selector', readOptions),
    ])
    return {
      login: destination.id, name: name || destination.id, thumbnail: '', live: marker === liveResult, game: '', title: '', viewers: '',
      ...(verified && { verified: true, verifiedAt }),
    }
  }
  if (view.kind === 'videos' || view.kind === 'clips') {
    if (destination.kind === 'live' || (destination.kind === 'video') !== (view.kind === 'videos')) return
    const [src, title, stats] = await Promise.all([
      attribute(anchor, 'img', 'src'),
      view.kind === 'clips' ? attribute(anchor, 'img', 'alt') : attribute(card, 'h4', 'title'),
      view.kind === 'videos' ? recordingStats(anchor, lang) : text(anchor, '.tw-media-card-stat').then(duration => ({ duration })),
    ])
    return { title: title || '', thumbnail: image(src), target: destination, ...stats }
  }
  if (destination.kind !== 'live') return
  // The outer link wraps both a heading and a nested channel name on signed-in pages.
  const [src, title, stat, label, game, href, pictureURL, labels] = await Promise.all([
    attribute(anchor, 'img', 'src'), attribute(card, 'h4', 'title'), text(anchor, '.tw-media-card-stat'),
    channelLabel(card, channelName, 60), text(card, gameName), attribute(card, gameName, 'href'),
    attribute(card, ':is([data-test-selector="preview-card-avatar"], .preview-card-avatar) img', 'src'), tags(card),
  ])
  const base = { title: title || '', thumbnail: image(src) }
  const slug = gameSlug(href)
  if (!eligible({ slug: slug || game })) return
  return { ...base, login: destination.id, name: label.name || destination.id, viewers: count(viewerCount(stat)), game, live: true,
    ...(label.verified && { verified: true, verifiedAt: label.verifiedAt }), ...(slug && { gameSlug: slug }), ...(labels.length && { tags: labels }), avatar: avatar(pictureURL) }
}

/** Read visible card fields with FKN's site-data permission, in small batches to bound bridge traffic. */
export const readCards = async (frame: Frame, view: Listing | Library, signal: AbortSignal, first?: (rows: Channel[]) => void) => {
  signal.throwIfAborted()
  if (view.kind === 'clips') {
    // Portrait cards attach the image URL after entering the viewport. Never hold a list for offscreen rows.
    const pending = frame.locator('main ' + clipLink + ' img:not([src]):not([srcset])')
    for (const ms of [120, 180, 260]) {
      if (!await pending.count()) break
      await delay(ms, signal)
    }
  }
  const cards = frame.locator(cardSelector(view))
  const lang = view.kind === 'videos' ? await attribute(frame, 'html', 'lang') : null
  const { rows } = await batch(cards, signal, card => readCard(card, view, lang), 0, 24, first && (items => {
    const channels = items.filter(row => 'login' in row)
    if (channels.length) first([...new Map(channels.map(row => [row.login, row])).values()])
  }))
  return [...new Map(rows.map(row => ['login' in row ? row.login : row.target.id, row])).values()]
}

/** Read live cards from one chosen shelf. Recommendations outside it remain separate. */
export const streams = (cards: Card, signal: AbortSignal, offset: number, limit: number, first?: (rows: Channel[]) => void) =>
  batch(cards, signal, async card => {
    const row = await readCard(card, { kind: 'live' })
    return row && 'login' in row ? row : undefined
  }, offset, limit, first)

/** Use one consented document per view. Return undefined only while Twitch is still mounting that view. */
export const directoryPage = async <T>(
  session: Session, view: DirectoryView, cancel: AbortSignal,
  sample: (frame: Frame, signal: AbortSignal, attempt: number, viewport: HTMLIFrameElement) => Promise<T | undefined>,
) => {
  const url = address(view)
  const closed = new AbortController()
  const active = AbortSignal.any([session.signal, cancel, closed.signal])
  active.throwIfAborted()
  const iframe = directoryFrame('Twitch directory')
  try {
    return await bounded(active, 75_000, async signal => {
      const frame = await session.attach(iframe, () => closed.abort(), { automatic: true })
      signal.throwIfAborted()
      const allow = await allowed(frame, signal, 'storage', readOptions.reason)
      signal.throwIfAborted()
      if (!allow) throw Object.assign(Error('Twitch access declined.'), { status: 403 })
      await frame.goto(desktopTwitch(url), { waitUntil: 'commit', timeout: 30_000 })
      let ready = 0
      while (ready < 30) {
        signal.throwIfAborted()
        let state: Awaited<ReturnType<typeof accountStatus>> = 'pending'
        try {
          state = await accountStatus(frame)
        } catch (error) {
          signal.throwIfAborted()
          if (isFatalFrameError(error)) throw error
        }
        if (state === 'guest') throw Object.assign(Error('Twitch session ended.'), { status: 401 })
        if (state === 'connected') {
          const result = await sample(frame, signal, ++ready, iframe)
          signal.throwIfAborted()
          if (result !== undefined) return result
        }
        await delay(400, signal)
      }
      throw Error('Twitch did not finish loading the list.')
    })
  } finally {
    iframe.remove()
    closed.abort()
  }
}

/** Only open the channel tab the viewer has chosen. */
export const recordings = (session: Session, view: Library, signal: AbortSignal) =>
  directoryPage(session, view, signal, async (frame, active) => {
    const rows = await readCards(frame, view, active)
    if (rows.length || await frame.locator(emptyList[view.kind]).count()) return rows.filter(row => 'target' in row)
  })

/** Read a connected directory without issuing a second navigation to load the sidebar. */
export const channels = <T>(session: Session, view: Listing, signal: AbortSignal, sidebar: (frame: Frame, active: AbortSignal) => Promise<T>,
  first?: (rows: Channel[]) => void, onSidebar?: (rail: T) => void) =>
  directoryPage(session, view, signal, async (frame, active, attempt) => {
    // Wait for the selected surface before reading its sidebar. Once the
    // page exists, neither its cards nor its account menu depends on the other.
    if (!await frame.locator(cardSelector(view)).count() &&
      (view.kind === 'search' ? !await frame.locator(emptyList.search).count() : attempt < 12)) return
    const [rows, account] = await Promise.all([
      readCards(frame, view, active, first),
      sidebar(frame, active).then(rail => {
        active.throwIfAborted()
        onSidebar?.(rail)
        return rail
      }),
    ])
    if (!rows.length) {
      if (view.kind === 'search' ? !await frame.locator(emptyList.search).count() :
        attempt < 12 || !await frame.locator('main').count()) return
    }
    return { channels: rows.filter(row => 'login' in row), account }
  })
