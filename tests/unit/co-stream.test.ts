import { expect, test } from 'vitest'
import { eligible } from '../../src/catalog'
import { readCoStream } from '../../src/co-stream'
import { coBroadcast } from '../fixtures/co-stream'

test('only the organizer reports unique viewers, including on a guest channel', () => {
  for (const login of ['studio', 'painter0']) {
    const room = readCoStream(coBroadcast(login), eligible)
    expect(room).toMatchObject({ login, total: 8051, count: 11, main: { login: 'studio', viewers: 7000 } })
    expect(room?.guests.map(g => g.viewers)).toEqual([413, 334, 260, 62, 22])
    expect(room?.main.avatar).toContain('/jtv_user_pictures/Studio.png')
  }
  const unlisted = coBroadcast('painter0')
  unlisted.login = 'anotherartist'
  expect(readCoStream(unlisted, eligible)?.total).toBe(8051)
  unlisted.stream.costreamDetails.costreamersCount = 5
  expect(readCoStream(unlisted, eligible)).toBeUndefined()
})

test('unverified, ended or inconsistent broadcasts leave the ordinary viewer count', () => {
  const host = coBroadcast()
  const info = host.stream.costreamDetails
  for (const details of [undefined, null, {}, { ...info, role: 'COSTREAMER' }, { ...info, role: 'unknown' },
    { ...info, organizer: null }, { ...info, costreamersCount: 0 }, { ...info, totalViewersCount: -1 },
    { ...info, totalViewersCount: '12' }, { ...info, topCostreamers: {} }, { ...info, topCostreamers: [] }]) {
    expect(readCoStream({ ...host, stream: { ...host.stream, costreamDetails: details } }, eligible)).toBeUndefined()
  }
  for (const changes of [{ type: 'rerun' }, { createdAt: 'invalid' }, { game: { slug: 'slots' } }]) {
    expect(readCoStream({ ...host, stream: { ...host.stream, ...changes } }, eligible)).toBeUndefined()
  }
  const guest = coBroadcast('painter0')
  guest.stream.costreamDetails.organizer.stream.costreamDetails.role = 'COSTREAMER'
  expect(readCoStream(guest, eligible)).toBeUndefined()
  info.organizer.stream.type = 'offline'
  expect(readCoStream(host, eligible)).toBeUndefined()
})

test('discard mismatched broadcast starts and keep restricted identities non-interactive', () => {
  const host = coBroadcast()
  host.stream.costreamDetails.organizer.stream.createdAt = '2026-10-20T00:00:00Z'
  expect(readCoStream(host, eligible)).toBeUndefined()
  const guest = coBroadcast('painter0')
  guest.stream.isMature = true
  const neutral = readCoStream(guest, eligible)
  expect(neutral?.showTitle).toBe(false)
  expect(neutral?.guests[0]?.link).toBe(false)
  guest.stream.createdAt = '2026-10-21T00:00:00Z'
  expect(readCoStream(guest, eligible)).toBeUndefined()
})

test('rows are live, distinct and safe to open inside Tally', () => {
  const host = coBroadcast()
  const { organizer, topCostreamers: list } = host.stream.costreamDetails
  list[0]!.profileImageURL = 'https://other.test/profile.png'
  list[1]!.stream.type = 'offline'
  list[2]!.stream.isMature = true
  list[3]!.login = 'https://www.twitch.tv/someone'
  list[4]!.stream.game.slug = 'slots'
  list.push(list[0]!, organizer)
  const room = readCoStream(host, eligible)
  expect(room?.guests.map(c => c.login)).toEqual(['painter0', 'painter2'])
  expect(room?.guests[0]?.avatar).toBeUndefined()
  expect(room?.guests[1]).toMatchObject({ link: false, name: 'Painter2' })
  expect(room?.guests[1]?.avatar).toBeUndefined()
})
