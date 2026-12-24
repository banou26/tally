import { afterEach, expect, it, vi } from 'vite-plus/test'
import type { MediaFetch } from '../../../src/player/request'
import { PlaybackRefused, RecordingRestricted, twitchSource } from '../../../src/player/twitch'
import { sourceRequest, thumbnailSource, watchSource } from '../../../src/player/source'
import { knownClient } from '../../../src/catalog'
import origins from '../../../src/origins.json'

const signal = new AbortController().signal
const client = 'b'.repeat(30)
const page = `<script>const service="https://gql.twitch.tv/gql",clientId="${client}";
  var query='query PlaybackAccessToken_Template($login: String!) { streamPlaybackAccessToken(channelName: $login) { value signature authorization { isForbidden } } }'</script>`
const sample = { value: 'example +%&=', signature: 'signature', authorization: { isForbidden: false } }
const previewPage = page.replace('$login: String!', '$login: String!, $playerType: String!')
  .replace('channelName: $login', 'channelName: $login, params: {playerType: $playerType}')
const reply = (grant: unknown) => Response.json({ data: { streamPlaybackAccessToken: grant } })
// Twitch no longer understands the question. Only its own page can tell what to ask now.
const unknown = () => Response.json({ errors: [{ message: 'Unknown argument' }] })
const path = (call: [string, RequestInit]) => call[0].split('?')[0]
const liveSource = (id: string, markup: string, send: MediaFetch, signal: AbortSignal) =>
  twitchSource({ kind: 'live', id }, markup, send, signal)
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('requests public playback for the selected channel without forwarding an account', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(reply(sample))
  const media = await liveSource('studio', page, send, signal)
  expect(send).toHaveBeenCalledTimes(1)
  const [url, init] = send.mock.calls[0]!
  expect(url).toBe('https://gql.twitch.tv/gql')
  expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual', signal, method: 'POST' })
  const headers = new Headers(init.headers)
  expect(headers.get('client-id')).toBe(client)
  expect(headers.has('cookie') || headers.has('authorization')).toBe(false)
  expect(JSON.parse(String(init.body))).toMatchObject({
    operationName: 'PlaybackAccessToken_Template',
    variables: { login: 'studio', isLive: true, isVod: false, vodID: '', platform: 'web', playerType: 'site' },
  })
  expect(media?.type).toBe('hls')
  const master = new URL(media!.url)
  expect(master.origin + master.pathname).toBe('https://usher.ttvnw.net/api/channel/hls/studio.m3u8')
  expect(master.searchParams.get('token')).toBe(sample.value)
  expect(master.searchParams.get('sig')).toBe(sample.signature)
})

it('asks for animated thumbnails directly, without requesting the full stream, audio-only or picture-by-picture', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(reply(sample))
  const thumbnail = await thumbnailSource({ kind: 'live', id: 'studio' }, send, signal)
  expect(send).toHaveBeenCalledOnce()
  const [url, init] = send.mock.calls[0]!
  expect(url).toBe('https://gql.twitch.tv/gql')
  expect(JSON.parse(String(init.body)).variables).toMatchObject({
    login: 'studio', playerType: 'animated_thumbnails', isLive: true, isVod: false,
  })
  expect(init.credentials).toBe('omit')
  const master = new URL(thumbnail!.url)
  expect(master.pathname).toBe('/api/channel/hls/studio.m3u8')
  expect([...master.searchParams.keys()].sort()).toEqual(['sig', 'token'])
  expect(thumbnail?.preview).toBeUndefined()
})

it('never substitutes a regular player, alternate link or another channel for a declined or missing thumbnail', async () => {
  const denied = vi.fn<MediaFetch>().mockResolvedValueOnce(reply({ ...sample, authorization: { isForbidden: true } }))
  await expect(thumbnailSource({ kind: 'live', id: 'studio' }, denied, signal)).rejects.toThrow()
  expect(denied).toHaveBeenCalledOnce()
  const send = vi.fn<MediaFetch>()
  expect(await thumbnailSource({ kind: 'live', id: 'studio/other' }, send, signal)).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
  for (const template of [page, previewPage.replace('playerType: $playerType', 'playerType: "site"')
    .replace('signature', 'signature videoPlaybackAccessToken(params: {playerType: $playerType})')]) {
    send.mockResolvedValueOnce(unknown()).mockResolvedValueOnce(new Response(template, {
      headers: { Link: '<https://vod-secure.twitch.tv/file.m3u8>; rel="alternate"; type="application/x-mpegURL"' },
    }))
    expect(await thumbnailSource({ kind: 'live', id: 'studio' }, send, signal)).toBeUndefined()
  }
  expect(send).toHaveBeenCalledTimes(4)
  const current = vi.fn<MediaFetch>().mockResolvedValueOnce(unknown()).mockResolvedValueOnce(new Response(previewPage))
    .mockResolvedValueOnce(reply(sample))
  expect((await thumbnailSource({ kind: 'live', id: 'studio' }, current, signal))?.type).toBe('hls')
  expect(current.mock.calls[1]?.[0]).toBe('https://www.twitch.tv/studio?no-mobile-redirect=true')
  expect(JSON.parse(String(current.mock.calls[2]?.[1].body)).variables.playerType).toBe('animated_thumbnails')
})

