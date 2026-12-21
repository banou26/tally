import { afterEach, expect, test, vi } from 'vitest'
import type { Session } from '../../../src/auth'
import { accountPath, viewerRecording } from '../../../src/account-requests'
import { sourceRequest } from '../../../src/player/source'
import { recordingRoot } from '../../../src/player/twitch'
import { subscriberPlaylist } from '../../../src/player/subscriber'

const address = 'https://d2nvs31859zcd8.cloudfront.net/recording/index.m3u8'
const lines = '#EXT-X-STREAM-INF:BANDWIDTH=100000\n'
const access = {
  currentUser: { id: '42' }, video: { id: '123' },
  videoPlaybackAccessToken: { value: 'fixture-only', signature: 'fixture-signature', authorization: { isForbidden: false } },
}
const setup = () => {
  const close = vi.fn()
  const query = vi.fn().mockResolvedValue({ data: access })
  const mutate = vi.fn()
  const fetch = vi.fn().mockImplementation(async () => new Response(
    '#EXTM3U\n#EXT-X-SESSION-DATA:DATA-ID="fixture-only"\n' + lines + address + '\n' +
    lines + 'https://offsite.example/show.m3u8\n' + lines + address + '?nauth=fixture-only\n'))
  const node = { __reactFiber$test: { memoizedProps: { value: { client: { query, mutate } } } } }
  const directory = {
    createElement: () => ({ remove: close, isConnected: true }),
    body: { append: vi.fn() },
    querySelector: (selector: string) => selector.includes('login-button') ? null : node,
  }
  vi.stubGlobal('location', { origin: 'https://www.twitch.tv', pathname: accountPath })
  vi.stubGlobal('document', directory)
  vi.stubGlobal('fetch', fetch)
  const permissions = vi.fn().mockResolvedValue([{ allow: true }])
  const evaluate = vi.fn(async (fn, arg) => fn(structuredClone(arg)))
  const goto = vi.fn()
  const frame = { requestPermissions: permissions, goto, locator: () => ({ count: async () => 1 }), evaluate }
  const session = { signal: new AbortController().signal, attach: vi.fn(async () => frame) } as unknown as Session
  const read = (id = '123') => viewerRecording(session, id, new AbortController().signal)
  return { read, query, mutate, fetch, close, goto, permissions, evaluate, session, node }
}

afterEach(() => vi.unstubAllGlobals())

const member = {
  currentUser: { id: '42' },
  user: { login: 'studio', self: { subscriptionBenefit: { id: 'benefit' } } },
  streamPlaybackAccessToken: { value: JSON.stringify({ channel: 'studio', user_id: 42 }), signature: 'local-signature',
    authorization: { isForbidden: false } },
}
const variant = '#EXT-X-STREAM-INF:BANDWIDTH=1100000,RESOLUTION=852x480,VIDEO="480p30",FRAME-RATE=30.000,VIDEO-RANGE=SDR,CODECS="avc1.4d401e,mp4a.40.2"'
const memberUrl = 'https://edge.playlist.ttvnw.net/channel.m3u8'
const liveMaster = ['#EXTM3U', variant, memberUrl, ''].join('\n')

test('uses the non-playing directory for a fresh live grant and returns only matched rendition fields', async () => {
  const { query, mutate, fetch, close, session, goto, permissions } = setup()
  query.mockResolvedValue({ data: member })
  fetch.mockResolvedValueOnce(new Response([
    '#EXTM3U', '#EXT-X-SESSION-DATA:DATA-ID="fixture"', variant + ',NAME="unused"', memberUrl,
    ...[address, memberUrl + '?token=other', memberUrl + '?v=local%2Dsignature',
      'https://edge.playlist.ttvnw.net.example.test/channel.m3u8'].flatMap(url => [variant, url]),
  ].join('\n')))
  expect(await subscriberPlaylist(session, 'studio', new AbortController().signal)).toBe(liveMaster)
  expect(mutate).not.toHaveBeenCalled()
  expect(query).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ variables: { login: 'studio' }, fetchPolicy: 'no-cache' }))
  expect(permissions.mock.calls.map(([ask]) => ask[0].category)).toEqual(['storage', 'evaluation'])
  expect(goto.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([accountPath])
  const [url, init] = fetch.mock.calls[0]!
  expect(url.origin + url.pathname).toBe('https://usher.ttvnw.net/api/channel/hls/studio.m3u8')
  expect(url.searchParams.get('sig')).toBe('local-signature')
  expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' })
  expect(init.headers).toBeUndefined()
  expect(close).toHaveBeenCalledOnce()
})

