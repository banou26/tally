import { delay } from '../delay'
import type { Target } from '../routes'
import { resolveCdnArchive, rewriteMutedPlaylist, type ArchiveLocation, type CdnArchive } from './cdn-archive'
import { MediaError, mediaLength, readBytes, type MediaFetch } from './request'
import { sourceRequest, watchSource } from './source'
import { recordingRoot, RecordingRestricted, type ClipQuality } from './twitch'

/** Safety ceiling for in-memory Blob fallback when streaming disk writes are unavailable. */
export const MAX_BLOB_BYTES = 1.5 * 1024 * 1024 * 1024

/** A refusal in words for the viewer. */
export class DownloadError extends Error {}

/** Avoid displaying upstream errors. A full disk ends a write with QuotaExceededError. */
export const downloadError = (error: unknown, fallback: string) =>
  error instanceof DownloadError ? error.message :
    error instanceof Error && error.name === 'QuotaExceededError' ? 'Not enough space on this device.' : fallback

export type DownloadVariant = {
  id: string
  label: string
  width?: number
  height?: number
  fps?: number
  bandwidth: number
  audioOnly: boolean
  url: string
}

export type MediaSegment = {
  url: string
  start: number
  end: number
  duration: number
}

export type MediaPlaylist = {
  initUrl?: string
  format: 'mp4' | 'ts'
  totalDuration: number
  segments: MediaSegment[]
}

export type DownloadProgress = {
  done: number
  total: number
  bytes: number
  bytesPerSec: number
}

export type WritableSink = {
  write: (data: Uint8Array<ArrayBuffer>) => Promise<void>
  close: () => Promise<void>
  abort?: () => Promise<void>
}

export type RequestFn = ReturnType<typeof sourceRequest>

export type DownloadOptions =
  | { kind: 'clip', request: RequestFn, format: 'mp4', qualities: ClipQuality[] }
  | {
    kind: 'video'
    request: RequestFn
    variants: DownloadVariant[]
    initialPlaylist: MediaPlaylist
    loadPlaylist: (variant: DownloadVariant, signal: AbortSignal) => Promise<MediaPlaylist>
  }

/** Parse SS, MM:SS or HH:MM:SS timestamps into non-negative whole seconds. */
export const parseTimestamp = (raw: string): number | undefined => {
  const value = raw.trim()
  if (!value) return
  const parts = value.split(':')
  if (parts.length > 3 || parts.some(part => !/^\d+$/.test(part))) return
  const numbers = parts.map(Number)
  if (numbers.some(n => !Number.isSafeInteger(n) || n < 0)) return
  if (parts.length === 1) return numbers[0]
  if (parts.length === 2) {
    const [m, s] = numbers as [number, number]
    if (s >= 60) return
    return m * 60 + s
  }
  const [h, m, s] = numbers as [number, number, number]
  if (m >= 60 || s >= 60) return
  return h * 3600 + m * 60 + s
}

/** Format seconds into zero-padded HH:MM:SS. */
export const formatTimestamp = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const h = Math.floor(whole / 3600)
  const m = Math.floor((whole % 3600) / 60)
  const s = whole % 60
  return [h, m, s].map(n => String(n).padStart(2, '0')).join(':')
}

/** Format bytes into a concise human-readable label. */
export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return (unit === 0 ? Math.round(value) : value.toFixed(value >= 100 ? 0 : 1)) + ' ' + units[unit]
}

const parseAttrs = (raw: string) => {
  const attrs: Record<string, string> = {}
  const pattern = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g
  for (const match of raw.matchAll(pattern)) {
    attrs[match[1]!] = match[3] ?? match[2] ?? ''
  }
  return attrs
}

