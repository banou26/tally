import { expect, it } from 'vite-plus/test'
import { parseBroadcasts } from '../../src/broadcasts'
import { appendFollowing } from '../../src/following'

const broadcast = {
  id: '101', title: 'Night at the lake', broadcastType: 'ARCHIVE', status: 'RECORDED',
  lengthSeconds: 3721, viewCount: 2350, createdAt: '2026-12-23T23:48:51Z', publishedAt: '2026-12-24T04:00:05Z',
  owner: { login: 'Lake', displayName: 'Laké', profileImageURL: 'https://static-cdn.jtvnw.net/jtv_user_pictures/lake.png', roles: { isPartner: true } },
  game: { displayName: 'Art', slug: 'art' }, previewThumbnailURL: 'https://static-cdn.jtvnw.net/lake.jpg',
  self: { viewingHistory: { position: 382 } },
}
const page = (nodes: (Partial<typeof broadcast> | null)[], next = false) => ({
  currentUser: { id: '42', followedVideos: { pageInfo: { hasNextPage: next },
    edges: nodes.map((node, i) => ({ cursor: 'page-' + i, node: node && { ...broadcast, ...node } })) } },
})
const cursor = { viewer: '42', after: 'page-1' }

it('the timeline uses the exact start, with the player position separate and no extra Continue watching row', () => {
  const result = parseBroadcasts(page([{}, null], true))
  expect(result.next).toEqual(cursor)
  expect(result.videos).toMatchObject([{
    date: broadcast.createdAt, duration: '1:02:01', views: '2.4K views',
    target: { kind: 'video', id: '101', seconds: 382 }, progress: 10,
    title: broadcast.title, channel: 'lake', name: 'Laké', verified: true,
    avatar: broadcast.owner.profileImageURL, thumbnail: broadcast.previewThumbnailURL,
    game: 'Art', gameSlug: 'art', continueWatching: false,
  }])
})

it('skips other video types, broken links, disallowed games and ongoing streams without losing the next page', () => {
  const result = parseBroadcasts(page([
    { broadcastType: 'HIGHLIGHT' }, { broadcastType: 'UPLOAD' }, { status: 'RECORDING' },
    { id: '101/102' }, { owner: { ...broadcast.owner, login: 'bad/login' } },
    { game: { displayName: 'Slots', slug: 'slots' } }, null,
  ], true))
  expect(result.videos).toEqual([])
  expect(result.next).toEqual({ viewer: '42', after: 'page-6' })
})

it('normalizes the timeline markers like the public shelf and preserves a confirmed empty list', () => {
  const point = (time: number, title: string) => ({ node: { description: title, positionMilliseconds: time } })
  const moments = { edges: [point(7201000, 'End'), point(12345, 'Lake'), point(12345, 'Duplicate'), point(-10, 'Earlier')] }
  const rows = parseBroadcasts({ currentUser: { id: '42', followedVideos: { pageInfo: { hasNextPage: false }, edges: [
    { node: { ...broadcast, moments } }, { node: { ...broadcast, id: '102', moments: { edges: [] } } },
  ] } } })
  expect(rows.videos.map(entry => entry.chapters)).toEqual([[{ label: 'Lake', time: 12.345 }], []])
})

it('only the initial page supplies live follows, even if a later response contains them', () => {
  const live = { login: 'studio', stream: { type: 'live', viewersCount: 410 } }
  const data = { currentUser: { ...page([{}]).currentUser, followedLiveUsers: { edges: [{ node: live }] } } }
  expect(parseBroadcasts(data).account).toMatchObject({ follows: [{ login: 'studio', live: true, viewers: '410 viewers' }], whole: true })
  expect(parseBroadcasts(data, cursor).account).toEqual({})
})

it('uses only approved images and valid positions and keeps one entry per broadcast across overlaps', () => {
  const other = {
    id: '102', createdAt: 'invalid', previewThumbnailURL: 'https://images.example/lake.jpg',
    owner: { ...broadcast.owner, profileImageURL: 'https://static-cdn.jtvnw.net/elsewhere.png' },
    self: { viewingHistory: { position: broadcast.lengthSeconds } },
  }
  const first = parseBroadcasts(page([{}, {}], true))
  const last = parseBroadcasts(page([{}, other]), cursor)
  const result = appendFollowing(first, last)
  expect(result.next).toBeUndefined()
  expect(result.videos.map(v => v.target.id)).toEqual(['101', '102'])
  expect(result.videos[1]).toMatchObject({ target: { seconds: 0 }, thumbnail: '', avatar: undefined, date: broadcast.publishedAt })
})

it('stops on an empty page or a repeated cursor without hiding the last results', () => {
  expect(parseBroadcasts(page([], true), cursor).next).toBeUndefined()
  const end = parseBroadcasts(page([{}, { id: '102' }], true), cursor)
  expect(end.next).toBeUndefined()
  expect(end.videos).toHaveLength(2)
})

it('distinguishes an empty feed from a missing page, a missing cursor and a changed account', () => {
  expect(parseBroadcasts(page([])).videos).toEqual([])
  expect(() => parseBroadcasts({ currentUser: { id: '42', followedVideos: null } })).toThrow('unavailable')
  expect(() => parseBroadcasts({ currentUser: { id: '42', followedVideos: {
    edges: [{ node: broadcast }], pageInfo: { hasNextPage: true },
  } } })).toThrow('cursor')
  expect(() => parseBroadcasts(page([{}]), { ...cursor, viewer: '99' })).toThrowError(expect.objectContaining({ status: 401 }))
  expect(() => parseBroadcasts({ currentUser: null })).toThrowError(expect.objectContaining({ status: 401 }))
})
