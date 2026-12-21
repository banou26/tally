import type { Level } from 'hls.js'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { ViewerPlayback, viewerMaster } from '../../../src/player/subscriber'
import { viewerLevels } from '../../../src/player/viewer-levels'
import { MediaError } from '../../../src/player/request'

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

it('distinguishes a transient live lookup from a denial before deciding to retry', async () => {
  const { get, player } = fixture()
  player.request = Promise.reject(new TypeError('Connection interrupted'))
  expect(await viewerMaster('lake')).toBeNull()
  expect(get).not.toHaveBeenCalled()
  for (const [status, retry] of [[401, false], [403, false], [429, false], [503, true], [504, true]] as const) {
    const { get, player } = fixture()
    const reply = new Response(null, { status })
    Object.defineProperty(reply, 'url', { value: 'https://gql.twitch.tv/gql' })
    get.mockResolvedValueOnce(reply)
    expect(await viewerMaster('lake')).toBe(retry ? null : undefined)
    player.request = Promise.resolve(reply)
    expect(await viewerMaster('lake')).toBe(retry ? null : undefined)
    expect(get).toHaveBeenCalledOnce()
  }
  const slow = fixture()
  slow.get.mockResolvedValueOnce(new Response(null, { status: 503, headers: { 'Retry-After': '30' } }))
  expect(await viewerMaster('lake')).toBeUndefined()
  slow.get.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
  expect(await viewerMaster('lake')).toBeNull()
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
  expect(await viewerMaster('lake')).toBeNull()
  expect(get).not.toHaveBeenCalled()
})

const refresh = () => {
  const request = vi.fn(async (url: string) => ({ url, response: new Response('#EXTM3U') }))
  const controller = new AbortController()
  const viewer = viewerLevels(request)
  const load = () => viewer.read(guest, new AbortController().signal)
  return { request, controller, viewer, load, use: (text: string) => viewer.use(levels, text, controller.signal) }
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

it('keeps using the confirmed subscriber rendition after a temporary network interruption', async () => {
  for (const error of [new MediaError(new Response(null, { status: 503 })), new TypeError('Failed to fetch')]) {
    const { request, use, load } = refresh()
    use(master)
    request.mockRejectedValueOnce(error)
    expect((await load()).url).toBe(member)
    expect((await load()).url).toBe(member)
    expect(request.mock.calls.map(([url]) => url)).toEqual([member, member, member])
  }
})

it('starts clean video immediately but protects a break on the next refresh while the benefit is pending', async () => {
  const playback = new ViewerPlayback()
  playback.update('pending')
  const controller = new AbortController()
  let playlist = '#EXTM3U\n#EXTINF:2,live\n1.ts'
  const request = vi.fn(async (url: string) => ({ url, response: new Response(playlist) }))
  const viewer = viewerLevels(request, playback)
  const wait = vi.spyOn(playback, 'wait').mockImplementation(async () => {
    viewer.use(levels, master, controller.signal)
    playback.update({ master, signal: controller.signal })
  })
  expect((await viewer.read(guest, controller.signal)).url).toBe(guest)
  expect(wait).not.toHaveBeenCalled()
  playlist += '\n#EXT-X-DATERANGE:ID="break",CLASS="twitch-stitched-ad"\n#EXTINF:2,commercial\n2.ts'
  expect((await viewer.read(guest, controller.signal)).url).toBe(member)
  expect(wait).toHaveBeenCalledOnce()
  expect(request.mock.calls.map(([url]) => url)).toEqual([guest, guest, member])
})

it('never retries a denied or rate-limited member request immediately', async () => {
  for (const status of [401, 403, 429]) {
    const { request, use, load } = refresh()
    use(master)
    request.mockRejectedValueOnce(new MediaError(new Response(null, { status })))
    expect((await load()).url).toBe(guest)
    expect(request.mock.calls.map(([url]) => url)).toEqual([member, guest])
  }
})

it('a delayed failure or cancellation of one playback selection cannot remove a newer rendition', async () => {
  const { request, use, controller, viewer, load } = refresh()
  use(master)
  const pending = Promise.withResolvers<{ url: string, response: Response }>()
  request.mockImplementationOnce(() => pending.promise)
  const late = load()
  const newer = new AbortController()
  viewer.use(levels, master, newer.signal)
  controller.abort()
  pending.reject(new TypeError('Disconnected'))
  expect((await late).url).toBe(guest)
  expect((await load()).url).toBe(member)
  newer.abort()
  expect((await load()).url).toBe(guest)
})

it('an unresolved startup check releases on its deadline, on refusal or when the viewer leaves', async () => {
  const check = new ViewerPlayback()
  const timer = new AbortController()
  const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  try {
    check.update('pending')
    const waiting = check.wait(new AbortController().signal)
    expect(clock).toHaveBeenCalledWith(4500)
    timer.abort()
    await waiting
    await check.wait(new AbortController().signal)
    expect(clock).toHaveBeenCalledOnce()
    clock.mockRestore()
    check.update(undefined)
    check.update('pending')
    const second = check.wait(new AbortController().signal)
    check.update(undefined)
    await second
    check.update('pending')
    const page = new AbortController()
    const third = check.wait(page.signal)
    page.abort()
    await expect(third).rejects.toMatchObject({ name: 'AbortError' })
  } finally { clock.mockRestore() }
})
