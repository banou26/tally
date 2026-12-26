import { AbortSignal } from '@banou/ponyfill'
import { videoArchiveInfo } from '../catalog'
import origins from '../origins.json'
import { readBytes, type MediaFetch } from './request'

/** CloudFront distribution, archive folder path, and media playlist filename. */
export type ArchiveLocation = {
  host: string
  folder: string
  playlist: string
}

/** One probed rendition available in a CloudFront archive folder. */
export type CdnQuality = {
  id: string
  label: string
  width?: number
  height?: number
  fps?: number
  bandwidth: number
  audioOnly: boolean
  url: string
}

/** Resolved CloudFront archive ready for HLS playback and range download. */
export type CdnArchive = {
  location: ArchiveLocation
  qualities: CdnQuality[]
  /** Master playlist containing every available tier, including audio_only. */
  master: string
  /** Video-only master playlist when video exists, so ABR never drops to audio_only. */
  playbackMaster: string
}

/** Progress snapshot emitted while probing candidate hosts and start offsets. */
export type ArchiveProbeProgress = {
  checked: number
  total: number
}

const safeFolder = /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/
const segmentSuffix = /\.(?:ts|mp4|m4s)(?:\?.*)?$/i
const loginPattern = /^[a-z0-9_]{1,25}$/
const numericId = /^\d{1,24}$/

type Tier = {
  id: string
  label: string
  width?: number
  height?: number
  fps?: number
  bandwidth: number
  audioOnly: boolean
}

const tiers: readonly Tier[] = [
  { id: 'chunked', label: 'Source', bandwidth: 8_000_000, audioOnly: false },
  { id: '1440p60', label: '1440p60', width: 2560, height: 1440, fps: 60, bandwidth: 10_000_000, audioOnly: false },
  { id: '1440p30', label: '1440p', width: 2560, height: 1440, fps: 30, bandwidth: 7_500_000, audioOnly: false },
  { id: '1080p60', label: '1080p60', width: 1920, height: 1080, fps: 60, bandwidth: 6_000_000, audioOnly: false },
  { id: '1080p30', label: '1080p', width: 1920, height: 1080, fps: 30, bandwidth: 4_500_000, audioOnly: false },
  { id: '720p60', label: '720p60', width: 1280, height: 720, fps: 60, bandwidth: 3_000_000, audioOnly: false },
  { id: '720p30', label: '720p', width: 1280, height: 720, fps: 30, bandwidth: 2_200_000, audioOnly: false },
  { id: '480p30', label: '480p', width: 852, height: 480, fps: 30, bandwidth: 1_200_000, audioOnly: false },
  { id: '360p30', label: '360p', width: 640, height: 360, fps: 30, bandwidth: 700_000, audioOnly: false },
  { id: '160p30', label: '160p', width: 284, height: 160, fps: 30, bandwidth: 300_000, audioOnly: false },
  { id: 'audio_only', label: 'Audio Only', bandwidth: 160_000, audioOnly: true },
]

const fallbackPrimaries = ['1080p60', '720p60', '720p30', '480p30'] as const

/** Twitch moves recordings to new CloudFront servers now and then. Any of them counts where Twitch itself names it. */
export const isRecordingHost = (host: string): boolean => /^[a-z0-9]+\.cloudfront\.net$/.test(host)

/**
 * Rewrite muted Twitch archive segments listed as `-unmuted` to their live `-muted`
 * CDN filenames while leaving comments and unmuted segments untouched.
 */
