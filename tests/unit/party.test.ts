import type { Access } from '@banou/social'
import type { RoomEventLike, RoomLike, RoomsApi } from '@banou/watch-together'

import { beforeEach, expect, it, vi } from 'vitest'

import { buildActivity, shareActivity, syncPlayback, watchParty, type Shared } from '../../src/party'
import { invite as partyInvite } from '../fixtures/party'

/** What the browser keeps for the tab. It outlives a reload. */
const kept = new Map<string, string>()
const nextPage = (path = '', framed = false) => {
  const page = new EventTarget()
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('location', { href: 'https://tally.fkn.app/' + path })
  vi.stubGlobal('window', Object.assign(page, { top: framed ? {} : page }))
}
/** The last that a page hears before a reload, and before a phone drops it. */
const hide = () => { Object.assign(document, { hidden: true }).dispatchEvent(new Event('visibilitychange')) }
beforeEach(() => {
  kept.clear()
  vi.stubGlobal('sessionStorage', {
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => kept.set(name, value),
    removeItem: (name: string) => kept.delete(name),
  })
  nextPage()
})

/** `tellsOwner`: from `@fkn/lib` 0.9.105 on, a member that comes back hears who owns the room by then. */
const roomPair = (tellsOwner = true) => {
  const invite = partyInvite
  const subscribers = new Map<string, (event: RoomEventLike) => void>()
  const away = new Set<string>()
  const unseated = new Set<string>()
  const member = (id: string) => ({ id, maxMessageBytes: 4_096, permissions: { remove: false, block: false } })
  const selves = new Map<string, ReturnType<typeof member>>()
  let seq = 0
  let owner = ''
  const emit = (event: RoomEventLike) => {
    for (const [id, listener] of subscribers) if (!away.has(id)) listener(event)
  }
  const publish = (from: string, text: string, replayed = false) => {
    emit({ type: 'message', replayed, message: { seq: ++seq, from, at: Date.now(), text } })
  }
  const rooms = (id: string): RoomsApi => {
    const connect = async (): Promise<RoomLike> => {
      owner ||= id
      const known = owner
      selves.set(id, member(id))
      // The room holds the place of somebody who reloads, and nobody hears of it.
      if (!subscribers.has(id)) emit({ type: 'joined', member: member(id) })
      return {
        id: 'studio', get self() { return selves.get(id)! }, invite, get owner() { return tellsOwner ? owner : known },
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
        grant: async (target, permission) => {
          if (id !== owner || unseated.has(target)) throw Error('Permission denied')
          // The library replaces this record too, so one read earlier stays without the permission.
          selves.set(target, { ...member(target), permissions: { ...selves.get(target)!.permissions, [permission]: true } })
        },
        remove: async target => {
          if (id !== owner && !selves.get(id)!.permissions.remove) throw Error('Permission denied')
          emit({ type: 'left', id: target })
        },
        block: vi.fn(), closed: new Promise(() => {}),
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
  /** A room ends once everyone has been away for 20 seconds. The next one in opens it again as its owner, and it counts from 1. */
  const sleep = () => {
    for (const id of subscribers.keys()) {
      away.add(id)
      unseated.add(id)
    }
    owner = ''
    seq = 0
  }
  const comeBack = (id: string) => {
    away.delete(id)
    owner ||= id
    const anew = unseated.delete(id)
    if (anew) selves.set(id, member(id))
    subscribers.get(id)?.({ type: 'rejoined', seq })
    if (anew) emit({ type: 'joined', member: member(id) })
  }
  return { rooms, inject, drop, sleep, comeBack }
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

it('brings the host back after a reload, and the guests to the page the host has open now', async () => {
  const { rooms } = roomPair()
  const lead = vi.fn()
  const follow = vi.fn()
  const guest = watchParty(follow, rooms('guest'))
  nextPage()
  const before = watchParty(lead, rooms('host'))
  before.select('#/live/maker')
  await before.party.create()
  await guest.party.join(before.party.invite()!)
  await vi.waitFor(() => expect(follow.mock.calls).toEqual([['#/live/maker']]))
  // A copy of the tab gets what the browser holds, and must not lead the party as well.
  expect(kept.size).toBe(0)
  hide()
  expect(kept.size).toBe(1)
  nextPage()
  const host = watchParty(lead, rooms('host'))
  try {
    host.select('#/live/other')
    await host.party.resume()
    expect(kept.size).toBe(0)
    await vi.waitFor(() => expect(follow.mock.calls).toEqual([['#/live/maker'], ['#/live/other']]))
    expect(guest.party.getState()).toMatchObject({ leader: 'host', members: ['guest', 'host'] })
    expect(host.party.getState()).toMatchObject({ isOwner: true, isLeader: true, members: ['guest', 'host'] })
    expect(lead).not.toHaveBeenCalled()
    // Whoever left is not brought back.
    hide()
    await host.party.leave()
    expect(kept.size).toBe(0)
    nextPage()
    const later = watchParty(lead, rooms('host'))
    await later.party.resume()
    expect(later.party.getState()).toEqual({ status: 'idle' })
  } finally {
    await Promise.all([before, host, guest].map(viewer => viewer.party.leave()))
  }
})

it('brings a guest back after a reload, to the page of the leader', async () => {
  const { rooms } = roomPair()
  const follow = vi.fn()
  const host = watchParty(vi.fn(), rooms('host'))
  nextPage()
  const before = watchParty(vi.fn(), rooms('guest'))
  host.select('#/live/maker')
  await host.party.create()
  await before.party.join(host.party.invite()!)
  hide()
  nextPage()
  const guest = watchParty(follow, rooms('guest'))
  try {
    guest.select('#/live/other')
    await guest.party.resume()
    await vi.waitFor(() => expect(follow.mock.calls).toEqual([['#/live/maker']]))
    expect(guest.party.getState()).toMatchObject({ owner: 'host', leader: 'host', isLeader: false })
  } finally {
    await Promise.all([before, guest, host].map(viewer => viewer.party.leave()))
  }
})

for (const framed of [false, true]) it('leaves a guest on the page they asked for ' + (framed ? 'in a frame' : 'on the website') + ', until the next choice', async () => {
  const { rooms } = roomPair()
  const host = watchParty(vi.fn(), rooms('host'))
  host.select('#/live/maker')
  await host.party.create()
  const invite = host.party.invite()!
  nextPage('', framed)
  const viewers = [host, watchParty(vi.fn(), rooms('guest'))]
  await viewers[1]!.party.join(invite)
  location.href += 'maker?tracking=example'
  window.dispatchEvent(new Event('hashchange'))
  /** Another page of the same tab, once the leader has told it where to go. */
  const next = async (path: string, link?: string) => {
    if (!framed) hide()
    nextPage(path, framed)
    const follow = vi.fn()
    const viewer = watchParty(follow, rooms('guest'))
    viewers.push(viewer)
    await (link ? viewer.party.join(link) : viewer.party.resume())
    await vi.waitFor(() => expect(viewer.followed).toBeTruthy())
    return follow.mock.calls
  }
  expect(await next('maker')).toEqual([['#/live/maker']])
  const asked = await next('other')
  expect(asked).toEqual([])
  host.select('#/live/studio')
  expect(asked).toEqual([['#/live/studio']])
  // The link of the party leads to what it watches.
  expect(await next('', invite)).toEqual([['#/live/studio']])
  await Promise.all(viewers.map(({ party }) => party.leave()))
})

it('keeps the party in a frame all the time, since Firefox loses what a frame writes at its end', async () => {
  nextPage('', true)
  const { party } = watchParty(vi.fn(), roomPair().rooms('host'))
  await party.create()
  expect(kept.size).toBe(1)
  await party.leave()
  expect(kept.size).toBe(0)
})

it('forgets one thing by its name, and all of them with the party', async () => {
  const { party, memory } = watchParty(vi.fn(), roomPair().rooms('host'))
  await party.create()
  for (const name of ['one', 'two']) memory.setItem(name, name)
  memory.removeItem('one')
  expect(['one', 'two'].map(memory.getItem)).toEqual([null, 'two'])
  await party.leave()
  expect(memory.getItem('two')).toBe(null)
})

it('opens a party without browser storage', async () => {
  vi.stubGlobal('sessionStorage', undefined)
  const watch = watchParty(vi.fn(), roomPair().rooms('host'))
  await watch.party.create()
  hide()
  expect(watch.party.getState().status).toBe('active')
  expect(watch.deserted).toBe(false)
  await watch.party.leave()
})

it('tells who is alone by the link of a friend from a host who is alone, also after a reload', async () => {
  const { rooms, sleep, comeBack } = roomPair()
  const opened = watchParty(vi.fn(), rooms('host'))
  await opened.party.create()
  const invite = opened.party.invite()!
  hide()
  nextPage()
  const host = watchParty(vi.fn(), rooms('host'))
  await host.party.resume()
  expect(host.party.getState()).toMatchObject({ members: ['host'] })
  expect([opened, host].map(viewer => viewer.deserted)).toEqual([false, false])
  sleep()
  nextPage()
  const first = watchParty(vi.fn(), rooms('friend'))
  expect(first.deserted).toBe(false)
  await first.party.join(invite)
  expect(first.deserted).toBe(true)
  hide()
  nextPage()
  const friend = watchParty(vi.fn(), rooms('friend'))
  try {
    await friend.party.resume()
    expect(friend.deserted).toBe(true)
    comeBack('host')
    expect(friend.party.getState()).toMatchObject({ members: ['friend', 'host'] })
    expect(friend.deserted).toBe(false)
  } finally {
    await Promise.all([first, friend, opened, host].map(viewer => viewer.party.leave()))
  }
})

it('leads a guest back to the page of the leader on request, as long as there is one', async () => {
  const { rooms } = roomPair()
  const follow = vi.fn()
  const host = watchParty(vi.fn(), rooms('host'))
  const guest = watchParty(follow, rooms('guest'))
  const listeners = [vi.fn(), vi.fn()]
  const [off] = listeners.map(listener => guest.onFollowed(listener))
  const heard = () => listeners.map(listener => listener.mock.calls.length)
  try {
    host.select('#/video/55?t=9s')
    await host.party.create()
    guest.back()
    await guest.party.join(host.party.invite()!)
    await vi.waitFor(() => expect(follow.mock.calls).toEqual([['#/video/55?t=9s']]))
    guest.back()
    expect(follow.mock.calls).toEqual(Array(2).fill(['#/video/55?t=9s']))
    expect(heard()).toEqual([1, 1])
    host.select(undefined)
    expect(heard()).toEqual([2, 2])
    guest.back()
    expect(follow).toHaveBeenCalledTimes(2)
    off!()
    host.select('#/video/55')
    expect(follow).toHaveBeenCalledTimes(3)
    expect(heard()).toEqual([2, 3])
  } finally {
    await Promise.all([guest.party.leave(), host.party.leave()])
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
    // The leader opened the recording by a link with a time, or this viewer did.
    set('host', { hash: hash + '?t=82s', time: 12 })
    expect(video.currentTime).toBe(12)
    await guest.party.leave()
    set('host', { time: 15 })
    expect(video.currentTime).toBe(12)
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

for (const tellsOwner of [true, false]) {
  const told = tellsOwner ? 'told' : 'not told'
  it('keeps the party with its host after a break in which the guest is back first, ' + told + ' of the new owner', async () => {
    const { rooms, sleep, comeBack } = roomPair(tellsOwner)
    const lead = vi.fn()
    const follow = vi.fn()
    const host = watchParty(lead, rooms('host'))
    const guest = watchParty(follow, rooms('guest'))
    try {
      host.select('#/live/maker')
      await host.party.create()
      await guest.party.join(host.party.invite()!)
      await vi.waitFor(() => expect(follow).toHaveBeenCalledTimes(1))
      sleep()
      comeBack('guest')
      await new Promise(resolve => setTimeout(resolve))
      expect(guest.party.getState()).toMatchObject({ leader: 'host' })
      comeBack('host')
      host.select('#/live/other')
      await vi.waitFor(() => expect(follow.mock.calls).toEqual([['#/live/maker'], ['#/live/other']]))
      expect(guest.party.getState()).toMatchObject({ owner: 'host', leader: 'host', members: ['guest', 'host'] })
      await guest.party.leave()
      expect(host.party.getState()).toMatchObject({ status: 'active', isOwner: true, isLeader: true })
      expect(lead).not.toHaveBeenCalled()
    } finally {
      await Promise.all([host.party.leave(), guest.party.leave()])
    }
  })

  // On a phone the host goes to a messenger to send the link, and its page sleeps meanwhile.
  it('gives a host the party back from a friend who opened the link first, ' + told + ' of the new owner', async () => {
    const { rooms, sleep, comeBack } = roomPair(tellsOwner)
    const lead = vi.fn()
    const follow = vi.fn()
    const host = watchParty(lead, rooms('host'))
    const friend = watchParty(follow, rooms('friend'))
    const late = watchParty(vi.fn(), rooms('late'))
    const { session, stop, tell } = share(host, { invite: true })
    try {
      host.select('#/live/lake')
      tell(allowed)
      await vi.waitFor(() => expect(host.party.getState().status).toBe('active'))
      const invited = invitation(host.party.invite())
      sleep()
      await friend.party.join(host.party.invite()!)
      friend.select('#/live/studio')
      expect(friend.party.isLeader()).toBe(true)
      comeBack('host')
      await vi.waitFor(() => expect(follow.mock.calls).toEqual([['#/live/lake']]))
      expect(friend.party.getState()).toMatchObject({ owner: 'host', leader: 'host' })
      expect(host.party.getState()).toMatchObject({ isOwner: true, isLeader: true })
      expect(lead).not.toHaveBeenCalled()
      expect(session.set.mock.calls).toEqual([[normal], [invited]])
      // The friend opened a fresh room while the host was away.
      await late.party.join(host.party.invite()!)
      expect(host.party.getState()).toMatchObject({ members: ['friend', 'host', 'late'] })
      await host.party.kick('late')
      expect(host.party.getState()).toMatchObject({ members: ['friend', 'host'] })
    } finally {
      stop()
      await Promise.all([host.party.leave(), friend.party.leave(), late.party.leave()])
    }
  })
}

// The guest who opened the room again owns it, and hands the host the right to remove people.
it('lets the host remove people after a break in which a guest is back first', async () => {
  const { rooms, sleep, comeBack } = roomPair()
  const ids = ['host', 'first', 'second']
  vi.doMock('@fkn/lib/rooms', () => ({
    create: () => rooms(ids.shift()!).create(),
    join: (invite: string) => rooms(ids.shift()!).join(invite),
  }))
  const [host, ...guests] = ids.map(() => watchParty(() => {}))
  try {
    await host!.party.create()
    for (const guest of guests) await guest.party.join(host!.party.invite()!)
    sleep()
    for (const id of ['first', 'host', 'second']) {
      comeBack(id)
      await new Promise(resolve => setTimeout(resolve))
    }
    await host!.party.kick('second')
  } finally {
    vi.doUnmock('@fkn/lib/rooms')
    await Promise.all([host!, ...guests].map(viewer => viewer.party.leave()))
  }
})

const allowed = { ready: true, activity: true, friends: false, friendLinks: [], posts: [], asked: [] } satisfies Access
const lake: Shared = { target: { kind: 'live', id: 'lake' }, info: { name: 'Lake', playback: { position: 5, paused: false } }, invite: false }
const paused = { name: 'Lake', playback: { position: 5, paused: true } }
const normal = expect.objectContaining({
  link: 'https://www.twitch.tv/lake', buttons: [{ label: 'Watch on Tally', url: 'https://tally.fkn.app/lake' }],
})
const invitation = (invite?: string) => {
  const url = 'https://tally.fkn.app/party#' + invite
  return expect.objectContaining({ link: url, buttons: [{ label: 'Join Watch together', url }] })
}

const share = (watch: ReturnType<typeof watchParty>, patch: Partial<Shared> = {}) => {
  const session = { set: vi.fn(), end: vi.fn() }
  const changed = vi.fn()
  const off = vi.fn()
  let tell!: (access: Access) => void
  let now = { ...lake, ...patch }
  const { refresh, stop } = shareActivity({
    activity: () => session,
    onAccess: listener => { tell = listener; return off },
  }, watch, () => now, changed)
  const show = (patch: Partial<Shared>) => {
    now = { ...now, ...patch }
    refresh()
  }
  return { session, changed, off, stop, show, tell: (access: Access) => tell(access) }
}

it('shows what plays only while Social allows it', () => {
  const { session, changed, off, stop, show, tell } = share(watchParty(vi.fn(), roomPair().rooms('host')))
  show({})
  tell({ ready: false, reason: 'setup' })
  tell({ ...allowed, activity: false, asked: ['activity'] })
  expect(session.set).not.toHaveBeenCalled()
  tell(allowed)
  expect(session.set).toHaveBeenCalledExactlyOnceWith(normal)
  // Social out of reach is no refusal, and the same activity is not sent twice.
  for (const reason of ['unavailable', 'locked'] as const) tell({ ready: false, reason })
  tell(allowed)
  show({})
  expect(session.set).toHaveBeenCalledOnce()
  tell({ ready: false, reason: 'signed-out' })
  expect(session.set).toHaveBeenLastCalledWith(null)
  tell(allowed)
  expect(session.set.mock.calls).toEqual([[normal], [null], [normal]])
  stop()
  expect(session.set).toHaveBeenLastCalledWith(null)
  expect(session.end).toHaveBeenCalledOnce()
  expect(off).toHaveBeenCalledOnce()
  expect(changed).toHaveBeenLastCalledWith(false)
})

it('shows a video once it plays, and again after a pause of more than two minutes', () => {
  vi.useFakeTimers()
  const { session, changed, stop, show, tell } = share(watchParty(vi.fn(), roomPair().rooms('host')), { info: paused })
  try {
    tell(allowed)
    expect(session.set).not.toHaveBeenCalled()
    show({ info: lake.info })
    show({ info: paused })
    vi.advanceTimersByTime(119_000)
    show({ info: lake.info })
    show({ info: paused })
    vi.advanceTimersByTime(60_000)
    show({ info: { ...paused, title: 'Dawn' } })
    vi.advanceTimersByTime(59_000)
    expect(session.set).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Dawn' }))
    vi.advanceTimersByTime(1_000)
    expect(session.set).toHaveBeenLastCalledWith(null)
    expect(changed).toHaveBeenLastCalledWith(false)
    // More about a paused video does not bring it back.
    show({ info: paused })
    expect(session.set).toHaveBeenLastCalledWith(null)
    show({ info: lake.info })
    expect(session.set).toHaveBeenLastCalledWith(normal)
    show({ target: { kind: 'live', id: 'studio' }, info: paused })
    expect(session.set).toHaveBeenLastCalledWith(null)
  } finally {
    stop()
    vi.useRealTimers()
  }
})

it('shares the party somebody hosts or joined only with the party switch on, and leaves it open', async () => {
  const { rooms } = roomPair()
  const host = watchParty(vi.fn(), rooms('host'))
  const guest = watchParty(vi.fn(), rooms('guest'))
  try {
    host.select('#/live/lake')
    await host.party.create()
    await guest.party.join(host.party.invite()!)
    await vi.waitFor(() => expect(guest.followed).toBe('#/live/lake'))
    const invited = invitation(host.party.invite())
    for (const watch of [host, guest]) {
      const { session, stop, show, tell } = share(watch, { invite: true })
      show({})
      expect(session.set).not.toHaveBeenCalled()
      tell(allowed)
      expect(session.set).toHaveBeenCalledExactlyOnceWith(invited)
      show({ invite: false })
      expect(session.set).toHaveBeenLastCalledWith(normal)
      show({ invite: true })
      expect(session.set).toHaveBeenLastCalledWith(invited)
      stop()
    }
    expect(host.party.getState().status).toBe('active')
    expect(guest.party.getState().status).toBe('active')
  } finally {
    await Promise.all([guest.party.leave(), host.party.leave()])
  }
})

it('shares the normal link while a guest is on another page than the party', async () => {
  const { rooms } = roomPair()
  const host = watchParty(vi.fn(), rooms('host'))
  const guest = watchParty(vi.fn(), rooms('guest'))
  const { session, stop, show, tell } = share(guest, { invite: true })
  try {
    host.select('#/live/studio')
    await host.party.create()
    const invited = invitation(host.party.invite())
    await guest.party.join(host.party.invite()!)
    await vi.waitFor(() => expect(guest.followed).toBe('#/live/studio'))
    tell(allowed)
    expect(session.set).toHaveBeenLastCalledWith(normal)
    for (const page of ['#/live/lake', undefined, '#/live/lake']) {
      host.select(page)
      expect(session.set).toHaveBeenLastCalledWith(page ? invited : normal)
    }
    // Following the leader to another page is one change.
    session.set.mockClear()
    host.select('#/live/studio')
    show({ target: { kind: 'live', id: 'studio' }, info: { ...lake.info, title: 'Dawn' } })
    expect(session.set).toHaveBeenCalledExactlyOnceWith(invited)
    show({ target: lake.target, info: lake.info })
    expect(session.set).toHaveBeenLastCalledWith(normal)
    // Whoever leads has nobody to follow, and a guest does not open a party of their own when this one ends.
    await host.party.transferLeader('guest')
    expect(session.set).toHaveBeenLastCalledWith(invited)
    await host.party.leave()
    await vi.waitFor(() => expect(guest.party.getState().status).toBe('ended'))
    expect(session.set).toHaveBeenLastCalledWith(normal)
  } finally {
    stop()
    await Promise.all([guest.party.leave(), host.party.leave()])
  }
})

it('follows the same page again in a party that somebody left and joined once more', async () => {
  const { rooms } = roomPair()
  const follow = vi.fn()
  const host = watchParty(vi.fn(), rooms('host'))
  const guest = watchParty(follow, rooms('guest'))
  host.select('#/live/lake')
  await host.party.create()
  for (const times of [1, 2]) {
    await guest.party.join(host.party.invite()!)
    await vi.waitFor(() => expect(follow).toHaveBeenCalledTimes(times))
    await guest.party.leave()
  }
  await host.party.leave()
})

it('opens no party while somebody joins the one of a friend', async () => {
  const { rooms } = roomPair()
  const host = watchParty(vi.fn(), rooms('host'))
  await host.party.create()
  const api = rooms('guest')
  const create = vi.fn(api.create)
  const slow = Promise.withResolvers<void>()
  const guest = watchParty(vi.fn(), { create, join: async invite => {
    await slow.promise
    return api.join(invite)
  } })
  const { party } = guest
  const { stop, show, tell } = share(guest, { invite: true, info: paused })
  tell(allowed)
  const joined = party.join(host.party.invite()!)
  show({ info: lake.info })
  slow.resolve()
  await joined
  expect(party.getState().status).toBe('active')
  expect(create).not.toHaveBeenCalled()
  stop()
  await Promise.all([party.leave(), host.party.leave()])
})

it('opens one party for as many selections as it lasts, and the next only for a new selection', async () => {
  const { rooms } = roomPair()
  const api = rooms('host')
  const create = vi.fn(api.create)
  const watch = watchParty(vi.fn(), { ...api, create })
  const { party } = watch
  const { session, stop, show, tell } = share(watch, { invite: true })
  const live = () => vi.waitFor(() => expect(party.getState().status).toBe('active'))
  expect(create).not.toHaveBeenCalled()
  tell(allowed)
  await live()
  expect(session.set).toHaveBeenLastCalledWith(invitation(party.invite()))
  show({ target: { kind: 'live', id: 'studio' } })
  show({ target: undefined })
  expect(session.set).toHaveBeenLastCalledWith(null)
  show({ target: lake.target })
  expect(session.set).toHaveBeenLastCalledWith(invitation(party.invite()))
  expect(create).toHaveBeenCalledOnce()
  for (const next of [{ kind: 'live', id: 'studio' }, undefined] as const) {
    // Left by hand, it stays closed for what plays now.
    await party.leave()
    create.mockClear()
    for (const patch of [{ info: { ...lake.info, title: 'Dawn' } }, { ended: true }, { ended: false }]) {
      show(patch)
      expect(session.set).toHaveBeenLastCalledWith(patch.ended ? null : expect.objectContaining({ link: 'https://www.twitch.tv/lake' }))
      expect(party.getState().status).toBe('ended')
    }
    show({ target: next })
    show({ target: lake.target })
    await live()
    expect(create).toHaveBeenCalledOnce()
  }
  // Left while the next selection loads, it stays closed for that one.
  show({ target: { kind: 'live', id: 'studio' }, info: paused })
  await party.leave()
  show({ info: lake.info })
  expect(party.getState().status).toBe('ended')
  show({ target: lake.target })
  await live()
  stop()
  expect(party.getState()).toEqual({ status: 'ended', reason: 'left' })
})

it('stays on the page of a recording when somebody jumps inside it', async () => {
  const { rooms } = roomPair()
  const host = watchParty(vi.fn(), rooms('host'))
  const guest = watchParty(vi.fn(), rooms('guest'))
  const at = (seconds: number): Partial<Shared> => ({ target: { kind: 'video', id: '55', seconds } })
  const { session, stop, show, tell } = share(guest, { invite: true, ...at(0) })
  try {
    host.select('#/video/55?t=82s')
    await host.party.create()
    await guest.party.join(host.party.invite()!)
    await vi.waitFor(() => expect(guest.followed).toBe('#/video/55?t=82s'))
    tell(allowed)
    expect(session.set).toHaveBeenLastCalledWith(invitation(host.party.invite()))
    show({ ...at(82), info: paused })
    expect(session.set).toHaveBeenLastCalledWith(invitation(host.party.invite()))
    await guest.party.leave()
    const left = guest.party.getState()
    show({ ...at(3), info: lake.info })
    expect(guest.party.getState()).toBe(left)
  } finally {
    stop()
    await Promise.all([guest.party.leave(), host.party.leave()])
  }
})

it('closes the party it opened with either switch or without permission, and never one opened by hand since', async () => {
  for (const end of ['invite', 'access', 'stop'] as const) for (const byHand of [false, true]) for (const reload of [false, true]) {
    nextPage()
    const { rooms } = roomPair()
    let watch = watchParty(vi.fn(), rooms('host'))
    let shared = share(watch, { invite: true })
    shared.tell(allowed)
    await vi.waitFor(() => expect(watch.party.getState().status).toBe('active'))
    if (byHand) {
      await watch.party.leave()
      await watch.party.create()
    }
    if (reload) {
      hide()
      nextPage()
      const create = vi.fn(rooms('host').create)
      watch = watchParty(vi.fn(), { ...rooms('host'), create })
      shared = share(watch, { invite: true })
      const back = watch.party.resume()
      shared.tell(allowed)
      await back
      expect(create).not.toHaveBeenCalled()
      expect(shared.session.set).toHaveBeenLastCalledWith(invitation(watch.party.invite()))
    }
    const { party } = watch
    const { stop, show, tell } = shared
    if (end === 'invite') show({ invite: false })
    else if (end === 'access') tell({ ...allowed, activity: false })
    else stop()
    expect(party.getState().status, `${end}, ${byHand ? 'by hand' : 'opened here'}, ${reload}`).toBe(byHand ? 'active' : 'ended')
    if (end !== 'stop') {
      // The same video can share a party again.
      show({ invite: true })
      tell(allowed)
      await vi.waitFor(() => expect(party.getState().status).toBe('active'))
    }
    stop()
    await party.leave()
  }
})

it('keeps the party it opened after a reload until Social has said whether it may share', async () => {
  const { rooms } = roomPair()
  const before = share(watchParty(vi.fn(), rooms('host')), { invite: true })
  before.tell(allowed)
  await vi.waitFor(() => expect(before.session.set).toHaveBeenLastCalledWith(invitation(partyInvite)))
  hide()
  nextPage()
  const watch = watchParty(vi.fn(), rooms('host'))
  const { show, tell, stop } = share(watch, { invite: true })
  await watch.party.resume()
  show({})
  tell({ ready: false, reason: 'unavailable' })
  show({ info: paused })
  expect(watch.party.getState().status).toBe('active')
  tell({ ready: false, reason: 'signed-out' })
  expect(watch.party.getState().status).toBe('ended')
  stop()
  before.stop()
})

it('shows the normal link while a party opens and when none can, and drops a room that comes too late', async () => {
  const { rooms } = roomPair()
  const api = rooms('host')
  const pending = Promise.withResolvers<RoomLike>()
  const create = vi.fn(() => pending.promise)
  const first = share(watchParty(vi.fn(), { ...api, create }), { invite: true })
  first.tell(allowed)
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
  first.stop()
  const leave = vi.fn(async () => {})
  pending.resolve({ ...await api.create(), leave })
  await vi.waitFor(() => expect(leave).toHaveBeenCalledOnce())
  expect(first.session.set.mock.calls).toEqual([[normal], [null]])

  // Trying again and again would never let this test end, so the third try gets no answer.
  const failing = vi.fn(async () => {
    if (failing.mock.calls.length > 2) await new Promise(() => {})
    throw Error('No room')
  })
  const failed = watchParty(vi.fn(), { ...api, create: failing })
  const second = share(failed, { invite: true })
  second.tell(allowed)
  await vi.waitFor(() => expect(failed.party.getState().status).toBe('failed'))
  second.show({})
  expect(second.session.set).toHaveBeenCalledExactlyOnceWith(normal)
  expect(failing).toHaveBeenCalledOnce()
  second.stop()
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