/** Parse an HLS master playlist into ranked rendition options. */
export const parseMasterPlaylist = (text: string, baseUrl: string): DownloadVariant[] => {
  const names = new Map<string, string>()
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    if (!line.startsWith('#EXT-X-MEDIA:')) continue
    const attrs = parseAttrs(line.slice('#EXT-X-MEDIA:'.length))
    if (attrs['GROUP-ID'] && attrs.NAME) names.set(attrs['GROUP-ID'], attrs.NAME)
  }
  const variants: DownloadVariant[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue
    const attrs = parseAttrs(line.slice('#EXT-X-STREAM-INF:'.length))
    let next = ''
    for (let j = i + 1; j < lines.length; j++) {
      const candidate = lines[j]!.trim()
      if (!candidate) continue
      if (!candidate.startsWith('#')) {
        next = candidate
        i = j
      }
      break
    }
    const resolved = next && URL.parse(next, baseUrl)
    if (!resolved || resolved.protocol !== 'https:') continue
    const group = attrs.VIDEO ?? ''
    const resMatch = /^(\d+)x(\d+)$/.exec(attrs.RESOLUTION ?? '')
    const width = resMatch ? Number(resMatch[1]) : undefined
    const height = resMatch ? Number(resMatch[2]) : undefined
    const fpsRaw = attrs['FRAME-RATE'] ? Number(attrs['FRAME-RATE']) : undefined
    const fps = fpsRaw && Number.isFinite(fpsRaw) ? Math.round(fpsRaw) : undefined
    const bandwidth = Number(attrs.BANDWIDTH) || 0
    const audioOnly = group.toLowerCase().includes('audio') || (!height && !attrs.RESOLUTION)
    const rawName = names.get(group)
    let label = rawName || (audioOnly ? 'Audio only' : height ? height + 'p' + (fps && fps >= 48 ? fps : '') : Math.round(bandwidth / 1000) + ' kbps')
    if (group === 'chunked' && !label.toLowerCase().includes('source')) label += ' (Source)'
    variants.push({
      id: group || label + '-' + variants.length,
      label,
      ...(width && { width }),
      ...(height && { height }),
      ...(fps && { fps }),
      bandwidth,
      audioOnly,
      url: resolved.href,
    })
  }
  return variants.sort((a, b) => {
    if (a.audioOnly !== b.audioOnly) return a.audioOnly ? 1 : -1
    if ((b.height ?? 0) !== (a.height ?? 0)) return (b.height ?? 0) - (a.height ?? 0)
    return b.bandwidth - a.bandwidth
  })
}

/** Choose the output extension for a download format and video/audio selection. */
export const downloadExtension = (format: 'mp4' | 'ts', audioOnly = false): 'mp4' | 'ts' | 'm4a' | 'aac' =>
  audioOnly ? (format === 'mp4' ? 'm4a' : 'aac') : format

/** Parse an HLS VOD media playlist, supporting both MPEG-TS and fMP4 (#EXT-X-MAP) playlists. */
export const parseMediaPlaylist = (text: string, baseUrl: string): MediaPlaylist => {
  const lines = rewriteMutedPlaylist(text).split(/\r?\n/)
  let initUrl: string | undefined
  const segments: MediaSegment[] = []
  let elapsed = 0
  let pendingDuration: number | undefined
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttrs(line.slice('#EXT-X-MAP:'.length))
      const mapped = attrs.URI && URL.parse(attrs.URI, baseUrl)
      if (mapped && mapped.protocol === 'https:') initUrl = mapped.href
      continue
    }
    if (line.startsWith('#EXTINF:')) {
      const value = Number(line.slice('#EXTINF:'.length).split(',')[0])
      if (Number.isFinite(value) && value > 0) pendingDuration = value
      continue
    }
    if (line.startsWith('#')) continue
    if (pendingDuration === undefined) continue
    const resolved = URL.parse(line, baseUrl)
    if (resolved && resolved.protocol === 'https:') {
      segments.push({ url: resolved.href, start: elapsed, end: elapsed + pendingDuration, duration: pendingDuration })
      elapsed += pendingDuration
    }
    pendingDuration = undefined
  }
  return { initUrl, format: initUrl ? 'mp4' : 'ts', totalDuration: elapsed, segments }
}