it('requests a public recording preview by ID, keeping the local playback position private', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(Response.json({ data: { videoPlaybackAccessToken: sample } }))
  const target = { kind: 'video' as const, id: '123', seconds: 12839 }
  const source = await thumbnailSource(target, send, signal)
  expect(source?.type).toBe('hls')
  expect(new URL(source!.url).pathname).toBe('/vod/123.m3u8')
  expect(source?.preview).toBeUndefined()
  expect(JSON.parse(String(send.mock.calls[0]?.[1].body)).variables).toMatchObject({
    isLive: false, isVod: true, vodID: '123', login: '', playerType: 'site',
  })
  for (const [url, init] of send.mock.calls) {
    expect(init.credentials).toBe('omit')
    expect(url + init.body).not.toContain('12839')
  }
  expect(await thumbnailSource({ ...target, id: 'archive' }, send, signal)).toBeUndefined()
  expect(send).toHaveBeenCalledOnce()
})

it('requests a separate, optional picture only for the same live selection and uses its own cancellation', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(reply(sample))
    .mockResolvedValueOnce(reply({ ...sample, value: 'preview', signature: 'second' }))
  const initial = new AbortController()
  const main = await liveSource('studio', page, send, initial.signal)
  expect(send).toHaveBeenCalledOnce()
  initial.abort()
  const stop = new AbortController()
  const picture = await main!.preview!(stop.signal)
  const [, request] = send.mock.calls[1]!
  expect(request).toMatchObject({ signal: stop.signal, credentials: 'omit', redirect: 'manual' })
  const body = JSON.parse(String(request.body))
  expect(body.variables).toMatchObject({ login: 'studio', playerType: 'picture-by-picture', isLive: true, isVod: false })
  expect(new Headers(request.headers).has('authorization')).toBe(false)
  expect(new URL(picture.url).searchParams.get('token')).toBe('preview')
  expect(new URL(picture.url).searchParams.get('sig')).toBe('second')
  expect(picture.preview).toBeUndefined()
  expect(send).toHaveBeenCalledTimes(2)
})

it('asks for the public recording of the running broadcast, and fails where there is none to play', async () => {
  const createdAt = '2026-01-01T12:00:00Z'
  const recording = { id: '42', createdAt, status: 'RECORDING', broadcastType: 'ARCHIVE', lengthSeconds: 600, restriction: null, owner: { login: 'studio' } }
  const directory = vi.spyOn(globalThis, 'fetch')
  const picture = async (isForbidden = false) => {
    const send = vi.fn<MediaFetch>(async (_, init) => JSON.parse(String(init.body)).variables.isVod
      ? Response.json({ data: { videoPlaybackAccessToken: { ...sample, authorization: { isForbidden } } } }) : reply(sample))
    const main = await liveSource('studio', page, send, signal)
    return new URL((await main!.preview!(signal, true)).url).pathname
  }
  const listed = (archiveVideo: unknown) => directory.mockResolvedValueOnce(
    Response.json({ data: { user: { login: 'studio', stream: { createdAt, archiveVideo } } } }))
  listed(recording)
  expect(await picture()).toBe('/vod/42.m3u8')
  for (const other of [null, { ...recording, restriction: { type: 'SUB_ONLY' } }, { ...recording, status: 'RECORDED' }]) {
    listed(other)
    await expect(picture()).rejects.toThrow('No public recording.')
  }
  listed(recording)
  await expect(picture(true)).rejects.toThrow('Playback unavailable.')
  // Only an interrupted request is worth a second one, so its reason has to arrive.
  directory.mockRejectedValueOnce(new TypeError('Offline'))
  await expect(picture()).rejects.toThrow(TypeError)
})

