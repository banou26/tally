import { afterEach, expect, it, vi } from 'vite-plus/test'
import { channelSource, sourceLink, sourceRequest, thumbnailSource, watchPoster, watchSource } from '../../../src/player/source'

const origin = 'https://video.example.com'
const controller = () => new AbortController()
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('resolves a provider using only the public target and never a playback position', async () => {
  expect(channelSource({ kind: 'live', id: 'studio' }, origin)).toEqual({ type: 'hls', url: origin + '/live/studio.m3u8' })
  expect(channelSource({ kind: 'clip', id: 'Demo-1' }, origin)).toEqual({ type: 'mp4', url: origin + '/clip/Demo-1.mp4' })
  vi.stubEnv('VITE_TALLY_MEDIA_ORIGIN', origin)
  const send = vi.fn()
  const resolved = await watchSource({ kind: 'video', id: '1234', seconds: 37 }, send, controller().signal)
  expect(resolved.source).toEqual({ type: 'hls', url: origin + '/video/1234.m3u8' })
  expect(await thumbnailSource({ kind: 'live', id: 'studio' }, send, controller().signal)).toEqual({ type: 'hls', url: origin + '/live/studio.m3u8' })
  expect(await thumbnailSource({ kind: 'video', id: '1234', seconds: 37 }, send, controller().signal))
    .toEqual({ type: 'hls', url: origin + '/video/1234.m3u8' })
  expect(send).not.toHaveBeenCalled()
  for (const bad of [origin + '/extra', origin + '?q=1', origin + '#x', 'https://user@media.example', 'https://localhost']) {
    expect(() => channelSource({ kind: 'live', id: 'art' }, bad)).toThrow()
  }
})

it('accepts direct HTTPS sources and rejects arbitrary pages and non-public targets', () => {
  expect(sourceLink(origin + '/stream.M3U8?mode=live#time')).toEqual({ url: origin + '/stream.M3U8?mode=live', type: 'hls' })
  expect(sourceLink(origin + '/clip.mp4')).toEqual({ url: origin + '/clip.mp4', type: 'mp4' })
  for (const address of ['https://twitch.tv/hi', 'https://player.twitch.tv/video.mp4', 'https://clips.twitch.tv/embed',
    'https://www.twitch.tv/videos/123', 'https://user@video.example/file.mp4', 'http://video.example/show.m3u8',
    'https://127.0.0.1/show.mp4', 'https://192.168.10.1/test.mp4', 'https://[::1]/test.mp4', 'file:///test.mp4',
    'https://unrelated.local/file.mp4', 'https://test.invalid/what?video=.mp4', 'blob:https://video.example/file.mp4']) {
    expect(sourceLink(address)).toBeUndefined()
  }
})

it('limits media requests to the selected origin, including nested playlist targets', async () => {
  const send = vi.fn().mockResolvedValue(new Response('ok'))
  const request = sourceRequest(send, sourceLink(origin + '/master.m3u8')!)
  const { signal } = controller()
  for (const url of ['https://video.example.com.other.test/part.ts', 'https://other.test/file.mp4', 'data:video/mp4,abcd']) {
    await expect(request(url, signal)).rejects.toThrow()
  }
  expect(send).not.toHaveBeenCalled()
  await request(origin + '/lower/part.ts', signal)
  expect(send).toHaveBeenCalledOnce()
})

it('releases poster data when the viewer starts watching and discards non-images', async () => {
  const stop = controller()
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const send = vi.fn().mockResolvedValueOnce(new Response('image', { headers: { 'content-type': 'image/webp' } }))
    .mockResolvedValueOnce(new Response('html', { headers: { 'content-type': 'text/html' } }))
  const image = 'https://static-cdn.jtvnw.net/poster'
  const output = await watchPoster(image, send, stop.signal)
  expect(output).toMatch(/^blob:/)
  expect(await watchPoster(image, send, stop.signal)).toBeUndefined()
  stop.abort()
  expect(revoke).toHaveBeenCalledWith(output)
})

it('allows Mux manifests and segments only when the supplied stream uses its playback origin', async () => {
  const send = vi.fn(async () => new Response('media'))
  const read = sourceRequest(send, sourceLink('https://stream.mux.com/live.m3u8')!)
  const signal = controller().signal
  await read('https://manifest-demo.fastly.mux.com/live.m3u8', signal)
  await read('https://chunk-demo.fastly.mux.com/part.m4s', signal)
  expect(send).toHaveBeenCalledTimes(2)
  for (const bad of ['https://chunk-demo.mux.com.example/part', 'https://fakemux.com/part', 'https://api.mux.com/info']) {
    await expect(read(bad, signal)).rejects.toThrow()
  }
  const other = sourceRequest(send, sourceLink('https://media.example/master.m3u8')!)
  await expect(other('https://chunk-demo.fastly.mux.com/part.m4s', signal)).rejects.toThrow()
  expect(send).toHaveBeenCalledTimes(2)
})

it('distinguishes media types when a publisher supplies the format and ignores HTML', () => {
  expect(sourceLink(origin + '/delivery', 'application/vnd.apple.mpegurl; codecs=avc1')?.type).toBe('hls')
  expect(sourceLink(origin + '/file', 'video/mp4')?.type).toBe('mp4')
  expect(sourceLink(origin + '/example.mp4', 'text/html')).toBeUndefined()
  expect(sourceLink(origin + '/example.mp4', 'application/vnd.apple.mpegurl')).toBeUndefined()
  expect(sourceLink(origin + '/file')).toBeUndefined()
})

it('falls back to Twitch\u2019s desktop watch page, which mobile user agents can read without an opaque redirect', async () => {
  const seen: string[] = []
  const send = vi.fn(async (address: string, init: RequestInit) => {
    seen.push(address)
    const url = new URL(address)
    // Twitch no longer accepts the public ID Tally ships with.
    if (url.hostname === 'gql.twitch.tv' && new Headers(init.headers).get('client-id') !== 'a'.repeat(30)) return new Response(null, { status: 400 })
    if (url.hostname === 'www.twitch.tv') {
      if (url.searchParams.get('no-mobile-redirect') !== 'true') {
        return { ok: false, status: 0, type: 'opaqueredirect', headers: new Headers(), body: null } as unknown as Response
      }
      return new Response(
        '<script>var endpoint="https://gql.twitch.tv/gql",clientId="' + 'a'.repeat(30) + '";' +
        "var query='query PlaybackAccessToken_Template($login: String!) { streamPlaybackAccessToken(channelName: $login) { signature value authorization { isForbidden } } }'</script>",
      )
    }
    if (url.hostname === 'gql.twitch.tv') {
      return Response.json({ data: { videoPlaybackAccessToken: {
        value: 'token', signature: 'sig', authorization: { isForbidden: false },
      } } })
    }
    return new Response('{}')
  })
  const resolved = await watchSource({ kind: 'video', id: '1234', seconds: 15 }, send, controller().signal)
  expect(resolved.source?.type).toBe('hls')
  expect(resolved.source?.url).toContain('https://usher.ttvnw.net/vod/1234.m3u8?')
  expect(seen.map(address => address.split('?')[0])).toEqual(
    ['https://gql.twitch.tv/gql', 'https://www.twitch.tv/videos/1234', 'https://gql.twitch.tv/gql'])
  expect(seen[1]).toBe('https://www.twitch.tv/videos/1234?t=15s&no-mobile-redirect=true')
})
