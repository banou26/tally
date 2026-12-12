import type { Access } from '@banou/social'
import type { RoomEventLike, RoomLike, RoomsApi } from '@banou/watch-together'

import { expect, it, vi } from 'vitest'

import { showActivity, watchParty } from '../../src/party'

const roomPair = () => {
  const invite = 'k'.repeat(43) + '.https://example.org/studio'
  const subscribers = new Map<string, (event: RoomEventLike) => void>()
  const member = (id: string) => ({ id, maxMessageBytes: 4_096, permissions: { remove: false, block: false } })
  let seq = 0
  const emit = (event: RoomEventLike) => {
    for (const listener of subscribers.values()) listener(event)
  }
  const publish = (from: string, text: string, replayed = false) => {
    emit({ type: 'message', replayed, message: { seq: ++seq, from, at: Date.now(), text } })
  }
  const rooms = (id: string): RoomsApi => {
    const connect = async (): Promise<RoomLike> => {
      emit({ type: 'joined', member: member(id) })
      return {
        id: 'studio', self: member(id), invite, owner: 'host',
        members: async () => Array.from(subscribers.keys(), member),
        send: async text => publish(id, text),
        on: async listener => {
          subscribers.set(id, listener)
          return () => subscribers.delete(id)
        },
        leave: async () => emit({ type: 'left', id }),
        remove: vi.fn(), block: vi.fn(), closed: new Promise(() => {}),
      }
    }
    return { create: connect, join: async code => {
      if (code !== invite) throw new Error('Unknown invite')
      return connect()
    } }
  }
  const inject = (id: string, data: unknown, replayed = false) =>
    publish(id, JSON.stringify({ wt: 1, t: 'f', f: 'tally', d: data }), replayed)
  return { rooms, inject }
}

it('follows only current leader selections, including a viewer joining after the first broadcast', async () => {
  const { rooms, inject } = roomPair()
  const lead = vi.fn()
  const follow = vi.fn()
  const host = watchParty(lead, rooms('host'))
  const guest = watchParty(follow, rooms('guest'))
  try {
    host.select('#/live/maker')
    await host.party.create()
    await guest.party.join(host.party.invite()!)
    expect(guest.party.leaderId()).toBe('host')
    expect(follow.mock.calls).toEqual([['#/live/maker']])
    guest.select('#/live/other')
    inject('guest', '#/clip/No')
    inject('host', '#/live/old', true)
    inject('host', 'https://example.org/')
    inject('host', '#/live/wrong?access_token=bad')
    inject('host', { route: '#/live/invalid' })
    host.select('#/video/55?t=82s')
    host.select(undefined)
    host.select('#/clip/Choice')
    expect(lead).not.toHaveBeenCalled()
    expect(follow.mock.calls).toEqual([['#/live/maker'], ['#/video/55?t=82s'], ['#/clip/Choice']])
    await host.party.leave()
    expect(guest.party.getState()).toEqual({ status: 'ended', reason: 'owner-left' })
    inject('host', '#/live/late')
    expect(follow).toHaveBeenCalledTimes(3)
  } finally {
    await Promise.all([host.party.leave(), guest.party.leave()])
  }
})

const activity = () => {
  const session = { set: vi.fn(), end: vi.fn() }
  const pending = Promise.withResolvers<Access>()
  const social = { ask: vi.fn(() => pending.promise), activity: vi.fn(() => session) }
  const changed = vi.fn()
  const stop = showActivity(social, { kind: 'live', id: 'art' }, changed)
  return { stop, changed, social, session, pending }
}

it('asks synchronously and shares only the selected public link until cleanup', async () => {
  const { social, session, pending, changed, stop } = activity()
  expect(social.ask).toHaveBeenCalledWith({ activity: true })
  expect(social.activity).not.toHaveBeenCalled()
  pending.resolve({ ready: true, activity: true, posts: [], asked: [] })
  await pending.promise
  expect(session.set).toHaveBeenCalledWith({
    kind: 'watching', title: 'art', detail: 'Twitch', link: 'https://www.twitch.tv/art',
  })
  expect(changed).toHaveBeenCalledWith(true)
  stop()
  expect(session.end).toHaveBeenCalledOnce()
})

it('ignores a late grant once the target changed, and a refusal never starts activity', async () => {
  const first = activity()
  first.stop()
  first.pending.resolve({ ready: true, activity: true, posts: [], asked: [] })
  await first.pending.promise
  expect(first.changed).not.toHaveBeenCalled()
  expect(first.social.activity).not.toHaveBeenCalled()
  const second = activity()
  second.pending.resolve({ ready: false, reason: 'signed-out' })
  await second.pending.promise
  expect(second.changed).toHaveBeenCalledWith(false)
  expect(second.social.activity).not.toHaveBeenCalled()
})