it('a declined companion does not retry or change the original playback decision', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(reply(sample))
    .mockResolvedValueOnce(reply({ ...sample, authorization: { isForbidden: true } }))
  const main = await liveSource('studio', page, send, signal)
  const url = main!.url
  await expect(main!.preview!(signal)).rejects.toThrow()
  expect(main!.url).toBe(url)
  await expect(main!.preview!(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(send).toHaveBeenCalledTimes(2)
})

it('does not start an operation for other pages, unexpected markup or an invalid channel', async () => {
  const send = vi.fn<MediaFetch>()
  for (const markup of [page.replace('gql.twitch.tv', 'unrelated.test'), page.replace('PlaybackAccessToken_Template', 'Other'),
    page.replace('streamPlaybackAccessToken', 'videoPlaybackAccessToken'), '<video src="https://video.example/anything.mp4">']) {
    expect(await liveSource('studio', markup, send, signal)).toBeUndefined()
  }
  expect(await liveSource('foo/bar', page, send, signal)).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

it('refuses denied, missing, incomplete and redirected playback responses', async () => {
  for (const response of [reply(null), reply({ ...sample, authorization: { isForbidden: true } }),
    reply({ ...sample, authorization: null }), reply({ ...sample, signature: '' }), reply({ ...sample, value: {} }),
    Response.json({ errors: [{}], data: { streamPlaybackAccessToken: sample } }),
    new Response(null, { status: 403 }), new Response(null, { status: 302, headers: { location: 'https://elsewhere.test/' } })]) {
    const send = vi.fn<MediaFetch>().mockResolvedValueOnce(response)
    await expect(liveSource('studio', page, send, signal)).rejects.toThrow()
    expect(send).toHaveBeenCalledOnce()
  }
})

const channel = { kind: 'live', id: 'studio' } as const

it('starts a channel with one question, without downloading Twitch\u2019s page', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(reply(sample))
  const details = vi.fn()
  const result = await watchSource(channel, send, signal, details)
  expect(result).toMatchObject({ autoplay: true, source: { type: 'hls' } })
  expect(send).toHaveBeenCalledOnce()
  const [url, init] = send.mock.calls[0]!
  expect(url).toBe('https://gql.twitch.tv/gql')
  expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual', method: 'POST' })
  const body = JSON.parse(String(init.body))
  expect(body.variables).toMatchObject({ login: 'studio', playerType: 'site' })
  // Every variable the question declares must be sent, and it must ask for Twitch's explicit decision.
  for (const [, name] of body.query.matchAll(/\$(\w+):/g)) expect(body.variables).toHaveProperty(name)
  expect(body.query).toContain('authorization { isForbidden }')
  expect(details).not.toHaveBeenCalled()
})

it('takes a refusal as final, without asking again or reading Twitch\u2019s page', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(reply({ ...sample, authorization: { isForbidden: true } }))
  await expect(watchSource(channel, send, signal)).rejects.toThrow('Playback unavailable.')
  expect(send).toHaveBeenCalledOnce()
})

it('asks what Twitch\u2019s own page asks when its answer cannot be read, then keeps the page\u2019s ID', async () => {
  for (const answer of [unknown(), new Response(null, { status: 400 }), reply(null), new Response('<html>')]) {
    const send = vi.fn<MediaFetch>().mockResolvedValueOnce(answer).mockResolvedValueOnce(new Response(page))
      .mockResolvedValueOnce(reply(sample))
    const result = await watchSource(channel, send, signal)
    expect(result.source?.type).toBe('hls')
    expect(send.mock.calls.map(path)).toEqual(['https://gql.twitch.tv/gql', 'https://www.twitch.tv/studio', 'https://gql.twitch.tv/gql'])
    expect(new Headers(send.mock.calls[2]![1].headers).get('client-id')).toBe(client)
    expect(knownClient()).toBe(client)
  }
})

it('takes it as final when Twitch’s page finds nothing to play either', async () => {
  for (const [target, data] of [
    [channel, { streamPlaybackAccessToken: null }],
    [{ kind: 'video', id: '123', seconds: 0 }, { videoPlaybackAccessToken: null }],
    [{ kind: 'clip', id: 'Gone' }, { clip: null }],
  ] as const) {
    const send = vi.fn<MediaFetch>(async address => address === 'https://gql.twitch.tv/gql' ? Response.json({ data }) : new Response(page))
    await expect(watchSource(target, send, signal)).rejects.toBeInstanceOf(PlaybackRefused)
    expect(send).toHaveBeenCalledTimes(3)
  }
})

it('looks up the archive folder of a restricted recording on its page, without asking for playback twice', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(Response.json({
    data: { videoPlaybackAccessToken: { ...sample, authorization: { isForbidden: true } } },
  })).mockResolvedValueOnce(new Response(page + '<meta property="og:image" content="https://static-cdn.jtvnw.net/cf_vods/' +
    'd2nvs31859zcd8/abcdef0123456789abcd_studio_123456789_1700000000//thumb/thumb0-640x360.jpg">'))
  const failure = await watchSource({ kind: 'video', id: '123', seconds: 0 }, send, signal).then(() => undefined, (error: unknown) => error)
  expect(failure).toMatchObject({ archiveHint: expect.anything(), clientId: client })
  expect(send.mock.calls.map(path)).toEqual(['https://gql.twitch.tv/gql', 'https://www.twitch.tv/videos/123'])
})

