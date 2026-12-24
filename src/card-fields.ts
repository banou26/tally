import type { Frame } from '@fkn/lib'
import origins from './origins.json'
import { targetOf } from './routes'

export const site = 'https://www.twitch.tv'
export const readOptions = { reason: 'Show Twitch channels and videos in Tally', timeout: 3500 }

const fatalFrameErrors = new Set([
  'AbortError', 'PermissionDeniedError', 'LocatorDeniedError',
  'LocatorInvalidError', 'LocatorUnsupportedError', 'BackgroundStoppedError',
])

/** Errors that must stop a frame read immediately rather than skipping a single card. */
export const isFatalFrameError = (error: unknown) => {
  if (!(error instanceof Error)) return false
  if (fatalFrameErrors.has(error.name)) return true
  const status = (error as { status?: unknown }).status
  return status === 401 || status === 403
}
export const preview = 'a[data-a-target="preview-card-image-link"]'
export type Card = ReturnType<Frame['locator']>
const mediaHosts = origins['Thumbnails, clips and Twitch emotes']

/** Keep only canonical Twitch destinations and public artwork on approved hosts. */
export const target = (href: string | null) => {
  const url = href && URL.parse(href, site)
  return url ? targetOf(url.href) : undefined
}

export const image = (src: string | null) => {
  const url = src && URL.parse(src)
  return url && url.protocol === 'https:' && mediaHosts.includes(url.host) &&
    !url.username && !url.password && !url.search && !url.hash ? url.href : ''
}

export const avatar = (src: string | null) => {
  const approved = image(src)
  return /^https:\/\/static-cdn\.jtvnw\.net\/(?:jtv_user_pictures|user-default-pictures)\/[\w./-]+\.(?:png|jpe?g|webp|avif)$/i.test(approved)
    ? approved : undefined
}

/** Categories use two URL forms. Neither a search query nor a tracking suffix becomes a route. */
export const gameSlug = (href: string | null) => {
  const url = href && URL.parse(href, site)
  if (!url || url.origin !== site || url.username || url.password) return
  const slug = /^\/directory\/(?:category|game)\/([^/]+)\/?$/.exec(url.pathname)?.[1]
  if (!slug) return
  try {
    const name = decodeURIComponent(slug)
    if (/^[\p{L}\p{N}_-]{1,130}$/u.test(name)) return name
  } catch { /* Ignore malformed category links. */ }
}

export const text = async (card: Card, selector: string, max = 140) => {
  const match = card.locator(selector)
  return await match.count() ? (await match.first().textContent(readOptions)).trim().slice(0, max) : ''
}

export const attribute = async (scope: Pick<Frame, 'locator'>, selector: string, key: string) => {
  const match = scope.locator(selector)
  return await match.count() ? match.first().getAttribute(key, readOptions) : null
}

/** Following and channel video cards use the same duration, view count
 * and age labels. Prefer an exact timestamp over the localized display. */
export const recordingStats = async (card: Card, link: Card) => {
  const stats = link.locator('.tw-media-card-stat')
  const [timestamp, count] = await Promise.all([attribute(card, 'time[datetime]', 'datetime'), stats.count()])
  const labels = await Promise.all(Array.from({ length: Math.min(3, count) }, (_, i) => stats.nth(i).textContent(readOptions)))
  const [duration = '', views = '', age = ''] = labels.map(value => value.trim().slice(0, 54))
  const date = timestamp && /^\d{4}-\d\d-\d\dT/.test(timestamp) && Number.isFinite(Date.parse(timestamp))
    ? new Date(timestamp).toISOString() : age
  return { duration, views, date }
}

const verifiedBadgePath = /^M10 2 6 1 2 2 1 6(?=[a-zA-Z\s,]|$)/

const isVerifiedSvg = (ariaLabel: string | null, role: string | null, title: string, pathD: string | null) =>
  (ariaLabel !== null && /\bverified\b/i.test(ariaLabel)) ||
  (pathD !== null && verifiedBadgePath.test(pathD.trim())) ||
  (role === 'img' && title.length > 0)

type ChannelLabel = { name: string, verified: boolean, verifiedAt?: number[] }

