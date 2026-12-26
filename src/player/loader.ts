import { LoadStats } from 'hls.js'
import type { Loader, LoaderCallbacks, LoaderConfiguration, LoaderContext } from 'hls.js'
import type { mediaRequest } from './request'
import { delay } from '../delay'
import { ConnectionLost, mediaLength, readBytes } from './request'

/** Twitch marks the cuts around a commercial, but never says how many of them have left the playlist. hls.js then counts them from where
 * each quality's own playlist begins, takes the clock of a commercial for the broadcast's after a change of quality, and the picture runs
 * dry. The pieces have the same numbers in every quality. */
const numberCuts = () => {
  const cuts = new Set<number>()
  return (playlist: string) => {
    if (playlist.includes('#EXT-X-DISCONTINUITY-SEQUENCE:')) return playlist
    const first = Number(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m.exec(playlist)?.[1])
    let piece = first
    for (const [line] of playlist.matchAll(/^(?:#EXT-X-DISCONTINUITY$|[^#\s].*)/gm)) {
      if (line.startsWith('#')) cuts.add(piece)
      else piece++
    }
    // A cut right before the first piece is still listed.
    const gone = [...cuts].filter(cut => cut < first).length
    return playlist.replace(/^#EXT-X-MEDIA-SEQUENCE:\d+/m, '$&\n#EXT-X-DISCONTINUITY-SEQUENCE:' + gone)
  }
}

/** Use the same FKN request path for playlists, media and byte ranges. Each load owns its deadline. One for each stream. */
export const streamLoader = (request: ReturnType<typeof mediaRequest>, number = numberCuts()) => class implements Loader<LoaderContext> {
  context: LoaderContext | null = null
  stats = new LoadStats()
  private pending?: AbortController
  private callbacks?: LoaderCallbacks<LoaderContext>
  private timeout?: ReturnType<typeof setTimeout>
  private response?: Response

  getCacheAge() {
    const age = this.getResponseHeader('age')
    return age && /^\d+$/.test(age) ? Number(age) : null
  }

  getResponseHeader(name: string) {
    return this.response?.headers.get(name) ?? null
  }

  private finish() {
    clearTimeout(this.timeout)
    this.pending = undefined
    this.callbacks = undefined
  }

  abort() {
    if (!this.pending || !this.context) return
    const cb = this.callbacks
    this.stats.aborted = true
    this.pending.abort()
    this.finish()
    cb?.onAbort?.(this.stats, this.context, this.response ?? null)
  }

  destroy() {
    this.callbacks = undefined
    this.abort()
    this.context = null
    this.response = undefined
  }

  load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
    if (this.context) throw Error('Loader already in use.')
    this.context = context
    this.callbacks = callbacks
    const controller = new AbortController()
    this.pending = controller
    const { signal } = controller
    const { stats } = this
    const { maxLoadTimeMs, maxTimeToFirstByteMs } = config.loadPolicy
    const total = maxLoadTimeMs > 0 ? Math.min(maxLoadTimeMs, 60_000) : 30_000
    const deadline = () => {
      if (!this.pending) return
      controller.abort()
      this.finish()
      callbacks.onTimeout(stats, context, this.response ?? null)
    }
    // hls.js uses a pair of zeroes for a fragment without EXT-X-BYTERANGE.
    const range = context.rangeEnd === undefined || (!context.rangeStart && context.rangeEnd === 0) ? undefined : {
      start: context.rangeStart ?? 0, end: context.rangeEnd,
    }
    stats.loading.start = performance.now()
    this.timeout = setTimeout(deadline, maxTimeToFirstByteMs > 0 ? Math.min(total, maxTimeToFirstByteMs) : total)
    const load = async (): Promise<void> => {
      const { url, response } = await request(context.url, signal, range)
      signal.throwIfAborted()
      this.response = response
      stats.loading.first = performance.now()
      clearTimeout(this.timeout)
      this.timeout = setTimeout(deadline, Math.max(1, total - (stats.loading.first - stats.loading.start)))
      stats.total = mediaLength(response) ?? 0
      const binary = context.responseType === 'arraybuffer'
      const bytes = await readBytes(response, signal, (binary ? 24 : 2) * 1024 * 1024, loaded => {
        stats.loaded = loaded
      })
      signal.throwIfAborted()
      if (range && bytes.byteLength !== range.end - range.start) throw Error('Incomplete media range.')
      const data = binary ? bytes : number(new TextDecoder().decode(bytes))
      const result = context.responseType === 'json' ? JSON.parse(data as string) : data
      stats.total = stats.loaded = bytes.byteLength
      stats.loading.end = performance.now()
      callbacks.onProgress?.(stats, context, data, response)
      if (signal.aborted) return
      this.finish()
      callbacks.onSuccess({ url, code: response.status, data: result }, stats, context, response)
    }
    // Without a connection hls.js would try the other qualities and end a live stream within two seconds. Ask again until the deadline.
    // But a file that breaks off a third time is left to it: a smaller one may come through.
    let broken = 0
    const attempt = (): Promise<void> => load().catch(async error => {
      if (!(error instanceof ConnectionLost) || this.response && ++broken > 2) throw error
      this.response = undefined
      await delay(1000, signal)
      return attempt()
    })
    void attempt().catch(error => {
      if (!this.pending || signal.aborted) return
      this.finish()
      callbacks.onError({ code: error?.status ?? 0, text: 'Media request failed.' }, context, this.response ?? null, stats)
    })
  }
}