it('retries a temporary lookup once, refreshing the read and keeping the original deadline', async () => {
  vi.useFakeTimers()
  for (const step of ['playback', 'document']) {
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    const temporary = new Response(new ReadableStream({ cancel }), { status: 502 })
    const send = vi.fn<MediaFetch>()
    if (step === 'document') send.mockResolvedValueOnce(unknown())
    send.mockResolvedValueOnce(temporary)
    if (step === 'document') send.mockResolvedValueOnce(new Response(page))
    send.mockResolvedValueOnce(reply(sample))
    const result = watchSource(channel, send, signal)
    await vi.advanceTimersByTimeAsync(999)
    expect(cancel).toHaveBeenCalledOnce()
    const before = step === 'document' ? 2 : 1
    expect(send).toHaveBeenCalledTimes(before)
    await vi.advanceTimersByTimeAsync(1)
    expect((await result).source?.type).toBe('hls')
    expect(send).toHaveBeenCalledTimes(step === 'document' ? 4 : 2)
    expect(send.mock.calls.every(([, options]) => options.signal === send.mock.calls[0]![1].signal)).toBe(true)
    const seconds = send.mock.calls.slice(before - 1, before + 1).map(([, options]) => new Headers(options.headers).get('x-tally-live-second'))
    if (step === 'document') expect(seconds[0]).toBeNull()
    expect(seconds[1]).toBeTruthy()
    expect(seconds[0]).not.toBe(seconds[1])
  }
})

