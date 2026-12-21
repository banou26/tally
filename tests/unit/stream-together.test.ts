import { expect, test } from 'vitest'
import { parseCatalog } from '../../src/catalog'
import { readTogether } from '../../src/stream-together'

const createdAt = '2026-12-21T05:00:00Z'
const source = { login: 'main', id: '11', start: Date.parse(createdAt) }
const stream = { createdAt, type: 'live', title: 'Sketching', isMature: false, game: { slug: 'art' } }
const main = { login: 'main', id: '11', stream }
const guest = { login: 'guest', id: '12', stream, profileImageURL: 'https://static-cdn.jtvnw.net/jtv_user_pictures/artist.png' }
const session = (guests: { id: string, login: string, stream: typeof stream }[] = [main, guest]) => ({
  guestStarCollaborationStatuses: { channelCollabs: [{ id: source.id, session: {
    id: 'live-session', guests: guests.map(user => ({ user })),
  } }] },
  sharedChatSession: { status: 'ACTIVE', participants: [main, guest].map(({ id }) => ({ status: 'ACTIVE', channel: { id } })) },
})

test('only public, live broadcasts marked for collaboration supply IDs, including a direct channel omitted from discovery', () => {
  const live = { ...stream, collaborationViewersCount: 21 }
  const user = { ...main, stream: { ...live, isMature: true } }
  const result = parseCatalog({ user, streams: { edges: [
    { node: { ...live, broadcaster: guest } },
    { node: { ...live, broadcaster: user, isMature: true } },
    { node: { ...live, broadcaster: { id: '13', login: 'alone' }, collaborationViewersCount: null } },
  ] } })
  expect(result.collaborations).toEqual([source, { login: 'guest', id: '12', start: source.start }])
  expect(result.channels.map(row => row.login)).toEqual(['guest', 'alone'])
  for (const change of [{ type: 'rerun' }, { collaborationViewersCount: null }, { collaborationViewersCount: -1 },
    { game: { slug: 'slots' } }, { createdAt: 'invalid' }]) {
    expect(parseCatalog({ user: { ...main, stream: { ...live, ...change } } }).collaborations).toBeUndefined()
  }
})

test('require both the channel identity and current broadcast, remove duplicates, unsafe links and hidden channels', () => {
  const read = (guests: Parameters<typeof session>[0]) => readTogether(session(guests), source, 'main')
  expect(read([main, guest, guest])?.members.map(row => row.login)).toEqual(['main', 'guest'])
  expect(read([guest])).toBeUndefined()
  expect(read([main, { ...guest, id: main.id }])).toBeUndefined()
  expect(read([main, { ...guest, login: 'https://other.test' }])).toBeUndefined()
  expect(read([{ ...main, stream: { ...stream, createdAt: '2026-12-20T00:00:00Z' } }, guest])).toBeUndefined()
  expect(read([main, { ...guest, stream: { ...stream, type: 'rerun' } }])).toBeUndefined()
  expect(read([main, { ...guest, stream: { ...stream, game: { slug: 'slots' } } }])).toBeUndefined()
  expect(readTogether(session(), source, 'main', ['guest'])).toBeUndefined()
  const restricted = read([main, { ...guest, stream: { ...stream, isMature: true } }])
  expect(restricted?.members[1]).toMatchObject({ login: 'guest', link: false, avatar: undefined })
  expect(readTogether(session(), source, 'main')?.members[1]?.avatar).toBe(guest.profileImageURL)
})

test('only an active room with both current participants can appear as Shared Chat', () => {
  const data = session()
  const read = () => readTogether(data, source, 'main')
  expect(read()?.shared?.map(row => row.login)).toEqual(['main', 'guest'])
  expect(readTogether(data, source, 'other')?.shared).toBeUndefined()
  data.sharedChatSession.status = 'ENDED'
  expect(read()?.members).toHaveLength(2)
  expect(read()?.shared).toBeUndefined()
  data.sharedChatSession.status = 'ACTIVE'
  data.sharedChatSession.participants[0]!.status = 'LEFT'
  expect(read()?.shared).toBeUndefined()
  data.guestStarCollaborationStatuses.channelCollabs[0]!.id = '13'
  expect(read()).toBeUndefined()
})