/** Pick all contiguous segments overlapping [startSec, endSec). */
export const selectSegments = (playlist: MediaPlaylist, startSec: number, endSec: number) => {
  const lo = Math.max(0, startSec)
  const hi = Math.min(playlist.totalDuration, endSec)
  const segments = playlist.segments.filter(seg => seg.end > lo && seg.start < hi)
  if (!segments.length) return { segments: [], start: 0, end: 0, duration: 0 }
  const start = segments[0]!.start
  const end = segments.at(-1)!.end
  return { segments, start, end, duration: end - start }
}

/** Build a filesystem-safe download filename with optional timestamp suffix. */
export const safeFilename = (
  title: string,
  id: string,
  ext: 'mp4' | 'ts' | 'm4a' | 'aac',
  range?: { start: number, end: number, full: boolean },
) => {
  const cleaned = title
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[<>:"/\\|?*]+|\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  const stamp = range && !range.full
    ? '_' + formatTimestamp(range.start).replaceAll(':', '-') + '_' + formatTimestamp(range.end).replaceAll(':', '-')
    : ''
  const base = cleaned ? cleaned + '_' + id : 'tally_' + id
  return base + stamp + '.' + ext
}

const fetchWithRetry = async (request: RequestFn, url: string, signal: AbortSignal, limit: number): Promise<Uint8Array<ArrayBuffer>> => {
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted()
    try {
      const { response } = await request(url, signal)
      const buffer = await readBytes(response, signal, limit)
      return new Uint8Array(buffer)
    } catch (error) {
      lastError = error
      signal.throwIfAborted()
      if (attempt === 2 || (error instanceof MediaError && !error.temporary)) throw error
      await delay(250 * (attempt + 1), signal)
    }
  }
  throw lastError
}

