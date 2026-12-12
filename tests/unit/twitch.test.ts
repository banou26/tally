import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'

import { channel, clip, clips, downloadClip, followed, liveArchive, search, streams, videos } from '../../src/twitch'

const session = { token: 'token', clientId: 'client', userId: '1', login: 'reader', scopes: ['user:read:follows'] }
const stream = {
  id: '44', user_id: '2', user_login: 'music', user_name: 'Music', title: 'Concert',
  thumbnail_url: 'https://static-cdn.jtvnw.net/music-{width}x{height}.jpg',
  started_at: '2026-12-11T10:00:00Z', viewer_count: 83, game_name: 'Music',
}
const user = { id: '2', login: 'music', display_name: 'Music' }
const item = { id: 'SampleClip', broadcasterId: '2', duration: 1.75, title: 'Solo', thumbnail: '' }
const send = vi.fn<typeof fetch>()
const rows = (...data: unknown[]) => send.mockResolvedValueOnce(Response.json({ data }))
const urls = () => send.mock.calls.map(([url]) => String(url))

beforeEach(() => {
  vi.stubGlobal('fetch', send.mockReset())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('requests the directory and viewer follows directly with no browser cookies', async () => {
  rows(stream)
  rows(stream)
  const all = await streams(session)
  expect(await followed(session)).toEqual(all)
  expect(all).toEqual([{
    id: '44', userId: '2', login: 'music', name: 'Music', title: 'Concert', game: 'Music',
    startedAt: stream.started_at, viewers: 83, thumbnail: 'https://static-cdn.jtvnw.net/music-320x180.jpg',
  }])
  expect(urls()).toEqual(['https://api.twitch.tv/helix/streams', 'https://api.twitch.tv/helix/streams/followed?user_id=1'])
  expect(send.mock.calls[0]?.[1]).toMatchObject({
    headers: { Authorization: 'Bearer token', 'Client-Id': 'client' },
    credentials: 'omit', redirect: 'error', cache: 'no-store',
  })
})

it('preserves search text as a single query and leaves unexpected image hosts out', async () => {
  expect(await search(session, ' ')).toEqual([])
  rows({ ...user, broadcaster_login: 'music', is_live: false, thumbnail_url: 'https://static-cdn.jtvnw.net.example.org/x' })
  expect(await search(session, ' x & 🎵 ')).toMatchObject([{ login: 'music', name: 'Music', thumbnail: '', live: false }])
  expect(urls()).toEqual(['https://api.twitch.tv/helix/search/channels?query=x+%26+%F0%9F%8E%B5'])
})

it('distinguishes missing and offline channels and loads the offline title separately', async () => {
  rows()
  expect(await channel(session, 'missing')).toBeUndefined()
  rows(user)
  rows()
  rows({ title: 'Next up', game_name: 'Music' })
  const result = await channel(session, 'music')
  expect(result?.channel).toMatchObject({ id: '2', title: 'Next up', live: false })
  expect(result?.stream).toBeUndefined()
  expect(urls().slice(1)).toEqual([
    'https://api.twitch.tv/helix/users?login=music',
    'https://api.twitch.tv/helix/streams?user_id=2',
    'https://api.twitch.tv/helix/channels?broadcaster_id=2',
  ])
})

it('rewinds only through the archive matching this broadcast', async () => {
  rows(user)
  rows(stream)
  rows(
    { id: '100', stream_id: '38' },
    { id: '101', stream_id: '44', duration: '5m30s', thumbnail_url: 'https://vod-secure.twitch.tv/%{width}x%{height}.jpg' },
  )
  const result = await channel(session, 'music')
  expect(result?.channel).toMatchObject({ live: true, title: 'Concert' })
  const archives = await videos(session, '2')
  expect(urls()[2]).toBe('https://api.twitch.tv/helix/videos?user_id=2&type=archive')
  expect(liveArchive(result!.stream!, archives.slice(0, 1))).toBeUndefined()
  expect(liveArchive(result!.stream!, archives)).toMatchObject({
    id: '101', streamId: '44', duration: '5m30s', thumbnail: 'https://vod-secure.twitch.tv/320x180.jpg',
  })
})

it('resolves a clip by slug and lists the channel clips without rounding duration', async () => {
  const row = { id: item.id, broadcaster_id: item.broadcasterId, title: item.title, duration: item.duration }
  rows(row)
  rows(row)
  rows()
  expect(await clip(session, item.id)).toEqual(item)
  expect(await clips(session, '2')).toEqual([item])
  expect(await clip(session, 'missing')).toBeUndefined()
  expect(urls().slice(0, 2)).toEqual([
    'https://api.twitch.tv/helix/clips?id=SampleClip',
    'https://api.twitch.tv/helix/clips?broadcaster_id=2',
  ])
})

it('requires the correct clip role, checks the returned slug and handles missing renditions', async () => {
  const owner = { ...session, userId: '2', scopes: ['channel:manage:clips'] }
  const editor = { ...session, scopes: ['editor:manage:clips'] }
  const url = 'https://production.assets.clips.twitchcdn.net/sample?sig=example'
  expect(await downloadClip(session, item)).toBeUndefined()
  expect(await downloadClip({ ...session, scopes: owner.scopes }, item)).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
  rows({ clip_id: 'other', landscape_download_url: url })
  rows({ clip_id: item.id, landscape_download_url: null, portrait_download_url: url })
  rows({ clip_id: item.id, landscape_download_url: 'https://example.org/sample' })
  expect(await downloadClip(editor, item)).toBeUndefined()
  expect(await downloadClip(owner, item)).toBe(url)
  expect(await downloadClip(editor, item)).toBeUndefined()
  expect(urls().slice(0, 2)).toEqual([
    'https://api.twitch.tv/helix/clips/downloads?editor_id=1&broadcaster_id=2&clip_id=SampleClip',
    'https://api.twitch.tv/helix/clips/downloads?editor_id=2&broadcaster_id=2&clip_id=SampleClip',
  ])
})

it('surfaces HTTP statuses without sending credentials to another host or retrying', async () => {
  send.mockResolvedValueOnce(new Response('', { status: 401 }))
  await expect(streams(session)).rejects.toMatchObject({ status: 401 })
  expect(send).toHaveBeenCalledTimes(1)
})
