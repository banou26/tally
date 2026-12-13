import type { Frame } from '@fkn/lib'
import origins from './origins.json'
import { targetOf } from './routes'

export const site = 'https://www.twitch.tv'
export const readOptions = { reason: 'Show Twitch channels and videos in Tally', timeout: 1800 }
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

/** Work in small batches so aborting a page change stops the remaining bridge calls. */
export const batch = async <T>(
  cards: Card, signal: AbortSignal, read: (card: Card, index: number) => Promise<T | undefined>, offset = 0, limit = 24,
) => {
  signal.throwIfAborted()
  const count = await cards.count()
  const end = Math.min(offset + limit, count)
  const rows: T[] = []
  for (let i = offset; i < end; i += 4) {
    signal.throwIfAborted()
    const page = Array.from({ length: Math.min(4, end - i) }, (_, n) => read(cards.nth(i + n), i + n))
    const results = await Promise.all(page)
    signal.throwIfAborted()
    for (const result of results) if (result !== undefined) rows.push(result)
  }
  return { rows, next: end < count ? end : undefined }
}
