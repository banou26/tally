import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { raidedChannel } from '../../src/catalog'
import { hearChannel } from '../../src/raid'

const lake = {
  target_id: '77', target_login: 'lake', target_display_name: 'Lake', target_viewer_count: '11409',
  target_profile_image: 'https://static-cdn.jtvnw.net/jtv_user_pictures/lake.png',
  target_stream_name: 'Evening at the water', target_stream_category: 'Art',
}

const page = new EventTarget()
const tab = Object.assign(new EventTarget(), { hidden: false })
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', tab)
})
const stops: AbortController[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop.abort()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const fakeSocket = () => Object.assign(new EventTarget(), {
  send: vi.fn<(line: string) => void>(),
  close: vi.fn(),
})
const listen = () => {
  const sockets: ReturnType<typeof fakeSocket>[] = []
  const told = vi.fn()
  const stop = new AbortController()
  stops.push(stop)
  hearChannel('42', told, stop.signal, () => {
    sockets.push(fakeSocket())
    return sockets.at(-1)! as unknown as WebSocket
  })
  const say = (message: unknown, socket = sockets.at(-1)!) =>
    socket.dispatchEvent(new MessageEvent('message', { data: typeof message === 'string' ? message : JSON.stringify(message) }))
  const announce = (news: unknown, socket?: ReturnType<typeof fakeSocket>) =>
    say({ type: 'notification', notification: { type: 'pubsub', pubsub: JSON.stringify(news) } }, socket)
  const drop = () => sockets.at(-1)!.dispatchEvent(new Event('close'))
  return { sockets, told, stop, say, announce, drop }
}

it('asks for the raids and the state of one channel once Twitch says welcome', () => {
  const { sockets, say } = listen()
  expect(sockets[0]!.send).not.toHaveBeenCalled()
  say({ type: 'welcome', welcome: { keepaliveSec: 15 } })
  const asked = sockets[0]!.send.mock.calls.map(([line]) => JSON.parse(line))
  expect(asked.map(({ type, subscribe }) => [type, subscribe.type, subscribe.pubsub.topic])).toEqual([
    ['subscribe', 'pubsub', 'raid.42'], ['subscribe', 'pubsub', 'video-playback-by-id.42'],
  ])
  expect(new Set(asked.flatMap(({ id, subscribe }) => [id, subscribe.id])).size).toBe(4)
})

it('tells a raid once, however often Twitch repeats it, and takes a cancelled one back', () => {
  const { told, announce } = listen()
  for (let i = 0; i < 4; i++) announce({ type: 'raid_update_v2', raid: { id: 'one', ...lake } })
  announce({ type: 'raid_go_v2', raid: { id: 'one', ...lake } })
  expect(told).toHaveBeenCalledExactlyOnceWith({ raid: { id: 'one', to: expect.objectContaining({ login: 'lake', name: 'Lake' }) } })
  announce({ type: 'raid_cancel_v2', raid: { id: 'one' } })
  expect(told).toHaveBeenLastCalledWith({ raid: undefined })
  announce({ type: 'raid_update_v2', raid: { id: 'one', ...lake } })
  expect(told).toHaveBeenCalledTimes(3)
  // Who joins at the last moment only hears that everybody goes.
  const late = listen()
  late.announce({ type: 'raid_go_v2', raid: { id: 'two', ...lake } })
  expect(late.told).toHaveBeenCalledOnce()
})

it('tells when the stream ends and when it is back, and forgets the raid of the stream before unless it goes on', () => {
  const { told, announce } = listen()
  announce({ type: 'raid_update_v2', raid: { id: 'one', ...lake } })
  told.mockClear()
  announce({ type: 'stream-down', server_time: 1 })
  announce({ type: 'viewcount', viewers: 3 })
  announce({ type: 'stream-up', server_time: 2, play_delay: 0 })
  expect(told.mock.calls).toEqual([[{ stream: { live: false, tries: 0 } }], [{ stream: { live: true, tries: 0 } }], [{ raid: undefined }]])
  announce({ type: 'raid_update_v2', raid: { id: 'one', ...lake } })
  expect(told).toHaveBeenLastCalledWith({ raid: expect.objectContaining({ id: 'one' }) })
})

it('a second raid stays while Twitch still repeats that the first is called off', () => {
  const { told, announce } = listen()
  announce({ type: 'raid_update_v2', raid: { id: 'one', ...lake } })
  for (let i = 0; i < 5; i++) {
    announce({ type: 'raid_cancel_v2', raid: { id: 'one' } })
    if (i > 1) announce({ type: 'raid_update_v2', raid: { id: 'two', ...lake } })
  }
  expect(told.mock.calls.map(([news]) => news.raid?.id)).toEqual(['one', undefined, 'two'])
})

it.each([['raid_update_v2', 10], ['raid_go_v2', 3600]])('a raid of which nothing is heard after %s is over in %i seconds', (type, seconds) => {
  const { told, say, announce } = listen()
  announce({ type, raid: { id: 'one', ...lake } })
  vi.advanceTimersByTime(seconds * 1000)
  say({ type: 'keepalive' })
  expect(told).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(1)
  say({ type: 'keepalive' })
  expect(told).toHaveBeenLastCalledWith({ raid: undefined })
})

it('takes nothing from an answer it does not understand', () => {
  const { told, say, announce } = listen()
  for (const message of ['', 'null', '[]', '{', '7', { type: 'notification' }, { type: 'notification', notification: { pubsub: '{' } },
    { type: 'notification', notification: { pubsub: 'null' } }]) say(message)
  announce({ type: 'raid_update_v2' })
  announce({ type: 'raid_update_v2', raid: {} })
  expect(told).not.toHaveBeenCalled()
  announce({ type: 'raid_update_v2', raid: { id: 'one' } })
  expect(told).toHaveBeenCalledExactlyOnceWith({ raid: undefined })
})

it('connects again with growing pauses, and at once when the network or the viewer returns', () => {
  const { sockets, say, drop } = listen()
  const pauses = [1, 2, 4, 8, 8]
  for (const [i, seconds] of pauses.entries()) {
    drop()
    vi.advanceTimersByTime(seconds * 1000 - 1)
    expect(sockets).toHaveLength(i + 1)
    vi.advanceTimersByTime(1)
    expect(sockets).toHaveLength(i + 2)
  }
  drop()
  page.dispatchEvent(new Event('online'))
  expect(sockets).toHaveLength(pauses.length + 2)
  // A connection that stands stays, and once it is proven the pauses start small again.
  tab.dispatchEvent(new Event('visibilitychange'))
  expect(sockets).toHaveLength(pauses.length + 2)
  say({ type: 'keepalive' })
  drop()
  vi.advanceTimersByTime(1000)
  expect(sockets).toHaveLength(pauses.length + 3)
})

it('leaves a connection that went silent, also before its first word, and listens to nobody but the newest', () => {
  const mute = listen()
  vi.advanceTimersByTime(40_000)
  expect(mute.sockets[0]!.close).toHaveBeenCalledOnce()
  mute.stop.abort()
  const { sockets, told, say, announce } = listen()
  say({ type: 'welcome' })
  vi.advanceTimersByTime(39_000)
  say({ type: 'keepalive' })
  vi.advanceTimersByTime(39_999)
  expect(sockets[0]!.close).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(sockets[0]!.close).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(1000)
  expect(sockets).toHaveLength(2)
  announce({ type: 'stream-up' }, sockets[0]!)
  sockets[0]!.dispatchEvent(new Event('close'))
  vi.advanceTimersByTime(30_000)
  expect(told).not.toHaveBeenCalled()
  expect(sockets).toHaveLength(2)
})

it('ends with the page that asked', () => {
  const { sockets, stop, drop } = listen()
  stop.abort()
  expect(sockets[0]!.close).toHaveBeenCalledOnce()
  drop()
  page.dispatchEvent(new Event('online'))
  vi.advanceTimersByTime(300_000)
  expect(sockets).toHaveLength(1)
  const waiting = listen()
  waiting.drop()
  waiting.stop.abort()
  vi.advanceTimersByTime(300_000)
  expect(waiting.sockets).toHaveLength(1)
})

it('names the channel of a raid like any other, and leaves out the categories Tally leaves out', () => {
  expect(raidedChannel(lake)).toMatchObject({
    login: 'lake', name: 'Lake', title: 'Evening at the water', game: 'Art', live: true, viewers: '11409 viewers',
    avatar: 'https://static-cdn.jtvnw.net/jtv_user_pictures/lake.png',
  })
  expect(raidedChannel({ ...lake, target_stream_category: 'Slots' })).toBeUndefined()
  expect(raidedChannel({ ...lake, target_login: 'not a channel' })).toBeUndefined()
  expect(raidedChannel({ ...lake, target_profile_image: 'https://example.org/lake.png' })?.avatar).toBeFalsy()
  expect(raidedChannel({})).toBeUndefined()
})
