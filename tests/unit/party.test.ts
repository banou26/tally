import type { Access } from '@banou/social'
import type { RoomEventLike, RoomLike, RoomsApi } from '@banou/watch-together'

import { expect, it, vi } from 'vitest'

import { activityController, buildActivity, showActivity, syncPlayback, watchParty } from '../../src/party'

const roomPair = () => {
  const invite = 'k'.repeat(43) + '.https://example.org/studio'
  const subscribers = new Map<string, (event: RoomEventLike) => void>()
  const away = new Set<string>()
  const member = (id: string) => ({ id, maxMessageBytes: 4_096, permissions: { remove: false, block: false } })
  let seq = 0
  const emit = (event: RoomEventLike) => {
    for (const [id, listener] of subscribers) if (!away.has(id)) listener(event)
  }
  const publish = (from: string, text: string, replayed = false) => {
    emit({ type: 'message', replayed, message: { seq: ++seq, from, at: Date.now(), text } })
  }
  const rooms = (id: string): RoomsApi => {
    const connect = async (): Promise<RoomLike> => {
      emit({ type: 'joined', member: member(id) })
      return {
        id: 'studio', self: member(id), invite, owner: 'host',
        members: async () => Array.from(subscribers.keys()).filter(other => !away.has(other)).map(member),
        send: async text => {
          if (away.has(id)) throw Error('Connection lost')
          publish(id, text)
        },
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
  const inject = (id: string, data: unknown, replayed = false, feature = 'tally') =>
    publish(id, JSON.stringify({ wt: 1, t: 'f', f: feature, d: data }), replayed)
  const drop = (id: string) => { away.add(id) }
  const comeBack = (id: string) => {
    away.delete(id)
    subscribers.get(id)?.({ type: 'rejoined' })
  }
  return { rooms, inject, drop, comeBack }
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
    await vi.waitFor(() => expect(follow.mock.calls).toEqual([['#/live/maker']]))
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

it('follows a repeated choice once, until the leader changes or leaves the shared page', async () => {
  const { rooms, inject } = roomPair()
  const follow = vi.fn()
  const host = watchParty(vi.fn(), rooms('host'))
  const guest = watchParty(follow, rooms('guest'))
  try {
    host.select('#/live/maker')
    await host.party.create()
    await guest.party.join(host.party.invite()!)
    await vi.waitFor(() => expect(follow).toHaveBeenCalledTimes(1))
    // Somebody else asks, and the answer goes to everyone.
    inject('friend', null)
    inject('friend', null)
    inject('host', '#/live/maker')
    expect(follow).toHaveBeenCalledTimes(1)
    host.select(undefined)
    host.select('#/live/maker')
    expect(follow).toHaveBeenCalledTimes(2)
    // A handoff starts over, also when the new leader is on the same page.
    guest.select('#/live/maker')
    await host.party.transferLeader('guest')
    await host.party.reclaimLeader()
    await vi.waitFor(() => expect(follow).toHaveBeenCalledTimes(3))
    expect(follow.mock.calls.flat()).toEqual(Array(3).fill('#/live/maker'))
  } finally {
    await Promise.all([host.party.leave(), guest.party.leave()])
  }
})

it('applies only fresh leader clocks for the current recording and restores the local rate on leave', async () => {
  const { rooms, inject } = roomPair()
  const host = watchParty(vi.fn(), rooms('host'))
  const guest = watchParty(vi.fn(), rooms('guest'))
  const video = Object.assign(new EventTarget(), {
    duration: 25, paused: true, currentTime: 1, playbackRate: 0.75, play: vi.fn(), pause: vi.fn(),
  }) as unknown as HTMLVideoElement
  const hash = '#/video/55'
  const set = (source: string, fields = {}, replayed = false) =>
    inject(source, { hash, time: 10, rate: 1.5, paused: true, at: Date.now(), ...fields }, replayed, 'tally-clock')
  expect(syncPlayback(guest.party, '#/live/studio', video)).toBeUndefined()
  expect(syncPlayback(guest.party, 'https://media.test/example.mp4', video)).toBeUndefined()
  const disconnect = syncPlayback(guest.party, hash, video)!
  try {
    await host.party.create()
    await guest.party.join(host.party.invite()!)
    set('host', {}, true)
    set('other')
    for (const change of [{ hash: '#/clip/Other' }, { time: -3 }, { time: 30 }, { rate: 0.1 }, { rate: 12 }, { paused: 1 }]) {
      set('host', change)
    }
    expect(video.currentTime).toBe(1)
    expect(video.playbackRate).toBe(0.75)
    set('host')
    expect(video.currentTime).toBe(10)
    expect(video.playbackRate).toBe(1.5)
    await guest.party.leave()
    set('host', { time: 15 })
    expect(video.currentTime).toBe(10)
    expect(video.playbackRate).toBe(0.75)
  } finally {
    disconnect()
    await Promise.all([host.party.leave(), guest.party.leave()])
  }
})

it('makes up for a pause that was missed while either connection was down', async () => {
  const { rooms, drop, comeBack } = roomPair()
  const host = watchParty(vi.fn(), rooms('host'))
  const guest = watchParty(vi.fn(), rooms('guest'))
  const player = () => {
    const video = Object.assign(new EventTarget(), {
      duration: 500, paused: false, currentTime: 100, playbackRate: 1,
      play: async () => { video.paused = false; video.dispatchEvent(new Event('play')) },
      pause: () => { video.paused = true; video.dispatchEvent(new Event('pause')) },
    })
    return video
  }
  const [leader, follower] = [player(), player()]
  follower.currentTime = 0
  const stops = [[host.party, leader], [guest.party, follower]].map(([party, video]) =>
    syncPlayback(party as typeof host.party, '#/video/55', video as unknown as HTMLVideoElement)!)
  try {
    await host.party.create()
    await guest.party.join(host.party.invite()!)
    // Joining asks once. Its answer has to be in before anything is missed.
    await vi.waitFor(() => expect(follower.currentTime).toBeGreaterThan(99))
    drop('guest')
    leader.currentTime = 300
    leader.pause()
    expect(follower.paused).toBe(false)
    comeBack('guest')
    await vi.waitFor(() => expect(follower).toMatchObject({ paused: true, currentTime: 300 }))
    drop('host')
    leader.currentTime = 40
    await leader.play()
    leader.pause()
    expect(follower.currentTime).toBe(300)
    comeBack('host')
    await vi.waitFor(() => expect(follower).toMatchObject({ paused: true, currentTime: 40 }))
    expect(host.party.isLeader()).toBe(true)
  } finally {
    for (const stop of stops) stop()
    await Promise.all([host.party.leave(), guest.party.leave()])
  }
})

const activity = () => {
  const session = { set: vi.fn(), end: vi.fn() }
  const pending = Promise.withResolvers<Access>()
  const unsubscribe = vi.fn()
  const social = {
    ask: vi.fn(() => pending.promise), activity: vi.fn(() => session),
    onAccess: vi.fn((_listener: (state: Access) => void) => unsubscribe),
  }
  const changed = vi.fn()
  const stop = showActivity(social, { kind: 'live', id: 'art' }, changed)
  return { stop, changed, social, session, pending, unsubscribe }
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

it('ends sharing once when access is lost and never restarts on a later grant', async () => {
  const { pending, social, session, unsubscribe, changed, stop } = activity()
  const allowed: Access = { ready: true, activity: true, posts: [], asked: [] }
  pending.resolve(allowed)
  await pending.promise
  const update = social.onAccess.mock.calls[0]![0]
  update({ ready: false, reason: 'signed-out' })
  update(allowed)
  stop()
  expect(session.end).toHaveBeenCalledOnce()
  expect(session.set).toHaveBeenCalledOnce()
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(changed.mock.calls).toEqual([[true], [false]])
})

const inviteActivity = (party: ReturnType<typeof watchParty>['party']) => {
  const session = { set: vi.fn(), end: vi.fn() }
  const grant = Promise.withResolvers<Access>()
  const changed = vi.fn()
  const social = { ask: () => grant.promise, activity: () => session, onAccess: () => () => {} }
  const controller = activityController(social, { kind: 'live', id: 'studio' }, changed, undefined, party, true)
  const allow = async () => {
    grant.resolve({ ready: true, activity: true, posts: [], asked: [] })
    await grant.promise
  }
  return { session, controller, changed, grant, allow }
}

it('shares the party somebody hosts or joined only with the switch on, and leaves it open after stopping', async () => {
  const { rooms } = roomPair()
  const host = watchParty(vi.fn(), rooms('host')).party
  const guest = watchParty(vi.fn(), rooms('guest')).party
  try {
    await host.create()
    await guest.join(host.invite()!)
    const url = 'https://tally.fkn.app/party#' + host.invite()
    const invited = expect.objectContaining({ link: url, buttons: [{ label: 'Join Watch together', url }] })
    for (const party of [host, guest]) {
      const refused = inviteActivity(party)
      refused.grant.resolve({ ready: true, activity: false, posts: [], asked: [] })
      await refused.grant.promise
      expect(refused.session.set).not.toHaveBeenCalled()
      const { session, controller, allow } = inviteActivity(party)
      await allow()
      expect(session.set).toHaveBeenCalledExactlyOnceWith(invited)
      controller.update({ name: 'Studio' }, false)
      expect(session.set).toHaveBeenLastCalledWith(expect.objectContaining({
        link: 'https://www.twitch.tv/studio',
        buttons: [{ label: 'Watch on Tally', url: 'https://tally.fkn.app/studio' }],
      }))
      controller.update({ name: 'Studio' }, true)
      expect(session.set).toHaveBeenLastCalledWith(invited)
      controller.stop()
      expect(session.end).toHaveBeenCalledOnce()
    }
    expect(host.getState().status).toBe('active')
    expect(guest.getState().status).toBe('active')
  } finally {
    await Promise.all([guest.leave(), host.leave()])
  }
})

it('stops sharing a friend\u2019s party when it ends, without falling back to the media link', async () => {
  const { rooms } = roomPair()
  const host = watchParty(vi.fn(), rooms('host')).party
  const guest = watchParty(vi.fn(), rooms('guest')).party
  await host.create()
  await guest.join(host.invite()!)
  const { session, changed, allow } = inviteActivity(guest)
  await allow()
  await host.leave()
  await vi.waitFor(() => expect(guest.getState().status).toBe('ended'))
  expect(session.set).toHaveBeenCalledOnce()
  expect(session.end).toHaveBeenCalledOnce()
  expect(changed.mock.calls).toEqual([[true], [false]])
})

it('cancels an in-flight room before publishing and never restarts it on a metadata update', async () => {
  const { rooms } = roomPair()
  const api = rooms('host')
  const pending = Promise.withResolvers<RoomLike>()
  const create = vi.fn(() => pending.promise)
  const party = watchParty(vi.fn(), { ...api, create }).party
  const { session, controller, allow, changed } = inviteActivity(party)
  expect(create).not.toHaveBeenCalled()
  await allow()
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
  expect(session.set).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
  controller.stop()
  const leave = vi.fn(async () => {})
  pending.resolve({ ...await api.create(), leave })
  await vi.waitFor(() => expect(leave).toHaveBeenCalledOnce())
  controller.update({ title: 'Later' })
  expect(create).toHaveBeenCalledOnce()
  expect(session.set).not.toHaveBeenCalled()
  expect(session.end).toHaveBeenCalledOnce()
})

it('a room failure or a declined Social request never falls back to broadcasting the media link', async () => {
  const { rooms } = roomPair()
  const create = vi.fn(async () => { throw Error('No room') })
  const party = watchParty(vi.fn(), { ...rooms('host'), create }).party
  const refused = inviteActivity(party)
  refused.grant.resolve({ ready: false, reason: 'signed-out' })
  await refused.grant.promise
  expect(create).not.toHaveBeenCalled()
  const failed = inviteActivity(party)
  await failed.allow()
  await vi.waitFor(() => expect(failed.changed).toHaveBeenCalledWith(false))
  expect(failed.session.set).not.toHaveBeenCalled()
  expect(failed.session.end).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledOnce()
})

it('formats rich Social live activity and validates media origins', () => {
  expect(buildActivity({ kind: 'live', id: 'alice' }, {
    title: 'Speedrunning',
    name: 'Alice',
    game: 'Retro',
    image: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_alice-440x248.jpg',
    avatar: 'https://evil.example/a.png',
    playback: { position: 25, paused: true },
  })).toEqual({
    kind: 'watching',
    title: 'Speedrunning',
    detail: 'Alice · Retro',
    link: 'https://www.twitch.tv/alice',
    image: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_alice-440x248.jpg',
    imageText: 'Retro',
    buttons: [{ label: 'Watch on Tally', url: 'https://tally.fkn.app/alice' }],
    playback: { position: 25, paused: true },
  })

  expect(buildActivity({ kind: 'video', id: '99', seconds: 0 }, {
    title: 'Run VOD',
    name: 'Alice',
    avatar: 'https://static-cdn.jtvnw.net/jtv_user_pictures/alice.png',
    playback: { position: 42.9, duration: 120.4, rate: 1.5, paused: true },
  })).toEqual({
    kind: 'watching',
    title: 'Run VOD',
    detail: 'Alice',
    link: 'https://www.twitch.tv/videos/99',
    icon: 'https://static-cdn.jtvnw.net/jtv_user_pictures/alice.png',
    buttons: [{ label: 'Watch on Tally', url: 'https://tally.fkn.app/#/video/99' }],
    playback: { position: 42, duration: 120, rate: 1.5, paused: true },
  })
})

it('deduplicates repeated activity updates and flushes the latest metadata once permission is granted', async () => {
  const session = { set: vi.fn(), end: vi.fn() }
  const pending = Promise.withResolvers<Access>()
  const social = {
    ask: vi.fn(() => pending.promise),
    activity: vi.fn(() => session),
    onAccess: vi.fn(() => () => {}),
  }
  const changed = vi.fn()
  const ctrl = activityController(social, { kind: 'video', id: '99', seconds: 0 }, changed, { title: 'First' })
  ctrl.update({ title: 'Updated', name: 'Studio' })
  expect(session.set).not.toHaveBeenCalled()

  pending.resolve({ ready: true, activity: true, posts: [], asked: [] })
  await pending.promise
  expect(session.set).toHaveBeenCalledTimes(1)
  expect(session.set).toHaveBeenLastCalledWith({
    kind: 'watching',
    title: 'Updated',
    detail: 'Studio',
    link: 'https://www.twitch.tv/videos/99',
    buttons: [{ label: 'Watch on Tally', url: 'https://tally.fkn.app/#/video/99' }],
  })

  ctrl.update({ title: 'Updated', name: 'Studio' })
  expect(session.set).toHaveBeenCalledTimes(1)

  ctrl.update({ title: 'Updated', name: 'Studio', playback: { position: 10, paused: true } })
  expect(session.set).toHaveBeenCalledTimes(2)
  ctrl.stop()
  expect(session.end).toHaveBeenCalledOnce()
})
