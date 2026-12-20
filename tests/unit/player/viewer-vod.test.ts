import { afterEach, expect, test, vi } from 'vitest'
import type { Session } from '../../../src/auth'
import { accountPath, viewerRecording } from '../../../src/account-requests'
import { sourceRequest } from '../../../src/player/source'
import { recordingRoot } from '../../../src/player/twitch'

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
  return { read, query, mutate, fetch, close, goto, permissions, evaluate, session }
}

afterEach(() => vi.unstubAllGlobals())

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
