import { expect, it } from 'vite-plus/test'
import { compactCount, parseCatalog, viewerCount } from '../../src/catalog'

it('orders audience values from public data, sidebar counts and Twitch card labels numerically', () => {
  expect(['12 viewers', '1.8K', '1,137 viewers', '2.4M viewers', '1 230', 'Live', '', '1,5 k'].map(viewerCount))
    .toEqual([12, 1800, 1137, 2400000, 1230, 0, 0, 1500])
})

const cdn = 'https://static-cdn.jtvnw.net/'
const game = { name: 'Art', slug: 'art', viewersCount: 21800, boxArtURL: cdn + 'art.jpg' }
const person = { login: 'studio', displayName: 'Studio', primaryColorHex: 'ff81fc', roles: { isPartner: true } }
const stream = { type: 'live', game, title: 'Field sketches', viewersCount: 2087, broadcaster: person,
  freeformTags: [{ name: 'Drawing' }, { name: 'Drawing' }] }

it('uses the published directory and rejects unsafe images, malformed logins and unsuitable listings', () => {
  const data = parseCatalog({
    streams: { edges: [stream, stream, { ...stream, broadcaster: { login: 'directory' } },
      { ...stream, type: 'rerun', broadcaster: { login: 'rerun' } },
      { ...stream, isMature: true, broadcaster: { login: 'exclude' } }].map(node => ({ node })) },
    games: { edges: [{ node: game }, { node: { ...game, boxArtURL: 'https://example.com/file' } }] },
    users: [{ ...person, profileImageURL: 'https://static-cdn.jtvnw.net.bad.test/image' }],
  })
  expect(data.channels).toHaveLength(1)
  expect(data.channels[0]).toMatchObject({ verified: true, viewers: '2087 viewers', gameSlug: 'art', tags: ['Drawing'], color: '#ff81fc' })
  expect(data.games).toEqual([{ name: 'Art', slug: 'art', viewers: '21800 viewers', cover: cdn + 'art.jpg', tags: [] }])
  expect(data.shortcuts[0]).toMatchObject({ avatar: '', live: false, viewers: '' })
  expect(compactCount('21800 viewers')).toBe('21.8K')
  expect(compactCount('1.2K viewers')).toBe('1.2K')
})

it('separates channel and category results, preserving offline channels and validating badge URLs', () => {
  const icon = { setID: 'subscriber', version: '1', title: 'Default', imageURL: cdn + 'badges/v1/test/2' }
  const data = parseCatalog({
    searchFor: { channels: { edges: [{ item: person }] }, games: { edges: [{ item: game }] } },
    user: { ...person, stream, broadcastBadges: [{ ...icon, title: 'Studio badge' }] },
    badges: [icon, { ...icon, version: '2', imageURL: cdn + 'other/2' }],
  })
  expect(data.channels[0]).toMatchObject({ name: 'Studio', live: false })
  expect(data.games[0]?.slug).toBe('art')
  expect(data.profile?.title).toBe('Field sketches')
  expect([...data.badges!]).toEqual([['subscriber/1', { url: icon.imageURL, title: 'Studio badge' }]])
})