test('a missing subscription, wrong account or channel, refusal or partial response cannot start subscriber playback', async () => {
  const { query, fetch, session } = setup()
  const read = (id = 'studio') => subscriberPlaylist(session, id, new AbortController().signal)
  for (const id of ['settings', 'elsewhere/clip', '']) expect(await read(id)).toBeUndefined()
  expect(session.attach).not.toHaveBeenCalled()
  const token = member.streamPlaybackAccessToken
  for (const data of [
    { ...member, currentUser: { id: '99' } },
    { ...member, user: { login: 'other', self: member.user.self } },
    { ...member, user: { login: 'studio', self: { subscriptionBenefit: null } } },
    { ...member, streamPlaybackAccessToken: { ...token, value: JSON.stringify({ channel: 'other', user_id: 42 }) } },
    { ...member, streamPlaybackAccessToken: { ...token, value: JSON.stringify({ channel: 'studio', user_id: 0 }) } },
    { ...member, streamPlaybackAccessToken: { ...token, authorization: { isForbidden: true } } },
  ]) {
    query.mockResolvedValueOnce({ data })
    expect(await read()).toBeUndefined()
  }
  query.mockResolvedValueOnce({ data: member, errors: [{ message: 'Partial' }] })
  expect(await read()).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
})

test('a temporary live master failure retries once in the same account, never after denial or rate limiting', async () => {
  const { query, fetch, session, goto, close } = setup()
  query.mockResolvedValue({ data: member })
  const read = () => subscriberPlaylist(session, 'studio', new AbortController().signal)
  for (const status of [401, 403, 429, 503]) {
    fetch.mockResolvedValueOnce(new Response(null, { status, headers: status === 503 ? { 'Retry-After': '30' } : undefined }))
    expect(await read()).toBeUndefined()
  }
  expect(fetch).toHaveBeenCalledTimes(4)
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(new Response(liveMaster))
  expect(await read()).toBe(liveMaster)
  expect(query).toHaveBeenCalledTimes(6)
  expect(goto).toHaveBeenCalledTimes(5)
  expect(close).toHaveBeenCalledTimes(5)
})

test('a slow directory client gets a single retry and navigating away discards late subscriber video', async () => {
  const { query, fetch, session, evaluate, node } = setup()
  const read = () => subscriberPlaylist(session, 'studio', new AbortController().signal)
  const props = node.__reactFiber$test
  Reflect.deleteProperty(node, '__reactFiber$test')
  evaluate.mockImplementationOnce(async (fn, args) => {
    const result = await fn(args)
    node.__reactFiber$test = props
    return result
  })
  query.mockResolvedValue({ data: member })
  fetch.mockResolvedValueOnce(new Response(liveMaster))
  expect(await read()).toBe(liveMaster)
  expect(evaluate).toHaveBeenCalledTimes(2)
  expect(query).toHaveBeenCalledOnce()
  fetch.mockImplementationOnce(async () => {
    location.pathname = '/login'
    return new Response(liveMaster)
  })
  expect(await read()).toBeUndefined()
  expect(evaluate).toHaveBeenCalledTimes(3)
})

test('the Twitch document checks the exact recording and returns only approved renditions', async () => {
  const { read, fetch, query, mutate, close, goto, permissions, evaluate } = setup()
  const master = await read()
  expect(master).toBe('#EXTM3U\n' + lines + address + '\n')
  if (typeof master !== 'string') throw Error('Expected an approved recording.')
  expect(permissions.mock.calls.map(([ask]) => ask[0].category)).toEqual(['storage', 'evaluation'])
  expect(goto).toHaveBeenCalledWith('https://www.twitch.tv/directory/following/channels?no-mobile-redirect=true', expect.anything())
  expect(query).toHaveBeenCalledWith(expect.objectContaining({ variables: { vodID: '123' }, fetchPolicy: 'no-cache' }))
  expect(mutate).not.toHaveBeenCalled()
  expect(String(fetch.mock.calls[0]![0])).toMatch(/^https:\/\/usher\.ttvnw\.net\/vod\/123\.m3u8\?/)
  expect(fetch.mock.calls[0]![1]).toMatchObject({ credentials: 'omit', redirect: 'error' })
  expect(JSON.stringify(await evaluate.mock.results[0]!.value)).not.toMatch(/fixture-only|fixture-signature/)
  expect(close).toHaveBeenCalledTimes(1)

  const transport = vi.fn().mockResolvedValue(new Response('segments'))
  const url = recordingRoot + '123.m3u8'
  const request = sourceRequest(transport, { type: 'hls', url, recordingMaster: master })
  const signal = new AbortController().signal
  expect(await (await request(url, signal)).response.text()).toBe(master)
  expect(transport).not.toHaveBeenCalled()
  await request(address, signal)
  expect(transport).toHaveBeenCalledExactlyOnceWith(address, expect.objectContaining({ credentials: 'omit' }))
  await expect(request('https://unlisted.example/not-this.m3u8', signal)).rejects.toThrow()
})