const concatBytes = (parts: Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> => {
  if (!parts.length) return new Uint8Array(0)
  if (parts.length === 1) return parts[0]!
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

/**
 * Stateful MPEG-TS to ADTS AAC extractor that carries PAT/PMT discovery, packet alignment,
 * and PES payload framing across consecutive TS segments.
 */
export const createTsAdtsExtractor = () => {
  let remainder = new Uint8Array(0)
  let synced = false
  let pmtPid: number | undefined
  let audioPid: number | undefined
  let pesRemaining: number | undefined

  const parsePat = (section: Uint8Array) => {
    if (section.length < 12 || section[0] !== 0x00) return
    const secLen = ((section[1]! & 0x0f) << 8) | section[2]!
    const end = Math.min(section.length, 3 + secLen - 4)
    for (let i = 8; i + 3 < end; i += 4) {
      const program = (section[i]! << 8) | section[i + 1]!
      if (program !== 0) {
        pmtPid = ((section[i + 2]! & 0x1f) << 8) | section[i + 3]!
        return
      }
    }
  }

  const parsePmt = (section: Uint8Array) => {
    if (section.length < 16 || section[0] !== 0x02) return
    const secLen = ((section[1]! & 0x0f) << 8) | section[2]!
    const end = Math.min(section.length, 3 + secLen - 4)
    const infoLen = ((section[10]! & 0x0f) << 8) | section[11]!
    for (let i = 12 + infoLen; i + 4 < end;) {
      const streamType = section[i]!
      const pid = ((section[i + 1]! & 0x1f) << 8) | section[i + 2]!
      const esInfoLen = ((section[i + 3]! & 0x0f) << 8) | section[i + 4]!
      if (streamType === 0x0f) {
        audioPid = pid
        return
      }
      i += 5 + esInfoLen
    }
  }

  const push = (chunk: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
    if (!chunk.byteLength) return new Uint8Array(0)
    if (!synced && chunk[0] !== 0x47) return chunk
    synced = true
    const data = remainder.byteLength ? concatBytes([remainder, chunk]) : chunk
    const out: Uint8Array<ArrayBuffer>[] = []
    let pos = 0
    while (pos + 188 <= data.byteLength) {
      if (data[pos] !== 0x47) {
        pos++
        continue
      }
      const pusi = (data[pos + 1]! & 0x40) !== 0
      const pid = ((data[pos + 1]! & 0x1f) << 8) | data[pos + 2]!
      const afc = (data[pos + 3]! >> 4) & 3
      let payload = pos + 4
      if (afc === 2 || afc === 3) payload += 1 + data[payload]!
      const end = pos + 188
      pos = end
      if ((afc !== 1 && afc !== 3) || payload >= end) continue

      if (pid === 0 && pusi) {
        const start = payload + 1 + data[payload]!
        if (start < end) parsePat(data.subarray(start, end))
        continue
      }
      if (pmtPid !== undefined && pid === pmtPid && pusi) {
        const start = payload + 1 + data[payload]!
        if (start < end) parsePmt(data.subarray(start, end))
        continue
      }

      if (audioPid === undefined && pusi && payload + 9 <= end &&
        data[payload] === 0 && data[payload + 1] === 0 && data[payload + 2] === 1 &&
        data[payload + 3]! >= 0xc0 && data[payload + 3]! <= 0xdf) {
        const esStart = payload + 9 + data[payload + 8]!
        if (esStart + 2 <= end && data[esStart] === 0xff && (data[esStart + 1]! & 0xf0) === 0xf0) {
          audioPid = pid
        }
      }
      if (audioPid === undefined || pid !== audioPid) continue

      let esStart = payload
      if (pusi) {
        if (payload + 9 > end || data[payload] !== 0 || data[payload + 1] !== 0 || data[payload + 2] !== 1) continue
        const streamId = data[payload + 3]!
        if (streamId < 0xc0 || streamId > 0xdf) {
          pesRemaining = 0
          continue
        }
        const pesLen = (data[payload + 4]! << 8) | data[payload + 5]!
        const hdrLen = data[payload + 8]!
        esStart = payload + 9 + hdrLen
        pesRemaining = pesLen > 0 ? Math.max(0, pesLen - (3 + hdrLen)) : undefined
      }
      if (esStart >= end || pesRemaining === 0) continue
      const available = end - esStart
      const take = pesRemaining === undefined ? available : Math.min(available, pesRemaining)
      if (take > 0) out.push(data.slice(esStart, esStart + take))
      if (pesRemaining !== undefined) pesRemaining -= take
    }
    remainder = pos < data.byteLength ? data.slice(pos) : new Uint8Array(0)
    return concatBytes(out)
  }

  return { push }
}

/** Extract raw ADTS AAC bytes from one or more MPEG-TS audio segments. */
export const extractAdtsFromTs = (bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> =>
  createTsAdtsExtractor().push(bytes)

/** Build DownloadOptions directly from a resolved CloudFront archive. */
export const loadCdnDownloadOptions = async (
  archive: CdnArchive,
  send: MediaFetch,
  signal: AbortSignal,
  vodId = 'archive',
): Promise<DownloadOptions> => {
  const request = sourceRequest(send, {
    type: 'hls',
    url: recordingRoot + vodId + '.m3u8',
    recordingMaster: archive.master,
    cdnArchive: true,
  })
  const variants: DownloadVariant[] = archive.qualities.map(q => ({
    id: q.id,
    label: q.label,
    ...(q.width && { width: q.width }),
    ...(q.height && { height: q.height }),
    ...(q.fps && { fps: q.fps }),
    bandwidth: q.bandwidth,
    audioOnly: q.audioOnly,
    url: q.url,
  }))
  if (!variants.length) throw new DownloadError('No downloadable qualities available.')
  const cache = new Map<string, MediaPlaylist>()
  const loadPlaylist = async (variant: DownloadVariant, sig: AbortSignal): Promise<MediaPlaylist> => {
    const cached = cache.get(variant.url)
    if (cached) return cached
    const raw = await fetchWithRetry(request, variant.url, sig, 16 * 1024 * 1024)
    const parsed = parseMediaPlaylist(new TextDecoder().decode(raw), variant.url)
    if (!parsed.segments.length) throw Error('Empty recording playlist.')
    cache.set(variant.url, parsed)
    return parsed
  }
  const initialPlaylist = await loadPlaylist(variants[0]!, signal)
  return { kind: 'video', request, variants, initialPlaylist, loadPlaylist }
}

/** Load download options for a VOD or clip, falling back to the CloudFront archive when usher refuses. */
export const loadDownloadOptions = async (
  target: Exclude<Target, { kind: 'live' }>,
  send: MediaFetch,
  signal: AbortSignal,
): Promise<DownloadOptions> => {
  const fallback = async (hint?: ArchiveLocation, clientId?: string) => {
    if (target.kind !== 'video') throw Error('Download unavailable.')
    const archive = await resolveCdnArchive(target.id, send, signal, hint, clientId)
    if (!archive) throw new DownloadError('Recording not found.')
    return loadCdnDownloadOptions(archive, send, signal, target.id)
  }
  let item: Awaited<ReturnType<typeof watchSource>>
  try {
    item = await watchSource(target, send, signal)
  } catch (error) {
    if (target.kind === 'video' && error instanceof RecordingRestricted) {
      return fallback(error.archiveHint, error.clientId)
    }
    throw error
  }
  signal.throwIfAborted()
  if (!item.source) return fallback(item.archiveHint, item.clientId)
  const request = sourceRequest(send, item.source)
  if (target.kind === 'clip') {
    const qualities = item.source.qualities?.length
      ? item.source.qualities
      : [{ label: 'Source', height: 0, url: item.source.url }]
    return { kind: 'clip', request, format: 'mp4', qualities }
  }
  let masterBytes: Uint8Array<ArrayBuffer>
  try {
    masterBytes = await fetchWithRetry(request, item.source.url, signal, 256 * 1024)
  } catch (error) {
    if (error instanceof MediaError && (error.status === 401 || error.status === 403)) {
      return fallback(item.archiveHint, item.clientId)
    }
    throw error
  }
  const masterText = new TextDecoder().decode(masterBytes)
  const variants = parseMasterPlaylist(masterText, item.source.url)
  if (!variants.length) throw new DownloadError('No downloadable qualities available.')
  const cache = new Map<string, MediaPlaylist>()
  const loadPlaylist = async (variant: DownloadVariant, sig: AbortSignal): Promise<MediaPlaylist> => {
    const cached = cache.get(variant.url)
    if (cached) return cached
    const raw = await fetchWithRetry(request, variant.url, sig, 16 * 1024 * 1024)
    const parsed = parseMediaPlaylist(new TextDecoder().decode(raw), variant.url)
    if (!parsed.segments.length) throw Error('Empty recording playlist.')
    cache.set(variant.url, parsed)
    return parsed
  }
  const initialPlaylist = await loadPlaylist(variants[0]!, signal)
  return { kind: 'video', request, variants, initialPlaylist, loadPlaylist }
}

/** Download the selected VOD segment range concurrently and commit bytes strictly in order. */
export const downloadVodRange = async ({
  playlist, startSec, endSec, request, filename, signal, writable, onProgress, concurrency = 4, audioOnly = false,
}: {
  playlist: MediaPlaylist
  startSec: number
  endSec: number
  request: RequestFn
  filename: string
  signal: AbortSignal
  writable?: WritableSink
  onProgress?: (progress: DownloadProgress) => void
  concurrency?: number
  audioOnly?: boolean
}): Promise<{ blob?: Blob, bytes: number, filename: string }> => {
  const { segments } = selectSegments(playlist, startSec, endSec)
  if (!segments.length) throw Error('Select a valid time range.')
  const total = segments.length + (playlist.initUrl ? 1 : 0)
  const startedAt = Date.now()
  let bytes = 0
  let done = 0
  const chunks: Uint8Array<ArrayBuffer>[] = []
  const extractor = audioOnly && playlist.format === 'ts' ? createTsAdtsExtractor() : undefined
  const commit = async (chunk: Uint8Array<ArrayBuffer>, extract = false) => {
    signal.throwIfAborted()
    const payload = extract && extractor ? extractor.push(chunk) : chunk
    if (payload.byteLength) {
      bytes += payload.byteLength
      if (writable) await writable.write(payload)
      else {
        if (bytes > MAX_BLOB_BYTES) throw new DownloadError('Selection exceeds 1.5 GB in-browser limit. Shorten the range or pick a lower quality.')
        chunks.push(payload)
      }
    }
    done++
    const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000)
    onProgress?.({ done, total, bytes, bytesPerSec: bytes / elapsedSec })
  }

  const run = new AbortController()
  const active = AbortSignal.any([signal, run.signal])
  try {
    if (playlist.initUrl) {
      const initChunk = await fetchWithRetry(request, playlist.initUrl, active, 16 * 1024 * 1024)
      await commit(initChunk)
    }
    const maxWorkers = Math.max(1, Math.min(concurrency, segments.length))
    const ready = new Map<number, Uint8Array<ArrayBuffer>>()
    let nextFetch = 0
    let nextCommit = 0
    let committing = false
    let failure: unknown
    const drain = async () => {
      if (committing) return
      committing = true
      try {
        while (ready.has(nextCommit) && !active.aborted && failure === undefined) {
          const index = nextCommit++
          const next = ready.get(index)!
          ready.delete(index)
          await commit(next, true)
        }
      } finally {
        committing = false
      }
    }
    const workers = Array.from({ length: maxWorkers }, async () => {
      while (!active.aborted && failure === undefined) {
        const index = nextFetch++
        if (index >= segments.length) break
        try {
          const data = await fetchWithRetry(request, segments[index]!.url, active, 64 * 1024 * 1024)
          if (active.aborted || failure !== undefined) break
          ready.set(index, data)
          await drain()
        } catch (error) {
          if (failure === undefined) {
            failure = error
            run.abort()
          }
          break
        }
      }
    })
    await Promise.all(workers)
    if (failure !== undefined) throw failure
    signal.throwIfAborted()
    await drain()
    if (writable) {
      await writable.close()
      return { bytes, filename }
    }
    const ext = downloadExtension(playlist.format, audioOnly)
    const mime = ext === 'mp4' ? 'video/mp4' : ext === 'm4a' ? 'audio/mp4' : ext === 'aac' ? 'audio/aac' : 'video/mp2t'
    return { blob: new Blob(chunks, { type: mime }), bytes, filename }
  } catch (error) {
    run.abort()
    if (writable?.abort) await writable.abort().catch(() => {})
    throw error
  }
}

/** Stream a direct MP4 clip download into a disk file or bounded in-memory Blob. */
export const downloadClipFile = async ({
  url, request, filename, signal, writable, onProgress,
}: {
  url: string
  request: RequestFn
  filename: string
  signal: AbortSignal
  writable?: WritableSink
  onProgress?: (progress: DownloadProgress) => void
}): Promise<{ blob?: Blob, bytes: number, filename: string }> => {
  const { response } = await request(url, signal)
  const body = response.body
  if (!body) throw Error('Missing clip data.')
  const length = mediaLength(response)
  const reader = body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  const startedAt = Date.now()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let bytes = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      if (!value.byteLength) continue
      const copy = new Uint8Array(value)
      bytes += copy.byteLength
      if (writable) await writable.write(copy)
      else {
        if (bytes > MAX_BLOB_BYTES) throw new DownloadError('Clip exceeds in-browser memory limit.')
        chunks.push(copy)
      }
      const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000)
      onProgress?.({ done: bytes, total: length ?? bytes, bytes, bytesPerSec: bytes / elapsedSec })
    }
    if (!bytes) throw Error('Empty clip response.')
    if (writable) {
      await writable.close()
      return { bytes, filename }
    }
    return { blob: new Blob(chunks, { type: 'video/mp4' }), bytes, filename }
  } catch (error) {
    cancel()
    if (writable?.abort) await writable.abort().catch(() => {})
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}
