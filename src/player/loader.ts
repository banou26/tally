import { LoadStats } from 'hls.js'
import type { Loader, LoaderCallbacks, LoaderConfiguration, LoaderContext } from 'hls.js'
import type { mediaRequest } from './request'
import { mediaLength, readBytes } from './request'

/** Use the same FKN request path for playlists, media and byte ranges. Each load owns its deadline. */
export const streamLoader = (request: ReturnType<typeof mediaRequest>) => class implements Loader<LoaderContext> {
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
    void request(context.url, signal, range).then(async ({ url, response }) => {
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
      const data = binary ? bytes : new TextDecoder().decode(bytes)
      const result = context.responseType === 'json' ? JSON.parse(data as string) : data
      stats.total = stats.loaded = bytes.byteLength
      stats.loading.end = performance.now()
      callbacks.onProgress?.(stats, context, data, response)
      if (signal.aborted) return
      this.finish()
      callbacks.onSuccess({ url, code: response.status, data: result }, stats, context, response)
    }).catch(error => {
      if (!this.pending || signal.aborted) return
      this.finish()
      callbacks.onError({ code: error?.status ?? 0, text: 'Media request failed.' }, context, this.response ?? null, stats)
    })
  }
}
