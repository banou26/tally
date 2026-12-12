import type { Target } from '../routes'
import { twitchLink } from '../routes'
import type { MediaFetch } from './request'
import { mediaRequest, readBytes } from './request'

/** A media resource to play in this tab. Keep the address out of navigation, parties and logs. */
export type Source = { url: string, type: 'hls' | 'mp4' }

const watchHosts = new Set(['www.twitch.tv', 'twitch.tv', 'clips.twitch.tv'])
const mediaHost = (url: URL) => /\.(?:jtvnw\.net|ttvnw\.net|twitchcdn\.net|twitch\.tv)$/.test(url.hostname)
  && !watchHosts.has(url.hostname) && url.hostname !== 'player.twitch.tv'

const publicUrl = (url: URL) => url.protocol === 'https:' && !url.username && !url.password && !url.port
  && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) && !/\.(?:local|localdomain|localhost|internal|lan|home|arpa)$/i.test(url.hostname)

/** Only a direct media link supplied by the viewer or the broadcaster can select a second origin. */
export const sourceLink = (value: string): Source | undefined => {
  const url = URL.parse(value)
  if (!url || !publicUrl(url) || watchHosts.has(url.hostname) || url.hostname === 'player.twitch.tv') return
  url.hash = ''
  if (/\.m3u8$/i.test(url.pathname)) return { type: 'hls', url: url.href }
  if (/\.mp4$/i.test(url.pathname)) return { type: 'mp4', url: url.href }
}

/** Resolve an authorized media origin by public target ID, never by viewer identity. */
export const channelSource = (target: Target, origin: string): Source => {
  const base = URL.parse(origin)
  if (!base || !publicUrl(base) || base.pathname !== '/' || base.search || base.hash) throw Error('Invalid media origin.')
  const suffix = target.kind === 'clip' ? '.mp4' : '.m3u8'
  const source = sourceLink(base.origin + '/' + target.kind + '/' + encodeURIComponent(target.id) + suffix)
  if (!source) throw Error('Unsupported media origin.')
  return source
}

/** Off-origin HLS references stay within the Twitch media hosts or the explicit source's own origin. */
export const sourceRequest = (send: MediaFetch, source: Source) => {
  const base = new URL(source.url)
  return mediaRequest(send, url => url.origin === base.origin || (mediaHost(base) && mediaHost(url)))
}

const publishedSource = (markup: string, base: string) => {
  // A disconnected template keeps scripts and subresources inert while reading published video tags.
  const template = document.createElement('template')
  template.innerHTML = markup
  const rawPoster = template.content.querySelector('meta[property="og:image"]')?.getAttribute('content')
  const cover = rawPoster && URL.parse(rawPoster, base)
  const poster = cover && publicUrl(cover) && mediaHost(cover) ? cover.href : undefined
  const accepted = (value: string | null) => {
    const link = value && URL.parse(value, base)
    if (link && mediaHost(link)) return sourceLink(link.href)
  }
  for (const node of template.content.querySelectorAll(
    'meta[property="og:video"],meta[property="og:video:url"],meta[property="og:video:secure_url"],' +
    'meta[name="twitter:player:stream"],link[type*="mpegurl" i],video[src],video source[src]',
  )) {
    const source = accepted(node.getAttribute('content') ?? node.getAttribute('href') ?? node.getAttribute('src'))
    if (source) return { source, poster }
  }
  for (const script of template.content.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(script.textContent ?? '')
      const objects = Array.isArray(data) ? data : data?.['@graph'] ?? [data]
      for (const entry of objects) {
        if (entry?.['@type'] !== 'VideoObject' || typeof entry.contentUrl !== 'string') continue
        const source = accepted(entry.contentUrl)
        if (source) return { source, poster }
      }
    } catch {
      // A page may contain unrelated or incomplete structured data.
    }
  }
  return { source: undefined, poster }
}

/** Prefer the configured delivery origin. A public watch page may advertise media or only an external player. */
export const watchSource = async (target: Target, send: MediaFetch, signal: AbortSignal) => {
  const configured = import.meta.env.VITE_TALLY_MEDIA_ORIGIN
  if (configured) return { source: channelSource(target, configured), poster: undefined }
  const request = mediaRequest(send, url => watchHosts.has(url.hostname))
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  const { response, url } = await request(twitchLink(target), deadline)
  const data = await readBytes(response, deadline, 1024 * 1024)
  return publishedSource(new TextDecoder().decode(data), url)
}

/** Only load a published poster as a bounded image. A video request cancels the poster read. */
export const watchPoster = async (address: string, send: MediaFetch, signal: AbortSignal) => {
  const request = mediaRequest(send, mediaHost)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(7000)])
  const { response } = await request(address, deadline)
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (!type || !['image/jpeg', 'image/png', 'image/avif', 'image/webp'].includes(type)) {
    await response.body?.cancel()
    return
  }
  const bytes = await readBytes(response, deadline, 3 * 1024 * 1024)
  deadline.throwIfAborted()
  const poster = URL.createObjectURL(new Blob([bytes], { type }))
  signal.addEventListener('abort', () => URL.revokeObjectURL(poster), { once: true })
  return poster
}
