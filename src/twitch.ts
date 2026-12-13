import type { Frame } from '@fkn/lib'
import type { Session } from './auth'
import type { Target } from './routes'

import { accountStatus, directoryFrame, frameTask } from './auth'
import { delay } from './delay'
import origins from './origins.json'
import { targetOf } from './routes'

/** A single card from the directory, the viewer's follows or a search result. */
export type Channel = {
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
  tags?: string[]
  gameSlug?: string
  verified?: boolean
  startedAt?: string
}

/** A recording or clip that Twitch lists on the selected channel. */
export type Recording = {
  target: Exclude<Target, { kind: 'live' }>
  title: string
  thumbnail: string
  duration: string
}

/** A list request names a Twitch view. Callers cannot supply an arbitrary URL. */
export type Listing = { kind: 'live' } | { kind: 'following' } | { kind: 'search', query: string }
/** The channel's video or clip tab. */
export type Library = { kind: 'videos' | 'clips', login: string }

const site = 'https://www.twitch.tv'
const mediaHosts = origins['Thumbnails, clips and Twitch emotes']
const readOptions = { reason: 'Show Twitch channels and videos in Tally', timeout: 1800 }
const preview = 'a[data-a-target="preview-card-image-link"]'
const clipLink = 'a:is([href*="/clip/"], [href^="https://clips.twitch.tv/"])'
const emptyList = {
  // The same graphic offers an all-time link when the chosen period alone is empty.
  clips: 'main img[src*="/pinned-clips/clip.svg"] + div:not(:has(a[href*="range=all"])) strong',
  videos: 'main [data-test-selector="no-videos"]',
  search: 'main .no-search-results',
}
const channelName = '[data-a-target="preview-card-channel-link"]'
const liveResult = '[data-test-selector="search-result-live-channel__name"] a[href]'
const offlineResult = '[data-test-selector="search-result-offline-channel__name"] a[href]'

/** Fixed destinations keep navigation in Twitch's web client, which performs its own account requests. */
export const address = (view: Listing | Library) => {
  if (view.kind === 'live') return site + '/directory/all'
  if (view.kind === 'following') return site + '/directory/following/live'
  if (view.kind === 'search') {
    const query = view.query.trim()
    if (!query) throw Error('Enter a channel.')
    return site + '/search?' + new URLSearchParams({ term: query, type: 'channels' })
  }
  if (!/^[a-z0-9_]{1,25}$/.test(view.login) || targetOf(view.login)?.kind !== 'live') throw Error('Invalid channel.')
  return site + '/' + view.login + (view.kind === 'videos' ? '/videos?filter=archives&sort=time' : '/clips?filter=clips&range=all')
}

const target = (href: string | null) => {
  const url = href && URL.parse(href, site)
  return url ? targetOf(url.href) : undefined
}

const image = (src: string | null) => {
  const url = src && URL.parse(src)
  return url && url.protocol === 'https:' && mediaHosts.includes(url.host) && !url.username && !url.password ? url.href : ''
}

const cardSelector = (view: Listing | Library) => {
  if (view.kind === 'search') return 'main :is(' + liveResult + ', ' + offlineResult + ')'
  if (view.kind === 'videos') return 'main [data-a-target^="video-tower-card-"] article'
  // The preview link carries the duration and its image alt carries the title, even without a card wrapper.
  if (view.kind === 'clips') return 'main ' + clipLink + ':has(img)'
  return 'main article:has(' + preview + ')'
}

type Card = ReturnType<Frame['locator']>

const text = async (card: Card, selector: string) => {
  const match = card.locator(selector)
  return await match.count() ? (await match.first().textContent(readOptions)).trim() : ''
}