test('a different video, missing viewer, partial response or denied grant cannot reach the master', async () => {
  const { read, fetch, query, close, session } = setup()
  for (const id of ['1/2', '', '3?t=4', '01234567890123456789012345']) expect(await read(id)).toBeUndefined()
  expect(session.attach).not.toHaveBeenCalled()
  for (const reply of [
    { data: { ...access, video: { id: '124' } } },
    { data: { ...access, currentUser: null } },
    { data: access, errors: [{ message: 'Partial' }] },
    { data: { ...access, videoPlaybackAccessToken: { ...access.videoPlaybackAccessToken, authorization: { isForbidden: true } } } },
    { data: { ...access, videoPlaybackAccessToken: { ...access.videoPlaybackAccessToken, value: '' } } },
  ]) {
    query.mockResolvedValueOnce(reply)
    expect(await read()).toBeUndefined()
  }
  expect(fetch).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(5)
})

test('only a refused playlist with matching channel subscription limits explains a subscriber restriction', async () => {
  const { read, fetch, query, evaluate, close } = setup()
  const limits = ['160p30', '360p30', '480p30', '720p60', 'audio_only', 'chunked']
  const decision = (user: number, video: number, restricted: unknown, status = 403) => {
    const value = JSON.stringify({ user_id: user, vod_id: video, chansub: { restricted_bitrates: restricted } })
    query.mockResolvedValueOnce({ data: { ...access, videoPlaybackAccessToken: { ...access.videoPlaybackAccessToken, value } } })
    fetch.mockResolvedValueOnce(new Response(null, { status }))
    return read()
  }
  expect(await decision(42, 123, limits)).toEqual({ denied: 'subscription' })
  expect(await evaluate.mock.results[0]!.value).toEqual({ denied: 'subscription' })
  expect(await decision(42, 123, ['chunked'])).toEqual({ denied: 'account' })
  expect(await decision(42, 123, [])).toEqual({ denied: 'account' })
  expect(await decision(42, 123, 'audio_only,chunked')).toEqual({ denied: 'account' })
  expect(await decision(99, 123, limits)).toEqual({ denied: 'account' })
  expect(await decision(42, 456, limits)).toEqual({ denied: 'account' })
  expect(await decision(42, 123, limits, 503)).toBeUndefined()
  expect(close).toHaveBeenCalledTimes(7)
})

test('a refusal without subscription data never claims a subscription will help', async () => {
  const { read, fetch } = setup()
  fetch.mockResolvedValueOnce(new Response(null, { status: 403 }))
  expect(await read()).toEqual({ denied: 'account' })
  for (const bad of [new Response('other'), new Response('#EXTM3U\n' + 'a'.repeat(131072))]) {
    fetch.mockResolvedValueOnce(bad)
    expect(await read()).toBeUndefined()
  }
  expect(fetch).toHaveBeenCalledTimes(3)
})

test('an approved playlist still plays its available qualities despite other limits', async () => {
  const { read, query } = setup()
  const value = JSON.stringify({ user_id: 42, vod_id: 123, chansub: { restricted_bitrates: ['chunked', '720p60', 'audio_only'] } })
  query.mockResolvedValueOnce({ data: { ...access, videoPlaybackAccessToken: { ...access.videoPlaybackAccessToken, value } } })
  expect(await read()).toBe('#EXTM3U\n' + lines + address + '\n')
})

test('strips unrelated tags and refuses reflected credentials or a change of account page', async () => {
  const { read, fetch } = setup()
  const extra = '#EXT-X-STREAM-INF:BANDWIDTH=64000,RESOLUTION=192x108,CODECS="avc1.42E01E,mp4a.40.2",NAME="unused"'
  const variants = ['#fragment', '?NaUtHsIg=not-allowed', '?extra=fixture%2Dsignature', '?value=fixture-only']
  fetch.mockResolvedValueOnce(new Response(['#EXTM3U', extra, address, ...variants.flatMap(suffix =>
    [lines.trim(), address + suffix]), '#EXT-X-STREAM-INF:BANDWIDTH=100,CODECS="fixture-only"', address].join('\n')))
  expect(await read()).toBe('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=64000,RESOLUTION=192x108,CODECS="avc1.42E01E,mp4a.40.2"\n' + address + '\n')
  fetch.mockImplementationOnce(async () => {
    location.pathname = '/login'
    return new Response('#EXTM3U\n' + lines + address)
  })
  expect(await read()).toBeUndefined()
})
