import { M3U8Parser, type Level, type LevelAttributes } from 'hls.js'
import type { mediaRequest } from './request'

const rendition = (attrs: LevelAttributes) => [
  attrs.VIDEO ?? attrs.BANDWIDTH, attrs.RESOLUTION, attrs.CODECS, attrs['FRAME-RATE'], attrs['VIDEO-RANGE'],
].join('|')

/** Keep the decoder, DVR and quality setting. Change only future refreshes of matching live renditions. */
export const viewerLevels = (request: ReturnType<typeof mediaRequest>) => {
  const variants = new Map<string, string>()
  const use = (levels: Level[], master: string, signal: AbortSignal) => {
    if (signal.aborted || typeof master !== 'string' || master.length > 128 * 1024) return
    const parsed = M3U8Parser.parseMasterPlaylist(master, 'https://usher.ttvnw.net/')
    if (parsed.playlistParsingError) return
    variants.clear()
    for (const level of levels) {
      const matches = parsed.levels.filter(row => rendition(row.attrs) === rendition(level.attrs))
      if (matches.length !== 1 || !level.uri || !level.height) continue
      const url = URL.parse(matches[0]!.url)
      if (url?.protocol !== 'https:' || url.username || url.password || url.port ||
        !url.hostname.endsWith('.playlist.ttvnw.net') || !url.pathname.endsWith('.m3u8')) continue
      variants.set(level.uri, url.href)
    }
    signal.addEventListener('abort', () => variants.clear(), { once: true })
  }
  const read: typeof request = async (address, signal, range) => {
    const variant = variants.get(address)
    if (variant && !range) {
      try {
        const result = await request(variant, signal)
        if (variants.get(address) === variant) return result
        void result.response.body?.cancel().catch(() => {})
      } catch {
        signal.throwIfAborted()
        if (variants.get(address) === variant) variants.delete(address)
      }
    }
    return request(address, signal, range)
  }
  return { use, read }
}
