import { AbortSignal } from '@banou/ponyfill'
import type { Target } from '../routes'
import { delay } from '../delay'
import { desktopTwitch, twitchLink } from '../routes'
import type { MediaFetch } from './request'
import { watchDetails, type WatchDetails } from './details'
import { extractArchiveLocation, isRecordingHost, rewriteMutedPlaylist, type ArchiveLocation } from './cdn-archive'
import { MediaError, mediaRequest, readBytes } from './request'
import { currentRead, directSource, liveRequest, liveRoot, PlaybackMissing, PlaybackRefused, recordingRoot, RecordingRestricted, twitchSource } from './twitch'

/** A media resource to play in this tab. Keep the address out of navigation, parties and logs. */
export type Source = {
  url: string
  type: 'hls' | 'mp4'
  /** Only the selected viewer’s authorized VOD variants or a resolved CloudFront archive master. */
  recordingMaster?: string
  /** True when `recordingMaster` points to public CloudFront archive playlists rather than a private grant. */
  cdnArchive?: boolean
  /** Optional direct clip renditions returned alongside the clip playback grant. */
  qualities?: { label: string, height: number, url: string }[]
  /** Independent access decision for the picture during a break: the same channel's simultaneous stream, or the
   * running broadcast's public recording if `recorded` asks for it. That one fails where the channel keeps none. */
  preview?: (signal: AbortSignal, recorded?: boolean) => Promise<Source>
}

const watchHosts = new Set(['www.twitch.tv', 'twitch.tv', 'clips.twitch.tv'])
const mediaHost = (url: URL) => /\.(?:jtvnw\.net|ttvnw\.net|twitchcdn\.net|twitch\.tv)$/.test(url.hostname)
  && !watchHosts.has(url.hostname) && url.hostname !== 'player.twitch.tv'

const publicUrl = (url: URL) => url.protocol === 'https:' && !url.username && !url.password && !url.port
  && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) && !/\.(?:local|localdomain|localhost|internal|lan|home|arpa)$/i.test(url.hostname)

const mediaType = (mime: string | null) => {
  const value = mime?.split(';')[0]?.trim().toLowerCase()
  if (value === 'video/mp4') return 'mp4'
  if (value && /^(?:audio|application)\/(?:x-|vnd\.apple\.)?mpegurl$/.test(value)) return 'hls'
}

/** Parse a direct HTTPS media address. Only a publisher's declared MIME type can replace the suffix. */
export const sourceLink = (value: string, mime: string | null = null): Source | undefined => {
  const url = URL.parse(value)
  if (!url || !publicUrl(url) || watchHosts.has(url.hostname) || url.hostname === 'player.twitch.tv') return
  url.hash = ''
  const suffix = /\.m3u8$/i.test(url.pathname) ? 'hls' : /\.mp4$/i.test(url.pathname) ? 'mp4' : undefined
  const declared = mediaType(mime)
  if (mime && !declared && mime !== 'application/octet-stream') return
  if (declared && suffix && declared !== suffix) return
  const type = declared ?? suffix
  if (type) return { type, url: url.href }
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

/** Limit HLS requests to the source origin and its own media delivery hosts. */
export const sourceRequest = (send: MediaFetch, source: Source) => {
  const base = new URL(source.url)
  const transport = source.url.startsWith(liveRoot) ? liveRequest(send) : send
  const read: MediaFetch = async (address, options) => {
    if (address === source.url && source.recordingMaster && (address.startsWith(recordingRoot) || source.cdnArchive)) {
      return new Response(source.recordingMaster, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } })
    }
    const response = await transport(address, options)
    const parsed = URL.parse(address)
    if (response.status === 200 && response.body && options.method !== 'HEAD' &&
      parsed && parsed.pathname.endsWith('.m3u8') && isRecordingHost(parsed.hostname)) {
      const bytes = await readBytes(response, options.signal ?? AbortSignal.timeout(30_000), 16 * 1024 * 1024)
      const rewritten = rewriteMutedPlaylist(new TextDecoder().decode(bytes))
      return new Response(rewritten, {
        status: 200,
        statusText: response.statusText,
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
      })
    }
    return response
  }
  return mediaRequest(read, url => {
    if (url.origin === base.origin) return true
    if ((source.url.startsWith(recordingRoot) || source.cdnArchive) && isRecordingHost(url.hostname)) return true
    // Mux places the master, variants and fragments on three different hosts.
    if (source.type === 'hls' && base.hostname === 'stream.mux.com') {
      return /^(?:manifest|chunk)-[a-z0-9.-]+\.mux\.com$/.test(url.hostname)
    }
    return mediaHost(base) && mediaHost(url)
  })
}

