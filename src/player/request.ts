/** FKN is the only network boundary for player data. Inject a transport for isolated media tests. */
export type MediaFetch = (url: string, options: RequestInit) => Promise<Response>

/** Byte ranges are end-exclusive. A probe from zero can return an entire small MP4. */
export type ByteRange = { start: number, end: number, probe?: true }

const discard = (response: Response) => { void response.body?.cancel().catch(() => {}) }

/** Carry only the status and retry policy, never the request URL or response body. */
export class MediaError extends Error {
  readonly status: number
  readonly temporary: boolean
  readonly retryAt?: number
  constructor(response: Response) {
    super('Media unavailable.')
    this.status = response.status
    this.temporary = [408, 500, 502, 503, 504].includes(this.status) && !response.headers.has('retry-after')
    if (this.status === 429) {
      const now = Date.now()
      const delay = response.headers.get('retry-after')?.trim() ?? ''
      const time = /^\d+$/.test(delay) ? now + 1000 * Number(delay) : Date.parse(delay)
      this.retryAt = Number.isFinite(time) && time > now ? time : now + 30_000
    }
  }
}

/** An answer that stays the same, however often somebody asks. */
export const refused = (status = 0) => status >= 400 && status < 500 && status !== 408 && status !== 429

/** Nothing came back, or only a part. That tells of the connection, never of the file. */
export class ConnectionLost extends TypeError {}

const lost = (signal: AbortSignal) => (cause: unknown): never => {
  throw signal.aborted ? cause : new ConnectionLost('Media request failed.', { cause })
}

/** A broker still connecting can outlive the signal. Release a late response even when nobody is waiting. */
export const responseHead = (request: Promise<Response>, signal: AbortSignal) => {
  const { promise, resolve, reject } = Promise.withResolvers<Response>()
  const stop = () => reject(signal.reason)
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })
  request.then(response => signal.aborted ? discard(response) : resolve(response), reject)
  return promise.finally(() => signal.removeEventListener('abort', stop))
}

/** Fetch only the exact HTTPS origins selected for this recording or stream. */
export const mediaRequest = (send: MediaFetch, allows: (url: URL) => boolean) =>
  async (address: string, signal: AbortSignal, range?: ByteRange) => {
    const headers = new Headers()
    if (range) {
      if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end <= range.start) {
        throw Error('Invalid media range.')
      }
      headers.set('Range', 'bytes=' + range.start + '-' + (range.end - 1))
    }
    const resolve = (value: string, base?: string) => {
      const url = URL.parse(value, base)
      if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || !allows(url)) {
        throw Error('Unsupported media address.')
      }
      url.hash = ''
      return url.href
    }
    let url = resolve(address)
    for (let redirects = 0; redirects <= 3; redirects++) {
      signal.throwIfAborted()
      const response = await responseHead(send(url, { signal, headers, credentials: 'omit', redirect: 'manual' }), signal).catch(lost(signal))
      try {
        signal.throwIfAborted()
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const next = response.headers.get('location')
          if (!next) throw Error('Missing media location.')
          url = resolve(next, url)
          discard(response)
          continue
        }
        if (!response.ok) throw new MediaError(response)
        if (!range && response.status === 206) throw Error('Unexpected media range.')
        const probe = range?.probe && range.start === 0
        if (range && !(probe && response.status === 200)) {
          const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(response.headers.get('content-range') ?? '')
          const total = Number(match?.[3])
          const expected = probe && total > 0 ? Math.min(total, range.end) : range.end
          if (response.status !== 206 || !match || Number(match[1]) !== range.start || Number(match[2]) !== expected - 1 ||
            (Number.isFinite(total) && total < expected)) {
            throw Error('Unexpected media range.')
          }
        }
        return { url: response.url ? resolve(response.url) : url, response }
      } catch (error) {
        discard(response)
        throw error
      }
    }
    throw Error('Too many media redirects.')
  }

/** A content-encoded response can report its transfer length while yielding decoded bytes. */
export const mediaLength = (response: Response) => {
  const encoding = response.headers.get('content-encoding')
  if (encoding && encoding.toLowerCase() !== 'identity') return
  const header = response.headers.get('content-length')
  if (header && /^\d+$/.test(header)) return Number(header)
}

/** Read a bounded FKN stream. Copy known-length chunks directly into their final buffer. */
export const readBytes = async (response: Response, signal: AbortSignal, limit: number, progress?: (bytes: number) => void) => {
  const body = response.body
  if (!body) throw Error('Missing media data.')
  const length = mediaLength(response)
  if ((length !== undefined && length > limit) || signal.aborted) {
    discard(response)
    signal.throwIfAborted()
    throw Error('Media response too large.')
  }
  const reader = body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  const chunks: Uint8Array[] = []
  let fixed: Uint8Array<ArrayBuffer> | undefined
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read().catch(lost(signal))
      signal.throwIfAborted()
      if (done) break
      if (!value.byteLength) continue
      size += value.byteLength
      if (size > limit) throw Error('Media response too large.')
      if (length !== undefined && size > length) throw Error('Unexpected media length.')
      if (length === undefined || length === value.byteLength) chunks.push(value)
      else {
        fixed ??= new Uint8Array(length)
        fixed.set(value, size - value.byteLength)
      }
      progress?.(size)
    }
    if (!size) throw Error('Empty media data.')
    if (length !== undefined && length !== size) throw new ConnectionLost('Incomplete media response.')
    if (fixed) return fixed.buffer
    if (chunks.length === 1 && chunks[0]!.buffer instanceof ArrayBuffer && chunks[0]!.buffer.byteLength === size) {
      return chunks[0]!.buffer as ArrayBuffer
    }
    const result = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      result.set(chunk, offset)
      offset += chunk.byteLength
    }
    return result.buffer
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}