export const rewriteMutedPlaylist = (text: string): string =>
  text.replace(/^([^#\r\n]+)-unmuted(\.(?:ts|mp4|m4s))(?=[?\r\n]|$)/gm, '$1-muted$2')

/** Return true only for HLS media playlists containing at least one timed media segment. */
export const isValidMediaPlaylist = (text: string): boolean => {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith('#EXTM3U') || trimmed.includes('#EXT-X-STREAM-INF:')) return false
  let pendingDuration = false
  for (const raw of trimmed.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXTINF:')) {
      const duration = Number(line.slice('#EXTINF:'.length).split(',')[0])
      pendingDuration = Number.isFinite(duration) && duration > 0
      continue
    }
    if (line.startsWith('#')) continue
    if (pendingDuration && segmentSuffix.test(line)) return true
    pendingDuration = false
  }
  return false
}

const isSafeFolder = (folder: string) =>
  !!folder && safeFolder.test(folder) && !folder.split('/').some(part => !part || part === '.' || part === '..')

const parseFolderFromUrl = (raw: string | undefined): { host: string, folder: string } | undefined => {
  if (!raw || /(?:^|\/)\.\.(?:\/|[?#]|$)/.test(raw)) return
  const url = URL.parse(raw)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return
  if (isRecordingHost(url.hostname)) {
    const match = /^\/(.+?)\/storyboards\//.exec(url.pathname)
    const folder = match?.[1]
    if (folder && isSafeFolder(folder)) return { host: url.hostname, folder }
    return
  }
  if (url.hostname === 'static-cdn.jtvnw.net') {
    const match = /^\/cf_vods\/([a-z0-9-]+)\/(.+?)\/+thumb\//.exec(url.pathname)
    const host = match?.[1] ? match[1] + '.cloudfront.net' : ''
    const folder = match?.[2]
    if (folder && isRecordingHost(host) && isSafeFolder(folder)) return { host, folder }
  }
}

/** Extract the CloudFront host and folder path from Twitch storyboard or thumbnail URLs. */
export const extractArchiveLocation = (
  urls: readonly (string | undefined)[],
  vodId?: string,
  broadcastType?: string,
): ArchiveLocation | undefined => {
  const playlist = broadcastType === 'HIGHLIGHT' && vodId && numericId.test(vodId)
    ? 'highlight-' + vodId + '.m3u8'
    : 'index-dvr.m3u8'
  for (const raw of urls) {
    const found = parseFolderFromUrl(raw)
    if (found) return { ...found, playlist }
  }
}

/** Collect unique approved CloudFront recording hostnames from preview URLs in order. */
export const extractHostsFromUrls = (urls: readonly (string | undefined)[]): string[] => {
  const hosts: string[] = []
  const seen = new Set<string>()
  for (const raw of urls) {
    const found = parseFolderFromUrl(raw)
    if (found && !seen.has(found.host)) {
      seen.add(found.host)
      hosts.push(found.host)
    }
  }
  return hosts
}

/** Compute Twitch's `<sha1[:20]>_<login>_<streamId>_<startSeconds>` archive folder name. */
export const computeArchiveFolder = async (
  login: string,
  streamId: string,
  startSeconds: number,
): Promise<string> => {
  const normalized = login.toLowerCase()
  if (!loginPattern.test(normalized) || !numericId.test(streamId) || !Number.isSafeInteger(startSeconds) || startSeconds <= 0) {
    throw Error('Invalid archive parameters.')
  }
  const base = `${normalized}_${streamId}_${startSeconds}`
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(base))
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 20)}_${base}`
}

/** Parse a Unix second count or UTC date/time string into whole positive Unix seconds. */
export const parseStartTimeInput = (raw: string): number | undefined => {
  const value = raw.trim()
  if (!value) return
  if (/^\d{9,11}$/.test(value)) {
    const seconds = Number(value)
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined
  }
  const match = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?))?(Z|[+-]\d{2}:?\d{2})?$/i.exec(value)
  if (!match) return
  const datePart = match[1]!
  const timePart = match[2] ?? '00:00:00'
  const zonePart = match[3] ?? 'Z'
  const millis = Date.parse(`${datePart}T${timePart}${zonePart}`)
  if (!Number.isFinite(millis) || millis <= 0) return
  return Math.floor(millis / 1000)
}

/** Build an HLS master playlist from verified CloudFront rendition URLs. */
export const buildCdnMaster = (qualities: readonly CdnQuality[]): string => {
  const lines = ['#EXTM3U']
  for (const q of qualities) {
    lines.push(`#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="${q.id}",NAME="${q.label}",AUTOSELECT=NO,DEFAULT=NO`)
    const attrs = [`BANDWIDTH=${q.bandwidth}`]
    if (q.width && q.height) attrs.push(`RESOLUTION=${q.width}x${q.height}`)
    if (q.fps) attrs.push(`FRAME-RATE=${q.fps}.000`)
    attrs.push(`VIDEO="${q.id}"`)
    lines.push(`#EXT-X-STREAM-INF:${attrs.join(',')}`, q.url)
  }
  return lines.join('\n') + '\n'
}

const discard = (response: Response) => { void response.body?.cancel().catch(() => {}) }