it('bounds temporary lookup retries across the page and playback request and respects Retry-After', async () => {
  vi.useFakeTimers()
  // One retry for the question, none left for the page.
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(unknown()).mockResolvedValueOnce(new Response(null, { status: 504 }))
  const failure = expect(watchSource(channel, send, signal)).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(3000)
  await failure
  expect(send).toHaveBeenCalledTimes(3)
  for (const status of [403, 404, 429, 503]) {
    const headers = new Headers()
    if (status === 503) headers.set('Retry-After', '30')
    const refused = vi.fn<MediaFetch>().mockResolvedValueOnce(new Response(null, { status, headers }))
    const done = expect(watchSource(channel, refused, signal)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(3000)
    await done
    expect(refused).toHaveBeenCalledOnce()
  }
})

it('switching channels cancels a pending lookup retry', async () => {
  vi.useFakeTimers()
  const stop = new AbortController()
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(new Response(null, { status: 503 }))
  const failure = expect(watchSource(channel, send, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(400)
  stop.abort()
  await failure
  await vi.advanceTimersByTimeAsync(1000)
  expect(send).toHaveBeenCalledOnce()
})

it('refreshes moving Twitch playlists over FKN without varying immutable fragment and range reads', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(10_000)
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(reply(sample)).mockImplementation(async () => new Response('ok'))
  const media = (await liveSource('studio', page, send, signal))!
  const read = sourceRequest(send, media)
  const delivery = 'https://video.demo.ttvnw.net/show/'
  await read(media.url, signal)
  await read(delivery + 'index.m3u8?source=1', signal)
  vi.setSystemTime(12_000)
  await read(delivery + 'index.m3u8?source=1', signal)
  await read(delivery + 'part.ts', signal)
  send.mockResolvedValueOnce(new Response('part', { status: 206, headers: { 'Content-Range': 'bytes 0-3/8' } }))
  await read(delivery + 'part.ts', signal, { start: 0, end: 4 })
  const visits = send.mock.calls.map(([, init]) => new Headers(init.headers))
  expect(visits.map(h => h.get('x-tally-live-second'))).toEqual(['10', '10', '10', '12', null, null])
  expect(visits.at(-1)?.get('range')).toBe('bytes=0-3')
  expect(send.mock.calls[2]?.[0]).toBe(send.mock.calls[3]?.[0])
})

it('keeps the recording time local and accepts any CloudFront server that Twitch names for it', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(Response.json({ data: { videoPlaybackAccessToken: sample } }))
    .mockImplementation(async () => new Response('ok'))
  const video = (await twitchSource({ kind: 'video', id: '123', seconds: 87 }, page, send, signal))!
  expect(video.preview).toBeUndefined()
  const body = JSON.parse(String(send.mock.calls[0]?.[1].body))
  expect(body.variables).toMatchObject({ login: '', isLive: false, isVod: true, vodID: '123' })
  expect(body.query).toContain('authorization { isForbidden }')
  expect(body.variables.seconds).toBeUndefined()
  const url = new URL(video.url)
  expect(url.pathname).toBe('/vod/123.m3u8')
  expect(url.searchParams.get('nauth')).toBe(sample.value)
  expect(url.searchParams.get('nauthsig')).toBe(sample.signature)
  const delivery = 'https://d1newserver00.cloudfront.net/index.m3u8'
  const read = sourceRequest(send, video)
  await read(delivery, signal)
  await expect(read('https://media.example/part.ts', signal)).rejects.toThrow()
  // Neither a live channel nor an address the viewer entered leads there.
  for (const url of ['https://usher.ttvnw.net/api/channel/hls/studio.m3u8', 'https://media.example/index.m3u8']) {
    await expect(sourceRequest(send, { type: 'hls', url })(delivery, signal)).rejects.toThrow()
  }
  expect(send).toHaveBeenCalledTimes(2)
})

const clipReply = (qualities: unknown, permission: unknown = sample) => Response.json({
  data: { clip: { playbackAccessToken: permission, videoQualities: qualities } },
})
const clip = { kind: 'clip', id: 'example' } as const
const host = origins['Clip playback'][0]!
const address = 'https://' + host + '/public.mp4?version=2'
const available = { quality: '720', sourceURL: address }

it('chooses the highest usable clip rendition, preserves its path and encodes only the current clip grant', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(clipReply([
    { quality: '1080', sourceURL: 'https://unrelated.example/other.mp4' }, available,
    { quality: '360', sourceURL: 'https://' + host + '/smaller.mp4' },
  ]))
  const file = await twitchSource(clip, page, send, signal)
  expect(file?.type).toBe('mp4')
  const link = new URL(file!.url)
  expect(link.hostname).toBe(host)
  expect(link.pathname).toBe('/public.mp4')
  expect(Object.fromEntries(link.searchParams)).toEqual({ version: '2', token: sample.value, sig: sample.signature })
  expect(JSON.parse(String(send.mock.calls[0]?.[1].body)).variables).toEqual({ slug: 'example' })
})

it('never sends a clip grant to an unlisted origin or accepts an implicit access decision', async () => {
  const disallowed = [address.replace('https:', 'http:'), address.replace(host, host + '.example'),
    address.replace(host, 'user@' + host), address.replace(host, host + ':8443'), address.replace('.mp4', '.html')]
  for (const response of [clipReply(disallowed.map(sourceURL => ({ ...available, sourceURL }))), clipReply([]),
    clipReply([available], { ...sample, authorization: undefined }), clipReply([available], null),
    clipReply([available], { ...sample, authorization: { isForbidden: true } })]) {
    const send = vi.fn<MediaFetch>().mockResolvedValueOnce(response)
    await expect(twitchSource(clip, page, send, signal)).rejects.toThrow()
    expect(send).toHaveBeenCalledOnce()
  }
})

it('keeps a recording\u2019s refusal when the page that could name its archive cannot be read', async () => {
  const refused = () => Response.json({ data: { videoPlaybackAccessToken: { ...sample, authorization: { isForbidden: true } } } })
  const broken = () => new Response(new ReadableStream({ pull(reader) { reader.error(new TypeError('Connection lost')) } }))
  for (const page of [() => new Response(null, { status: 403 }), () => { throw new TypeError('Offline') }, broken]) {
    const send = vi.fn<MediaFetch>().mockResolvedValueOnce(refused()).mockImplementation(async () => page())
    await expect(watchSource({ kind: 'video', id: '123', seconds: 0 }, send, signal)).rejects.toBeInstanceOf(RecordingRestricted)
  }
})