const published = (value: unknown, base: string, mime: unknown = null) => {
  if (!value || typeof value !== 'string') return
  const link = URL.parse(value, base)
  if (link && mediaHost(link)) return sourceLink(link.href, typeof mime === 'string' ? mime : null)
}

const alternate = (header: string | null, base: string) => {
  for (const link of header?.split(/,\s*(?=<)/) ?? []) {
    const parts = /^\s*<([^>]+)>(.*)$/.exec(link)
    if (!parts) continue
    const attributes = parts[2]!
    if (!/;\s*rel\s*=\s*(?:"alternate"|alternate)\s*(?:;|$)/i.test(attributes)) continue
    const mime = /;\s*type\s*=\s*"?([^;"\s]+)/i.exec(attributes)?.[1]
    const source = published(parts[1], base, mime)
    if (source) return source
  }
}

// Follow the page's video or primary object, never arbitrary recommendations in the same document.
const structuredVideo = (value: unknown, base: string, depth = 0): Source | undefined => {
  if (depth > 5 || !value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const entry of value) {
      const source = structuredVideo(entry, base, depth + 1)
      if (source) return source
    }
    return
  }
  const item = value as Record<string, unknown>
  const type = item['@type']
  if (type === 'VideoObject' || (Array.isArray(type) && type.includes('VideoObject'))) {
    const source = published(item.contentUrl, base, item.encodingFormat)
    if (source) return source
  }
  for (const key of ['@graph', 'mainEntity', 'video']) {
    const source = structuredVideo(item[key], base, depth + 1)
    if (source) return source
  }
}

const watchPage = (markup: string) => {
  // Keep scripts and subresources inert while reading the public watch page.
  const template = document.createElement('template')
  template.innerHTML = markup
  return template.content
}

const pageDetails = (target: Target, page: DocumentFragment) => {
  const meta = (key: string) => page.querySelector<HTMLMetaElement>(`meta[property="og:${key}"]`)?.content
  const scripts = Array.from(page.querySelectorAll('script[type="application/ld+json"]'), node => node.textContent ?? '')
  return watchDetails(target, {
    url: meta('url'), username: meta('profile:username'), title: meta('title') ?? page.querySelector('title')?.textContent,
    description: meta('description'), image: meta('image'),
  }, scripts)
}

const publishedSource = (page: DocumentFragment, base: string) => {
  const rawPoster = page.querySelector('meta[property="og:image"]')?.getAttribute('content')
  const cover = rawPoster && URL.parse(rawPoster, base)
  const poster = cover && publicUrl(cover) && mediaHost(cover) ? cover.href : undefined
  const nodes = page.querySelectorAll('video[src],video source[src],link[rel~="alternate"],meta[name="twitter:player:stream"]')
  for (const node of nodes) {
    const address = node.getAttribute('content') ?? node.getAttribute('href') ?? node.getAttribute('src')
    const source = published(address, base, node.getAttribute('type'))
    if (source) return { source, poster }
  }
  // Open Graph's type belongs to the preceding video, even on pages with several renditions.
  let candidates: string[] = []
  const firstVideo = (mime?: string) => {
    for (const url of candidates) {
      const source = published(url, base, mime)
      if (source) return source
    }
  }
  for (const node of page.querySelectorAll('meta[property^="og:video"]')) {
    const key = node.getAttribute('property')
    const value = node.getAttribute('content')
    if (!value) continue
    if (key === 'og:video' || key === 'og:video:url' || key === 'og:video:type') {
      const source = firstVideo(key === 'og:video:type' ? value : undefined)
      if (source) return { source, poster }
      candidates = key === 'og:video:type' ? [] : [value]
    } else if (key === 'og:video:secure_url') candidates.unshift(value)
  }
  const video = firstVideo()
  if (video) return { source: video, poster }
  for (const script of page.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const source = structuredVideo(JSON.parse(script.textContent ?? ''), base)
      if (source) return { source, poster }
    } catch {
      // A page may contain unrelated or incomplete structured data.
    }
  }
  return { source: undefined, poster }
}