const fetchPlaylistText = async (url: string, send: MediaFetch, signal: AbortSignal): Promise<string | undefined> => {
  try {
    const response = await send(url, { signal, credentials: 'omit', redirect: 'manual' })
    if (response.status !== 200) {
      discard(response)
      return
    }
    const bytes = await readBytes(response, signal, 16 * 1024 * 1024)
    const text = new TextDecoder().decode(bytes)
    return isValidMediaPlaylist(text) ? text : undefined
  } catch {
    signal.throwIfAborted()
    return
  }
}

const checkQualityExists = async (url: string, send: MediaFetch, signal: AbortSignal): Promise<boolean> => {
  try {
    const response = await send(url, { method: 'HEAD', signal, credentials: 'omit', redirect: 'manual' })
    discard(response)
    if (response.status === 405) return !!(await fetchPlaylistText(url, send, signal))
    return response.status === 200
  } catch {
    signal.throwIfAborted()
    return false
  }
}

const playlistUrl = (location: ArchiveLocation, qualityId: string, playlist = location.playlist) =>
  `https://${location.host}/${location.folder}/${qualityId}/${playlist}`

/** Probe available rendition folders for a known CloudFront archive location. */
export const probeArchiveQualities = async (
  location: ArchiveLocation,
  send: MediaFetch,
  signal: AbortSignal,
  vodId?: string,
): Promise<CdnArchive | undefined> => {
  signal.throwIfAborted()
  if (!isRecordingHost(location.host) || !isSafeFolder(location.folder)) return
  let activePlaylist = location.playlist
  let primaryId: string | undefined

  if (await fetchPlaylistText(playlistUrl(location, 'chunked', activePlaylist), send, signal)) {
    primaryId = 'chunked'
  } else if (activePlaylist === 'index-dvr.m3u8' && vodId && numericId.test(vodId)) {
    const highlight = 'highlight-' + vodId + '.m3u8'
    if (await fetchPlaylistText(playlistUrl(location, 'chunked', highlight), send, signal)) {
      activePlaylist = highlight
      primaryId = 'chunked'
    }
  }

  const found = new Set<string>()
  if (primaryId) {
    found.add(primaryId)
  } else {
    for (const candidate of fallbackPrimaries) {
      if (await fetchPlaylistText(playlistUrl(location, candidate, activePlaylist), send, signal)) {
        primaryId = candidate
        found.add(candidate)
        break
      }
    }
  }
  if (!primaryId) return

  const remaining = tiers.filter(tier => tier.id !== primaryId)
  const checks = await Promise.all(remaining.map(async tier => ({
    id: tier.id,
    ok: await checkQualityExists(playlistUrl(location, tier.id, activePlaylist), send, signal),
  })))
  for (const check of checks) {
    if (check.ok) found.add(check.id)
  }

  const maxOtherBandwidth = tiers
    .filter(tier => tier.id !== 'chunked' && !tier.audioOnly && found.has(tier.id))
    .reduce((max, tier) => Math.max(max, tier.bandwidth), 0)

  const qualities: CdnQuality[] = tiers
    .filter(tier => found.has(tier.id))
    .map(tier => ({
      ...tier,
      bandwidth: tier.id === 'chunked' ? Math.max(8_000_000, maxOtherBandwidth + 500_000) : tier.bandwidth,
      url: playlistUrl(location, tier.id, activePlaylist),
    }))
    .sort((a, b) => {
      if (a.audioOnly !== b.audioOnly) return a.audioOnly ? 1 : -1
      if (a.id === 'chunked') return -1
      if (b.id === 'chunked') return 1
      if ((b.height ?? 0) !== (a.height ?? 0)) return (b.height ?? 0) - (a.height ?? 0)
      return (b.fps ?? 0) - (a.fps ?? 0)
    })

  if (!qualities.length) return
  const videoQualities = qualities.filter(q => !q.audioOnly)
  const finalLocation: ArchiveLocation = { host: location.host, folder: location.folder, playlist: activePlaylist }
  return {
    location: finalLocation,
    qualities,
    master: buildCdnMaster(qualities),
    playbackMaster: buildCdnMaster(videoQualities.length ? videoQualities : qualities),
  }
}

const sameLocation = (a: ArchiveLocation, b: ArchiveLocation) =>
  a.host === b.host && a.folder === b.folder && a.playlist === b.playlist

