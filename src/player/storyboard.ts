import type { MediaFetch } from './request'
import { readBytes, responseHead } from './request'

/** Parsed Twitch VOD storyboard metadata for one sprite tier. */
export type VodStoryboard = {
  count: number
  width: number
  height: number
  cols: number
  rows: number
  interval: number
  images: string[]
}

/** Resolved sprite sheet and pixel grid coordinates for a single VOD timestamp. */
export type StoryboardFrame = {
  url: string
  col: number
  row: number
  cols: number
  rows: number
  width: number
  height: number
}

const spritePath = /\.(?:jpe?g|webp|png)$/i
const MAX_TIERS = 16

type RawTier = {
  quality?: unknown
  count?: unknown
  width?: unknown
  height?: unknown
  cols?: unknown
  rows?: unknown
  interval?: unknown
  images?: unknown
}

const positiveInt = (value: unknown, max: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max ? value : undefined

/** Parse Twitch storyboard tier definitions and keep the highest-resolution valid sprite set. */
export const parseVodStoryboards = (raw: unknown, infoUrl: string): VodStoryboard | undefined => {
  const base = URL.parse(infoUrl)
  if (!base || base.protocol !== 'https:' || !Array.isArray(raw)) return
  let chosen: VodStoryboard | undefined
  let chosenQuality = ''
  for (const entry of raw.slice(0, MAX_TIERS)) {
    const tier = entry as RawTier | null
    if (!tier || typeof tier !== 'object') continue
    const width = positiveInt(tier.width, 1280)
    const height = positiveInt(tier.height, 1280)
    const cols = positiveInt(tier.cols, 64)
    const rows = positiveInt(tier.rows, 128)
    const count = positiveInt(tier.count, 50_000)
    const interval = typeof tier.interval === 'number' && Number.isFinite(tier.interval) && tier.interval > 0
      ? tier.interval : undefined
    if (!width || !height || !cols || !rows || !count || !interval || !Array.isArray(tier.images)) continue
    const images: string[] = []
    let valid = true
    for (const item of tier.images) {
      if (typeof item !== 'string' || !item) { valid = false; break }
      const url = URL.parse(item, base)
      if (!url || url.origin !== base.origin || url.username || url.password || url.port || !spritePath.test(url.pathname)) {
        valid = false
        break
      }
      images.push(url.href)
    }
    if (!valid || images.length < Math.ceil(count / (cols * rows))) continue
    const area = width * height
    const bestArea = chosen ? chosen.width * chosen.height : 0
    const quality = typeof tier.quality === 'string' ? tier.quality : ''
    if (!chosen || area > bestArea || (area === bestArea && quality === 'high' && chosenQuality !== 'high')) {
      chosen = { count, width, height, cols, rows, interval, images }
      chosenQuality = quality
    }
  }
  return chosen
}

/** Resolve the sprite sheet URL and cell coordinates for a VOD timestamp in seconds. */
export const storyboardFrameAt = (board: VodStoryboard, seconds: number): StoryboardFrame | undefined => {
  if (!Number.isFinite(seconds) || seconds < 0 || board.interval <= 0 || board.count <= 0) return
  const index = Math.min(board.count - 1, Math.floor(seconds / board.interval))
  const perSheet = board.cols * board.rows
  const sheet = Math.floor(index / perSheet)
  const url = board.images[sheet]
  if (!url) return
  const pos = index % perSheet
  return {
    url,
    col: pos % board.cols,
    row: Math.floor(pos / board.cols),
    cols: board.cols,
    rows: board.rows,
    width: board.width,
    height: board.height,
  }
}

/** Fetch storyboard metadata via FKN without credentials or redirects, degrading quietly on errors. */
export const loadVodStoryboard = async (
  infoUrl: string,
  send: MediaFetch,
  signal: AbortSignal,
): Promise<VodStoryboard | undefined> => {
  try {
    signal.throwIfAborted()
    const response = await responseHead(send(infoUrl, { signal, credentials: 'omit', redirect: 'manual' }), signal)
    if (!response.ok || (response.url && response.url !== infoUrl)) {
      void response.body?.cancel().catch(() => {})
      return
    }
    const bytes = await readBytes(response, signal, 128 * 1024)
    if (signal.aborted) return
    return parseVodStoryboards(JSON.parse(new TextDecoder().decode(bytes)), infoUrl)
  } catch {
    return
  }
}