const collectThumbnailUrls = (value: unknown, out: string[], depth = 0) => {
  if (depth > 5 || !value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collectThumbnailUrls(item, out, depth + 1)
    return
  }
  const item = value as Record<string, unknown>
  for (const key of ['thumbnailUrl', 'thumbnailURL', 'contentUrl']) {
    const candidate = item[key]
    if (typeof candidate === 'string') out.push(candidate)
    else if (Array.isArray(candidate)) {
      for (const entry of candidate) {
        if (typeof entry === 'string') out.push(entry)
      }
    }
  }
  for (const key of ['@graph', 'mainEntity', 'video']) collectThumbnailUrls(item[key], out, depth + 1)
}

/** Extract a CloudFront archive location hint from Twitch watch-page meta or JSON-LD tags. */
export const watchPageArchiveHint = (markup: string, vodId?: string): ArchiveLocation | undefined => {
  const urls: string[] = []
  for (const [tag] of markup.matchAll(/<meta\b[^>]*>/gi)) {
    if (!/\bproperty\s*=\s*["']og:image["']/i.test(tag)) continue
    const content = /\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]
    if (content) urls.push(content)
  }
  for (const [, script] of markup.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      collectThumbnailUrls(JSON.parse(script ?? ''), urls)
    } catch {
      // Ignore malformed structured data blocks.
    }
  }
  return extractArchiveLocation(urls, vodId)
}

const publicReads = (target: Target, send: MediaFetch, signal: AbortSignal) => {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  // One retry across every public read, within the original deadline. HLS manages its own loads.
  let retried = false
  const lookup = async <T>(read: () => Promise<T>) => {
    try { return await read() } catch (error) {
      if (retried || !(error instanceof MediaError) || !error.temporary) throw error
      retried = true
      await delay(1000, deadline)
      return read()
    }
  }
  // The first watch page is shared. Retrying the identical request can return the cached failure.
  const request = mediaRequest((url, init) => send(url, retried ? currentRead(init) : init), url => watchHosts.has(url.hostname))
  const page = desktopTwitch(target.kind === 'clip' ? 'https://www.twitch.tv/clip/' + target.id : twitchLink(target))
  return { page, deadline, lookup, open: () => lookup(() => request(page, deadline)) }
}

// Twitch can change what its own page asks. Only an answer Tally cannot read sends it back to that page, or one that knows of nothing to play.
const unreadable = (error: unknown) => error instanceof PlaybackMissing || !(error instanceof PlaybackRefused ||
  error instanceof RecordingRestricted || error instanceof MediaError && error.status !== 400)

/** A thumbnail can request a listed live channel or a public recording. */
export type ThumbnailTarget = Exclude<Target, { kind: 'clip' }>

/** A recording's resume point stays local. Never ask an account for permission,
 * follow an alternate link or substitute the full live player on a hover. */
export const thumbnailSource = async (item: ThumbnailTarget, send: MediaFetch, signal: AbortSignal) => {
  const target = item.kind === 'video' ? { ...item, seconds: 0 } : item
  if (!(target.kind === 'live' ? /^[a-z0-9_]{1,25}$/ : /^\d{1,24}$/).test(target.id)) return
  const configured = import.meta.env.VITE_TALLY_MEDIA_ORIGIN
  if (configured) return channelSource(target, configured)
  const { page, deadline, lookup, open } = publicReads(target, send, signal)
  const playerType = target.kind === 'live' ? 'animated_thumbnails' : 'site'
  try {
    const source = await lookup(() => directSource(target, send, deadline, playerType))
    if (source) return source
  } catch (error) {
    if (deadline.aborted || !unreadable(error)) throw error
  }
  const { response, url } = await open()
  if (url !== page) {
    void response.body?.cancel().catch(() => {})
    return
  }
  const markup = new TextDecoder().decode(await readBytes(response, deadline, 1024 * 1024))
  return lookup(() => twitchSource(target, markup, send, deadline, playerType))
}

