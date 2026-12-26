import { afterEach, expect, it, vi } from 'vite-plus/test'
import type { LoaderCallbacks, LoaderConfiguration, LoaderContext } from 'hls.js'
import { streamLoader } from '../../../src/player/loader'
import { MediaError, mediaRequest, readBytes, refused } from '../../../src/player/request'

const signal = new AbortController().signal
const url = 'https://media.test/live/master.m3u8'
const allowed = (u: URL) => u.hostname === 'media.test'
const config = { loadPolicy: { maxTimeToFirstByteMs: 2200, maxLoadTimeMs: 8000 } } as LoaderConfiguration
const context = { url, type: 'manifest', responseType: 'text' } as LoaderContext
const callbacks = () => ({
  onProgress: vi.fn(), onSuccess: vi.fn(), onAbort: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(),
}) satisfies LoaderCallbacks<LoaderContext>
afterEach(() => vi.useRealTimers())

it('preserves the server retry time for a rate-limited picture without keeping the response', () => {
  const now = Date.UTC(2026, 0, 1, 12)
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const limited = (delay: string) => new MediaError(new Response(null, { status: 429, headers: { 'Retry-After': delay } }))
  expect(limited('90').retryAt).toBe(now + 90_000)
  expect(limited(new Date(now + 42_000).toUTCString()).retryAt).toBe(now + 42_000)
  expect(limited('not a time').retryAt).toBe(now + 30_000)
  expect(new MediaError(new Response(null, { status: 403 })).retryAt).toBeUndefined()
})

it('tells a refusal from a server that is busy or gone', () => {
  expect([401, 403, 404, 410].map(refused)).toEqual([true, true, true, true])
  expect([undefined, 0, 200, 408, 429, 500, 503].some(status => refused(status))).toBe(false)
})

it('resolves a relative redirect through the same transport and keeps the effective URL when FKN omits it', async () => {
  const send = vi.fn().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '../dir/list.m3u8' } }))
    .mockResolvedValueOnce(new Response('#EXTM3U'))
  const answer = await mediaRequest(send, allowed)(url, signal)
  expect(answer.url).toBe('https://media.test/dir/list.m3u8')
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1]?.[1]).toMatchObject({ signal, credentials: 'omit', redirect: 'manual' })
  expect(send.mock.calls[1]?.[1].headers.get('Authorization')).toBeNull()
})

it('refuses unapproved destinations, including a redirect, and closes unused responses', async () => {
  const cancel = vi.fn()
  const send = vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }), {
    status: 302, headers: { location: 'https://elsewhere.test/segment' },
  }))
  const read = mediaRequest(send, allowed)
  for (const u of ['http://media.test/', 'https://user@media.test/', 'https://elsewhere.test/', 'blob:test', 'https://media.test:88/a']) {
    await expect(read(u, signal)).rejects.toThrow()
  }
  await expect(read(url, signal, { start: 8, end: 2 })).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  await expect(read(url, signal)).rejects.toThrow()
  expect(send).toHaveBeenCalledOnce()
  expect(cancel).toHaveBeenCalledOnce()
})

it('rejects oversize media even when the length is unknown or inaccurate', async () => {
  for (const length of [null, '1', '120']) {
    const cancel = vi.fn()
    const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(10)) }, cancel })
    const response = new Response(body, { headers: length ? { 'content-length': length } : {} })
    await expect(readBytes(response, signal, 9)).rejects.toThrow('too large')
    expect(cancel).toHaveBeenCalledOnce()
  }
})

it('delivers multi-chunk media in order without retaining completed chunks until EOF', async () => {
  const first = new Uint8Array([1, 2])
  const second = new Uint8Array([3, 4])
  const stream = new ReadableStream({
    start(c) { c.enqueue(first); c.enqueue(second); c.close() },
  })
  const response = new Response(stream, { headers: { 'content-length': '4' } })
  const counts: number[] = []
  const bytes = await readBytes(response, signal, 10, size => {
    counts.push(size)
    if (size === 2) first.fill(0)
  })
  expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3, 4])
  expect(counts).toEqual([2, 4])
})

it('rejects incomplete or excessive plain response bodies but measures encoded bodies after decoding', async () => {
  for (const length of ['3', '6']) {
    const response = new Response('test', { headers: { 'content-length': length } })
    await expect(readBytes(response, signal, 10)).rejects.toThrow()
    expect(response.body?.locked).toBe(false)
  }
  const encoded = new Response('text', { headers: { 'content-encoding': 'gzip', 'content-length': '21' } })
  expect(new TextDecoder().decode(await readBytes(encoded, signal, 10))).toBe('text')
})