/** SVG titles are included in textContent, even between co-streamers. Match
 * them from the end so a channel actually named Verified keeps its name. */
export const parseChannelLabel = (raw: string, badgeTitle: string | string[] = '', verified = false, max = 60): ChannelLabel => {
  const text = raw.trim()
  if (!verified) return { name: text.slice(0, max), verified }
  const titles = typeof badgeTitle === 'string' ? [badgeTitle] : badgeTitle
  const marks: { start: number, end: number }[] = []
  let before = text.length
  for (const value of titles.toReversed()) {
    const title = value.trim()
    if (!title) continue
    const start = text.slice(0, before).lastIndexOf(title)
    if (start < 0) continue
    marks.unshift({ start, end: start + title.length })
    before = start
  }
  let name = ''
  let cursor = 0
  const positions: number[] = []
  for (const mark of marks) {
    name += text.slice(cursor, mark.start)
    const end = name.trimEnd().length
    if (end && end <= max && positions.at(-1) !== end) positions.push(end)
    cursor = mark.end
  }
  name = (name + text.slice(cursor)).trimEnd().slice(0, max)
  const joined = positions.length > 1 || positions.length === 1 && positions[0] !== name.length
  return { name, verified, ...(joined && { verifiedAt: positions }) }
}

const readBadgeInfo = async (element: Card, svgCount?: number) => {
  const count = svgCount ?? await element.locator('svg').count()
  if (!count) return []
  const svgs = element.locator('svg')
  const checks = Array.from({ length: Math.min(count, 4) }, async (_, i) => {
    const svg = i ? svgs.nth(i) : svgs.first()
    const [ariaLabel, role, title, pathD] = await Promise.all([
      svg.getAttribute('aria-label', readOptions),
      svg.getAttribute('role', readOptions),
      text(svg, 'title', 60),
      attribute(svg, 'path', 'd'),
    ])
    return isVerifiedSvg(ariaLabel, role, title, pathD) ? title : undefined
  })
  return (await Promise.all(checks)).filter(title => title !== undefined)
}

/** Report whether a locator contains a Twitch verified partner SVG badge. */
export const hasVerifiedBadge = async (element: Card) => (await readBadgeInfo(element)).length > 0

/** Read channel name text and strip any embedded verified badge SVG title text. */
export const channelLabel = async (scope: Card, selector?: string, max = 60): Promise<ChannelLabel> => {
  let element = scope
  if (selector) {
    const match = scope.locator(selector)
    if (!await match.count()) return { name: '', verified: false }
    element = match.first()
  }
  const [raw, svgCount] = await Promise.all([
    element.textContent(readOptions),
    element.locator('svg').count(),
  ])
  if (!svgCount) return parseChannelLabel(raw, '', false, max)
  const titles = await readBadgeInfo(element, svgCount)
  return parseChannelLabel(raw, titles, titles.length > 0, max)
}

/** Work in small batches so aborting a page change stops the remaining bridge calls. `failed` means that a card gave no answer. */
export const batch = async <T>(
  cards: Card, signal: AbortSignal, read: (card: Card, index: number) => Promise<T | undefined>, offset = 0, limit = 24,
  first?: (rows: T[]) => void,
) => {
  signal.throwIfAborted()
  const count = await cards.count()
  const end = Math.min(offset + limit, count)
  const rows: T[] = []
  let failed = false
  for (let i = offset; i < end; i += 6) {
    signal.throwIfAborted()
    const page = Array.from({ length: Math.min(6, end - i) }, async (_, n) => {
      try {
        return await read(cards.nth(i + n), i + n)
      } catch (error) {
        if (signal.aborted || isFatalFrameError(error)) throw error
        failed = true
      }
    })
    const results = await Promise.all(page)
    signal.throwIfAborted()
    for (const result of results) if (result !== undefined) rows.push(result)
    // Publish one immutable first screen. Later batches keep filling their
    // own array, without making the page redraw after every card.
    if (first && i === 0 && i + 6 < end && rows.length) first(rows.slice())
  }
  return { rows, failed, next: end < count ? end : undefined }
}
