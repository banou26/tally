import type { Level } from 'hls.js'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { viewerMaster } from '../../../src/player/subscriber'
import { viewerLevels } from '../../../src/player/viewer-levels'

const location = { origin: 'https://www.twitch.tv', pathname: '/lake' }
const media = 'https://edge.playlist.ttvnw.net/'
const guest = media + 'public.m3u8'
const member = media + 'viewer.m3u8'
const attrs = { VIDEO: 'source', RESOLUTION: '1280x720', CODECS: 'avc1.42e01e' }
const levels = [{ uri: guest, attrs, height: 720 }] as Level[]
const variant = '#EXT-X-STREAM-INF:VIDEO="source",RESOLUTION=1280x720,CODECS="avc1.42e01e",BANDWIDTH=1000000'
const master = '#EXTM3U\n' + variant + '\n' + member + '\n'

const fixture = (channel = 'lake', user = 42, forbidden = false) => {
  const reply = Response.json({ data: { streamPlaybackAccessToken: {
    authorization: { isForbidden: forbidden }, signature: 'test', value: JSON.stringify({ channel, user_id: user }),
  } } })
  Object.defineProperty(reply, 'url', { value: 'https://gql.twitch.tv/gql' })
  const player = { request: Promise.resolve(reply), contentType: 'live', playerType: 'site', platform: 'web' }
  const get = vi.fn(async (_url: URL, _init: RequestInit) => new Response(master.replace('#EXTM3U', '#EXTM3U\n#EXT-X-SESSION-DATA:VALUE="private"')))
  vi.stubGlobal('location', { ...location })
  vi.stubGlobal('window', { __vat: player })
  vi.stubGlobal('fetch', get)
  return { get, player, reply }
}

afterEach(() => vi.unstubAllGlobals())

it('uses the original page decision without consuming it and returns only the renditions', async () => {
  const { get, reply } = fixture()
  expect(await viewerMaster('lake')).toBe(master)
  expect(reply.bodyUsed).toBe(false)
  expect(get).toHaveBeenCalledOnce()
  const [address, init] = get.mock.calls[0]!
  expect(address.origin + address.pathname).toBe('https://usher.ttvnw.net/api/channel/hls/lake.m3u8')
  expect(address.searchParams.get('sig')).toBe('test')
  expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' })
  expect(init.headers).toBeUndefined()
})

it('never requests a master for another channel, a guest, a refusal, a spent response or a recording', async () => {
  for (const check of [fixture('river'), fixture('lake', 0), fixture('lake', 42, true)]) {
    vi.stubGlobal('window', { __vat: check.player })
    vi.stubGlobal('fetch', check.get)
    expect(await viewerMaster('lake')).toBeUndefined()
    expect(check.get).not.toHaveBeenCalled()
  }
  const { get, player, reply } = fixture()
  player.contentType = 'vod'
  expect(await viewerMaster('lake')).toBeUndefined()
  player.contentType = 'live'
  vi.stubGlobal('location', { ...location, origin: 'https://other.test' })
  expect(await viewerMaster('lake')).toBeUndefined()
  vi.stubGlobal('location', location)
  await reply.text()
  expect(await viewerMaster('lake')).toBeUndefined()
  expect(get).not.toHaveBeenCalled()
})

const refresh = () => {
  const request = vi.fn(async (url: string) => ({ url, response: new Response('#EXTM3U') }))
  const controller = new AbortController()
  const viewer = viewerLevels(request)
  const load = () => viewer.read(guest, new AbortController().signal)
  return { request, controller, load, use: (text: string) => viewer.use(levels, text, controller.signal) }
}

it('retains the original rendition on a codec mismatch, duplicate rendition or untrusted origin', async () => {
  const { use, load } = refresh()
  for (const body of [
    master.replace('avc1.42e01e', 'hvc1'), master.replace('1280x720', '1920x1080'),
    master + variant + '\n' + member + '\n', master.replace(media, 'https://edge.playlist.ttvnw.net.test/'),
    master.replace(media, 'http://edge.playlist.ttvnw.net/'),
  ]) {
    use(body)
    expect((await load()).url).toBe(guest)
  }
})

it('uses matching renditions until logout and discards a response that arrives after logout', async () => {
  const { use, load, controller } = refresh()
  use(master)
  expect((await load()).url).toBe(member)
  const late = load()
  controller.abort()
  expect((await late).url).toBe(guest)
  expect((await load()).url).toBe(guest)
})

it('keeps the existing stream after a failed viewer refresh without repeating the failure', async () => {
  const { request, use, load } = refresh()
  use(master)
  request.mockRejectedValueOnce(Error('Expired'))
  expect((await load()).url).toBe(guest)
  expect((await load()).url).toBe(guest)
  expect(request.mock.calls.map(([url]) => url)).toEqual([member, guest, guest])
})