/** Read only the public title, picture and description from the watch document. Playback never waits for this. */
export const pageInfo = async (target: Target, send: MediaFetch, signal: AbortSignal) => {
  const { page, deadline, open } = publicReads(target, send, signal)
  const { response, url } = await open()
  if (url === page) return pageDetails(target, watchPage(new TextDecoder().decode(await readBytes(response, deadline, 1024 * 1024))))
  void response.body?.cancel().catch(() => {})
}

/** Resolve playback directly, or from the watch document, which can also report public details. */
export const watchSource = async (
  target: Target, send: MediaFetch, signal: AbortSignal, onDetails?: (details: WatchDetails) => void,
):
  Promise<{ source?: Source, poster?: string, autoplay?: boolean, archiveHint?: ArchiveLocation, clientId?: string }> => {
  const configured = import.meta.env.VITE_TALLY_MEDIA_ORIGIN
  if (configured) return { source: channelSource(target, configured), poster: undefined }
  const { page, deadline, lookup, open } = publicReads(target, send, signal)
  let restricted: RecordingRestricted | undefined
  try {
    const source = await lookup(() => directSource(target, send, deadline))
    if (source) return { source, poster: undefined, autoplay: true }
  } catch (error) {
    if (deadline.aborted) throw error
    // The watch document can still name the recording's public archive folder.
    if (error instanceof RecordingRestricted) restricted = error
    else if (!unreadable(error)) throw error
  }
  // A refusal stays the answer, whatever happens to the page that could have named the archive.
  const keep = (error: unknown): never => { throw signal.aborted ? error : restricted ?? error }
  const { response, url } = await open().catch(keep)
  const source = alternate(response.headers.get('link'), url)
  if (source) {
    void response.body?.cancel().catch(() => {})
    return { source, poster: undefined }
  }
  const data = await readBytes(response, deadline, 1024 * 1024).catch(keep)
  const markup = new TextDecoder().decode(data)
  let doc: DocumentFragment | undefined
  if (url === page) {
    const archiveHint = target.kind === 'video' ? watchPageArchiveHint(markup, target.id) : undefined
    const clientId = target.kind === 'video' ? /\bclientId\s*=\s*"([a-z0-9]{30})"/.exec(markup)?.[1] : undefined
    const playback = restricted ? Promise.reject<undefined>(restricted) : lookup(() => twitchSource(target, markup, send, deadline))
    playback.catch(() => {})
    if (onDetails && !deadline.aborted) {
      try {
        doc = watchPage(markup)
        const info = pageDetails(target, doc)
        if (info) onDetails(info)
      } catch {
        // Optional presentation fields must never block an in-flight playback request.
      }
    }
    try {
      const media = await playback
      if (media) return { source: media, poster: undefined, autoplay: true, archiveHint, clientId }
    } catch (error) {
      if (error instanceof RecordingRestricted) {
        throw new RecordingRestricted(error.message, { archiveHint: archiveHint ?? error.archiveHint, clientId: clientId ?? error.clientId })
      }
      throw error
    }
  }
  if (restricted) throw restricted
  return publishedSource(doc ?? watchPage(markup), url)
}

/** Only load a published poster as a bounded image. A video request cancels the poster read. */
export const watchPoster = async (address: string, send: MediaFetch, signal: AbortSignal) => {
  const request = mediaRequest(send, mediaHost)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(7000)])
  const { response } = await request(address, deadline)
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (!type || !['image/jpeg', 'image/png', 'image/avif', 'image/webp'].includes(type)) {
    void response.body?.cancel().catch(() => {})
    return
  }
  const bytes = await readBytes(response, deadline, 3 * 1024 * 1024)
  deadline.throwIfAborted()
  const poster = URL.createObjectURL(new Blob([bytes], { type }))
  signal.addEventListener('abort', () => URL.revokeObjectURL(poster), { once: true })
  return poster
}