it('stops a stalled wait for the response head and discards any late body', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const later = Promise.withResolvers<Response>()
  const rejected = vi.fn()
  const read = mediaRequest(() => later.promise, allowed)(url, controller.signal).catch(rejected)
  controller.abort()
  await vi.advanceTimersByTimeAsync(0)
  expect(rejected).toHaveBeenCalledWith(controller.signal.reason)
  const cancel = vi.fn()
  later.resolve(new Response(new ReadableStream({ cancel })))
  await vi.advanceTimersByTimeAsync(0)
  await read
  expect(cancel).toHaveBeenCalledOnce()
})

it('reports an upstream refusal even when closing its body never settles', async () => {
  vi.useFakeTimers()
  const cancel = vi.fn(() => new Promise<void>(() => {}))
  const response = new Response(new ReadableStream({ cancel }), { status: 403 })
  const rejected = vi.fn()
  void mediaRequest(async () => response, allowed)(url, signal).catch(rejected)
  await vi.advanceTimersByTimeAsync(0)
  expect(cancel).toHaveBeenCalledOnce()
  expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ status: 403 }))
})

it('does not deliver an unsolicited partial response as a complete resource', async () => {
  const cancel = vi.fn()
  const partial = new Response(new ReadableStream({ cancel }), {
    status: 206, headers: { 'content-range': 'bytes 2-8/1000' },
  })
  const read = mediaRequest(async () => partial, allowed)
  await expect(read(url, signal)).rejects.toThrow('range')
  expect(cancel).toHaveBeenCalledOnce()
})

it('cancels an unfinished FKN response when playback changes', async () => {
  const cancel = vi.fn()
  const response = new Response(new ReadableStream({ cancel }))
  const controller = new AbortController()
  const pending = readBytes(response, controller.signal, 10)
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancel).toHaveBeenCalledOnce()
  expect(response.body?.locked).toBe(false)
})

it('handles complete fragments with the empty bounds hls.js uses for whole segments', async () => {
  const cb = callbacks()
  const send = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3, 4]), { headers: { Age: '3' } }))
  const Loader = streamLoader(mediaRequest(send, allowed))
  const loader = new Loader()
  const stats = loader.stats
  loader.load({ ...context, responseType: 'arraybuffer', rangeStart: 0, rangeEnd: 0 }, config, cb)
  await vi.waitFor(() => expect(cb.onSuccess.mock.calls.length + cb.onError.mock.calls.length).toBe(1))
  expect(cb.onError).not.toHaveBeenCalled()
  expect(cb.onProgress).toHaveBeenCalledOnce()
  expect(cb.onSuccess.mock.calls[0]?.[0].data.byteLength).toBe(4)
  expect(cb.onSuccess.mock.calls[0]?.[1]).toBe(stats)
  expect(stats).toMatchObject({ loaded: 4, total: 4 })
  expect(loader.getCacheAge()).toBe(3)
  expect(send.mock.calls[0]?.[1].headers.has('Range')).toBe(false)
  loader.destroy()
  expect(cb.onAbort).not.toHaveBeenCalled()
})

it('says how many cuts have left a playlist, unless it says so itself', async () => {
  const lists = [
    '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\na.ts\n#EXT-X-DISCONTINUITY\nb.ts\n',
    '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:8\n#EXT-X-DISCONTINUITY\nb.ts\nc.ts\n',
    '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:9\nc.ts\n',
    '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:9\n#EXT-X-DISCONTINUITY-SEQUENCE:5\nc.ts\n',
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\na.m3u8\n',
  ]
  const Loader = streamLoader(mediaRequest(async () => new Response(lists.shift()), allowed))
  const said = []
  while (lists.length) {
    const cb = callbacks()
    new Loader().load({ ...context }, config, cb)
    await vi.waitFor(() => expect(cb.onSuccess).toHaveBeenCalledOnce())
    said.push([...(cb.onSuccess.mock.calls[0]![0].data as string).matchAll(/DISCONTINUITY-SEQUENCE:(\d+)/g)].map(match => match[1]))
  }
  expect(said).toEqual([['0'], ['0'], ['1'], ['5'], []])
})

it('translates an exclusive HLS range end and requires the exact bytes to arrive', async () => {
  for (const [status, range, bytes] of [[206, 'bytes 3-6/12', 4], [200, '', 12], [206, 'bytes 2-5/12', 4], [206, 'bytes 3-6/12', 1]] as const) {
    const send = vi.fn().mockResolvedValue(new Response(new Uint8Array(bytes), { status, headers: { 'Content-Range': range } }))
    const Loader = streamLoader(mediaRequest(send, allowed))
    const cb = callbacks()
    new Loader().load({ ...context, responseType: 'arraybuffer', rangeStart: 3, rangeEnd: 7 }, config, cb)
    await vi.waitFor(() => expect(cb.onSuccess.mock.calls.length + cb.onError.mock.calls.length).toBe(1))
    expect(send.mock.calls[0]?.[1].headers.get('Range')).toBe('bytes=3-6')
    expect(cb.onSuccess).toHaveBeenCalledTimes(status === 206 && range === 'bytes 3-6/12' && bytes === 4 ? 1 : 0)
  }
})

