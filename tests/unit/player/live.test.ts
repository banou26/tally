import { afterEach, expect, it, vi } from 'vite-plus/test'
import type { MediaFetch } from '../../../src/player/request'
import { liveSource } from '../../../src/player/live'
import { sourceRequest } from '../../../src/player/source'

const signal = new AbortController().signal
const client = 'b'.repeat(30)
const page = `<script>const service="https://gql.twitch.tv/gql",clientId="${client}";
  var query='query PlaybackAccessToken_Template($login: String!) { streamPlaybackAccessToken(channelName: $login) { value signature authorization { isForbidden } } }'</script>`
const sample = { value: 'example +%&=', signature: 'signature', authorization: { isForbidden: false } }
const reply = (grant: unknown) => Response.json({ data: { streamPlaybackAccessToken: grant } })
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