const readCard = async (card: Card, view: Listing | Library): Promise<Channel | Recording | undefined> => {
  const anchor = view.kind === 'search' || view.kind === 'clips' ? card : card.locator(preview).first()
  const destination = target(await anchor.getAttribute('href', readOptions))
  if (!destination) return
  if (view.kind === 'search') {
    if (destination.kind !== 'live') return
    const name = (await anchor.textContent(readOptions)).trim()
    return { login: destination.id, name: name || destination.id, thumbnail: '', live: false, game: '', title: '', viewers: '' }
  }
  const picture = anchor.locator('img')
  const heading = view.kind === 'clips' ? picture : card.locator('h4')
  const [src, title, stat] = await Promise.all([
    await picture.count() ? picture.first().getAttribute('src', readOptions) : null,
    await heading.count() ? heading.first().getAttribute(view.kind === 'clips' ? 'alt' : 'title', readOptions) : null,
    text(anchor, '.tw-media-card-stat'),
  ])
  const base = { title: title || '', thumbnail: image(src) }
  if (view.kind === 'videos' || view.kind === 'clips') {
    if (destination.kind === 'live' || (destination.kind === 'video') !== (view.kind === 'videos')) return
    return { ...base, target: destination, duration: stat }
  }
  if (destination.kind !== 'live') return
  const [name, game] = await Promise.all([text(card, channelName), text(card, '[data-a-target="preview-card-game-link"]')])
  return { ...base, login: destination.id, name: name || destination.id, viewers: stat, game, live: true }
}

/** Read visible card fields with FKN's site-data permission, in small batches to bound bridge traffic. */
export const readCards = async (frame: Frame, view: Listing | Library, signal: AbortSignal) => {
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
  const limit = Math.min(24, await cards.count())
  const rows = new Map<string, Channel | Recording>()
  for (let i = 0; i < limit; i += 4) {
    signal.throwIfAborted()
    const batch = Array.from({ length: Math.min(4, limit - i) }, (_, offset) => readCard(cards.nth(i + offset), view))
    const entries = await Promise.all(batch)
    signal.throwIfAborted()
    for (const row of entries) {
      if (row) rows.set('login' in row ? row.login : row.target.id, row)
    }
  }
  return [...rows.values()]
}

const snapshot = async (frame: Frame, view: Listing | Library, signal: AbortSignal) => {
  const url = address(view)
  // Ask once before loading a Twitch document or starting concurrent card reads.
  const [grant] = await frame.requestPermissions([{ category: 'storage', reason: readOptions.reason }])
  signal.throwIfAborted()
  if (!grant?.allow) throw Object.assign(Error('Twitch access declined.'), { status: 403 })
  await frame.goto(url, { waitUntil: 'commit', timeout: 25_000 })
  let ready = 0
  while (true) {
    signal.throwIfAborted()
    const state = await accountStatus(frame)
    if (state === 'guest') throw Object.assign(Error('Twitch session ended.'), { status: 401 })
    if (state === 'connected') {
      const rows = await readCards(frame, view, signal)
      if (rows.length) return rows
      if (view.kind === 'live' || view.kind === 'following') {
        if (await frame.locator('main').count() && ++ready >= 12) return []
      } else {
        if (await frame.locator(emptyList[view.kind]).count()) return []
        if (++ready >= 30) throw Error('Twitch did not finish loading the list.')
      }
    }
    await delay(400, signal)
  }
}

const read = async (session: Session, view: Listing | Library, cancel: AbortSignal) => {
  const closed = new AbortController()
  const signal = AbortSignal.any([session.signal, cancel, closed.signal, AbortSignal.timeout(45_000)])
  signal.throwIfAborted()
  const iframe = directoryFrame('Twitch directory')
  try {
    return await frameTask(signal, async () => {
      const frame = await session.attach(iframe, () => closed.abort())
      signal.throwIfAborted()
      return snapshot(frame, view, signal)
    })
  } finally {
    iframe.remove()
    closed.abort()
  }
}

/** Make a single directory request through the connected Twitch page. */
export const channels = async (session: Session, view: Listing, signal: AbortSignal) =>
  (await read(session, view, signal)).filter(row => 'login' in row)

/** Only open the channel tab the viewer has chosen. */
export const recordings = async (session: Session, view: Library, signal: AbortSignal) =>
  (await read(session, view, signal)).filter(row => 'target' in row)