it.each(['abort', 'destroy', 'timeout'])('settles %s only once and ignores a late response', async action => {
  vi.useFakeTimers()
  const later = Promise.withResolvers<Response>()
  const send = vi.fn(() => later.promise)
  const Loader = streamLoader(mediaRequest(send, allowed))
  const loader = new Loader()
  const cb = callbacks()
  loader.load(context, config, cb)
  if (action === 'timeout') await vi.advanceTimersByTimeAsync(2300)
  else if (action === 'abort') loader.abort()
  else loader.destroy()
  const cancel = vi.fn()
  later.resolve(new Response(new ReadableStream({ cancel })))
  await vi.advanceTimersByTimeAsync(9000)
  expect(cb.onAbort).toHaveBeenCalledTimes(action === 'abort' ? 1 : 0)
  expect(cb.onTimeout).toHaveBeenCalledTimes(action === 'timeout' ? 1 : 0)
  expect(cb.onSuccess).not.toHaveBeenCalled()
  expect(cb.onError).not.toHaveBeenCalled()
  expect(cancel).toHaveBeenCalledOnce()
})

it.each(['abort', 'destroy'] as const)('respects %s during the last progress notification', async action => {
  vi.useFakeTimers()
  const Loader = streamLoader(mediaRequest(async () => new Response('#EXTM3U'), allowed))
  const loader = new Loader()
  const cb = callbacks()
  cb.onProgress.mockImplementation(() => loader[action]())
  loader.load(context, config, cb)
  await vi.advanceTimersByTimeAsync(0)
  expect(cb.onProgress).toHaveBeenCalledOnce()
  expect(cb.onSuccess).not.toHaveBeenCalled()
  expect(cb.onError).not.toHaveBeenCalled()
  expect(cb.onAbort).toHaveBeenCalledTimes(action === 'abort' ? 1 : 0)
})

it('asks again every second while there is no connection, and only until the deadline', async () => {
  vi.useFakeTimers()
  let there = false
  const parts = (...chunks: (string | Error)[]) => new Response(new ReadableStream({ pull(stream) {
    const next = chunks.shift()
    if (next instanceof Error) stream.error(next)
    else if (next === undefined) stream.close()
    else stream.enqueue(new TextEncoder().encode(next))
  } }))
  const send = vi.fn(async () => {
    if (!there) throw Error('The relay is gone')
    // The line breaks twice more in the middle of the answer, the second time without a word, and then there is none again.
    if (send.mock.calls.length === 3) return parts('#EXT', Error('The relay is gone'))
    if (send.mock.calls.length === 4) return new Response('#EXT', { headers: { 'Content-Length': '7' } })
    if (send.mock.calls.length === 5) throw Error('The relay is gone')
    return parts('#EXT', 'M3U')
  })
  const Loader = streamLoader(mediaRequest(send, allowed))
  const late = callbacks()
  new Loader().load({ ...context }, config, late)
  await vi.advanceTimersByTimeAsync(1100)
  expect(send).toHaveBeenCalledTimes(2)
  there = true
  await vi.advanceTimersByTimeAsync(4000)
  expect(late.onSuccess).toHaveBeenCalledWith({ url, code: 200, data: '#EXTM3U' }, expect.anything(), expect.anything(), expect.anything())
  expect(send).toHaveBeenCalledTimes(6)
  there = false
  const never = callbacks()
  new Loader().load({ ...context }, config, never)
  await vi.advanceTimersByTimeAsync(2100)
  expect(never.onTimeout).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(never.onTimeout).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledTimes(9)
  expect([late.onError, never.onError, never.onSuccess].flatMap(call => call.mock.calls)).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it('reports an answer at once, whatever it says', async () => {
  vi.useFakeTimers()
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 404 }))
  const answer = callbacks()
  new (streamLoader(mediaRequest(send, allowed)))().load({ ...context }, config, answer)
  await vi.advanceTimersByTimeAsync(5000)
  expect(answer.onError).toHaveBeenCalledWith({ code: 404, text: 'Media request failed.' }, expect.anything(), null, expect.anything())
  expect(send).toHaveBeenCalledOnce()
})

it('leaves a file that breaks off every time to hls.js, which can take a smaller one', async () => {
  vi.useFakeTimers()
  const send = vi.fn(async () => new Response('#EXT', { headers: { 'Content-Length': '7' } }))
  const Loader = streamLoader(mediaRequest(send, allowed))
  const cb = callbacks()
  new Loader().load({ ...context }, config, cb)
  await vi.advanceTimersByTimeAsync(1900)
  expect(cb.onError).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(200)
  expect(cb.onError).toHaveBeenCalledOnce()
  expect(cb.onError.mock.calls[0]?.[0]).toMatchObject({ code: 0 })
  expect(send).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})
