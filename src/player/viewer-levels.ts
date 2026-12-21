import { M3U8Parser, type Level, type LevelAttributes } from 'hls.js'
import { MediaError, readBytes, type mediaRequest } from './request'
import type { ViewerPlayback } from './subscriber'

const rendition = (attrs: LevelAttributes) => [
  attrs.VIDEO ?? attrs.BANDWIDTH, attrs.RESOLUTION, attrs.CODECS, attrs['FRAME-RATE'], attrs['VIDEO-RANGE'],
].join('|')

/** Keep the decoder, DVR and quality setting. Change only matching live renditions. */
export const viewerLevels = (request: ReturnType<typeof mediaRequest>, playback?: ViewerPlayback) => {
  let variants = new Map<string, string>()
  let initial = true
  const use = (levels: Level[], master: string, signal: AbortSignal) => {
    if (signal.aborted || typeof master !== 'string' || master.length > 128 * 1024) return
    const parsed = M3U8Parser.parseMasterPlaylist(master, 'https://usher.ttvnw.net/')
    if (parsed.playlistParsingError) return
    const next = new Map<string, string>()
    for (const level of levels) {
      const matches = parsed.levels.filter(row => rendition(row.attrs) === rendition(level.attrs))
      if (matches.length !== 1 || !level.uri || !level.height) continue
      const url = URL.parse(matches[0]!.url)
      if (url?.protocol !== 'https:' || url.username || url.password || url.port ||
        !url.hostname.endsWith('.playlist.ttvnw.net') || !url.pathname.endsWith('.m3u8')) continue
      next.set(level.uri, url.href)
    }
    variants = next
    signal.addEventListener('abort', () => next.clear(), { once: true })
  }
  const read: typeof request = async (address, signal, range) => {
    // A public pre-roll can be completely buffered by the first refresh.
    // Allow the viewer's actual Twitch playlist to win before HLS sees any
    // of those fragments. Ordinary live starts never wait for the account.
    if (initial && !range && URL.parse(address)?.hostname.endsWith('.playlist.ttvnw.net')) {
      initial = false
      if (playback?.pending && !variants.has(address)) {
        const original = await request(address, signal)
        const bytes = await readBytes(original.response.clone(), signal, 2 * 1024 * 1024)
        if (/^#EXT-X-DATERANGE:.*CLASS="twitch-stitched-ad"/m.test(new TextDecoder().decode(bytes))) await playback.wait(signal)
        if (!variants.has(address)) return original
        void original.response.body?.cancel().catch(() => {})
      }
    }
    const current = variants
    const variant = current.get(address)
    if (variant && !range) {
      // A brief transport failure must not permanently move this quality
      // back to public playback. Never repeat a refusal or a rate limit.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const result = await request(variant, signal)
          if (variants === current && current.has(address)) return result
          void result.response.body?.cancel().catch(() => {})
          break
        } catch (error) {
          signal.throwIfAborted()
          if (variants !== current || !current.has(address)) break
          const transient = error instanceof MediaError ? error.temporary : error instanceof TypeError
          if (!transient) {
            current.delete(address)
            break
          }
        }
      }
    }
    return request(address, signal, range)
  }
  return { use, read }
}