/** Resolve a listed VOD's CloudFront archive from public GQL preview URLs or an optional watch-page hint. */
export const resolveCdnArchive = async (
  vodId: string,
  send: MediaFetch,
  signal: AbortSignal,
  hint?: ArchiveLocation,
  clientId?: string,
): Promise<CdnArchive | undefined> => {
  signal.throwIfAborted()
  if (!numericId.test(vodId)) return
  const info = await videoArchiveInfo(vodId, signal, clientId).catch(() => {
    signal.throwIfAborted()
    return undefined
  })
  const candidates: ArchiveLocation[] = []
  const push = (location: ArchiveLocation | undefined) => {
    if (location && !candidates.some(existing => sameLocation(existing, location))) candidates.push(location)
  }
  if (info) {
    push(extractArchiveLocation(
      [info.animatedPreviewURL, info.seekPreviewsURL, info.previewThumbnailURL],
      vodId,
      info.broadcastType,
    ))
  }
  push(hint)
  for (const candidate of candidates) {
    const archive = await probeArchiveQualities(candidate, send, signal, vodId)
    if (archive) return archive
  }
}

const outwardOffsets = (windowBack: number, windowForward: number): number[] => {
  const offsets: number[] = [0]
  const limit = Math.max(windowBack, windowForward)
  for (let delta = 1; delta <= limit; delta++) {
    if (delta <= windowBack) offsets.push(-delta)
    if (delta <= windowForward) offsets.push(delta)
  }
  return offsets
}

/**
 * Probe CloudFront archive hosts and outward start-time offsets for a broadcast
 * given its channel login, stream ID, and approximate Unix start time.
 */
export const probeArchiveByStream = async ({
  login,
  streamId,
  startSeconds,
  send,
  signal,
  priorityHosts = [],
  windowBack = 60,
  windowForward = 60,
  batchSize = 12,
  onProgress,
}: {
  login: string
  streamId: string
  startSeconds: number
  send: MediaFetch
  signal: AbortSignal
  priorityHosts?: readonly string[]
  windowBack?: number
  windowForward?: number
  batchSize?: number
  onProgress?: (progress: ArchiveProbeProgress) => void
}): Promise<CdnArchive | undefined> => {
  signal.throwIfAborted()
  const normalized = login.toLowerCase()
  if (!loginPattern.test(normalized) || !numericId.test(streamId) || !Number.isSafeInteger(startSeconds) || startSeconds <= 0) {
    return
  }
  const back = Math.max(0, Math.floor(windowBack))
  const forward = Math.max(0, Math.floor(windowForward))
  const offsets = outwardOffsets(back, forward)
  const prioritized: string[] = []
  const seen = new Set<string>()
  for (const host of priorityHosts) {
    if (isRecordingHost(host) && !seen.has(host)) {
      seen.add(host)
      prioritized.push(host)
    }
  }
  const others = origins['Recording playback'].filter(host => !seen.has(host))
  const folderCache = new Map<number, string>()
  const folderFor = async (timestamp: number) => {
    const cached = folderCache.get(timestamp)
    if (cached) return cached
    const folder = await computeArchiveFolder(normalized, streamId, timestamp)
    folderCache.set(timestamp, folder)
    return folder
  }

  const pairs: { host: string, timestamp: number }[] = []
  for (const group of [prioritized, others]) {
    for (const offset of offsets) {
      const timestamp = startSeconds + offset
      if (timestamp <= 0) continue
      for (const host of group) pairs.push({ host, timestamp })
    }
  }

  const total = pairs.length
  let checked = 0
  const size = Math.max(1, Math.floor(batchSize))
  for (let i = 0; i < total; i += size) {
    signal.throwIfAborted()
    const batch = pairs.slice(i, i + size)
    const batchStop = new AbortController()
    const batchSignal = AbortSignal.any([signal, batchStop.signal])
    let hit: ArchiveLocation | undefined
    await Promise.all(batch.map(async ({ host, timestamp }) => {
      try {
        const folder = await folderFor(timestamp)
        const candidate: ArchiveLocation = { host, folder, playlist: 'index-dvr.m3u8' }
        const url = playlistUrl(candidate, 'chunked')
        const exists = await checkQualityExists(url, send, batchSignal)
        if (exists && !hit) {
          hit = candidate
          batchStop.abort()
        }
      } catch {
        // Sibling probes abort cleanly once a hit lands or the caller cancels.
      }
    }))
    signal.throwIfAborted()
    checked = Math.min(total, i + batch.length)
    onProgress?.({ checked, total })
    if (hit) {
      const verified = await probeArchiveQualities(hit, send, signal)
      if (verified) return verified
    }
  }
}
