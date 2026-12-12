import type { ChatEvent } from '../../../src/chat/irc'

import { afterEach, expect, it, vi } from 'vitest'

import { joinChat } from '../../../src/chat/irc'

const fakeSocket = (url: string) => {
  const socket = Object.assign(new EventTarget(), {
    url,
    readyState: 1 as WebSocket['readyState'],
    send: vi.fn<(line: string) => void>(),
    close: vi.fn(() => {
      socket.readyState = 3
      socket.dispatchEvent(new Event('close'))
    }),
  })
  return {
    socket,
    open: () => socket.dispatchEvent(new Event('open')),
    receive: (...lines: string[]) => socket.dispatchEvent(new MessageEvent('message', { data: lines.join('\r\n') + '\r\n' })),
    sent: () => socket.send.mock.calls.map(([line]) => line),
  }
}

const setup = () => {
  vi.useFakeTimers()
  const sockets: ReturnType<typeof fakeSocket>[] = []
  const events: ChatEvent[] = []
  const client = joinChat('Studio', event => events.push(event), url => {
    const entry = fakeSocket(url)
    sockets.push(entry)
    return entry.socket
  })
  const first = sockets[0]!
  first.open()
  const join = () => first.receive(':tmi.twitch.tv 001 viewer :Welcome', '@room-id=78 :tmi.twitch.tv ROOMSTATE #studio')
  return { client, events, sockets, join, ...first }
}

afterEach(() => vi.useRealTimers())

it('keeps guests read only, answers pings before joining and leaves just once', () => {
  const { socket, client, events, receive, sent, join, sockets } = setup()
  expect(socket.url).toBe('wss://irc-ws.chat.twitch.tv:443')
  expect(sent()).toEqual(['CAP REQ :twitch.tv/tags twitch.tv/commands\r\n', expect.stringMatching(/^NICK justinfan\d+\r\n$/)])
  receive('PING :tmi.twitch.tv')
  join()
  expect(sent().slice(-2)).toEqual(['PONG :tmi.twitch.tv\r\n', 'JOIN #studio\r\n'])
  expect(events).toEqual([
    { type: 'status', status: 'connecting' },
    { type: 'status', status: 'joined' },
    { type: 'room', id: '78' },
  ])
  expect(sent().every(line => !/^(PASS|PRIVMSG)/.test(line))).toBe(true)
  client.leave()
  client.leave()
  expect(sent().at(-1)).toBe('PART #studio\r\n')
  expect(socket.close).toHaveBeenCalledTimes(1)
  receive('@id=late :user!user PRIVMSG #studio :after leave')
  vi.advanceTimersByTime(60_000)
  expect(sockets).toHaveLength(1)
  expect(events).toHaveLength(3)
})

it('preserves text and maps inclusive emote ranges to JS slices after emoji and /me', () => {
  const { join, receive, events } = setup()
  join()
  const line = '@id=m;user-id=33;first-msg=1;color=#Ff7700;display-name=A\\sB\\:;emotes=emotesv2_ok:8-9/25:2-6,11-15,44-60/bad:5-1 :ab!ab@irc PRIVMSG #studio :\x01ACTION 🎨 Kappa ok Kappa :D\x01'
  receive(line, line, '@id=y :tom!tom PRIVMSG #other :wrong room')
  expect(events.filter(event => event.type === 'message')).toEqual([{
    type: 'message',
    message: {
      id: 'm', login: 'ab', userId: '33', first: true, color: '#Ff7700', displayName: 'A B;',
      text: '🎨 Kappa ok Kappa :D',
      emotes: [{ id: '25', start: 3, end: 8 }, { id: 'emotesv2_ok', start: 9, end: 11 }, { id: '25', start: 12, end: 17 }],
    },
  }])
})

it('distinguishes a single removal from a user or room clear without importing the deletion text', () => {
  const { join, receive, events } = setup()
  join()
  receive(
    '@target-msg-id=01 :tmi.twitch.tv CLEARMSG #studio :removed',
    '@target-user-id=42 :tmi.twitch.tv CLEARCHAT #studio :Sky',
    ':tmi.twitch.tv CLEARCHAT #studio',
  )
  expect(events.slice(3)).toEqual([
    { type: 'delete', id: '01' },
    { type: 'clear', login: 'sky', userId: '42' },
    { type: 'clear' },
  ])
})

it('ignores account-only and duplicate events and never sends a credential or a message', () => {
  const { receive, events, sent, join } = setup()
  join()
  receive('@user-id=5 :tmi.twitch.tv GLOBALUSERSTATE', '@id=own;display-name=Riley :tmi.twitch.tv USERSTATE #studio')
  expect(events.some(event => event.type === 'message')).toBe(false)
  expect(sent().every(line => !/^(PASS|PRIVMSG)/.test(line))).toBe(true)
})

it('stops after a login refusal or silent join and never sends to an invalid channel', () => {
  const { receive, events, sockets } = setup()
  receive(':tmi.twitch.tv NOTICE * :Login authentication failed')
  expect(events.at(-1)).toEqual({ type: 'status', status: 'unavailable' })
  const silent = setup()
  vi.advanceTimersByTime(60_000)
  expect(silent.events.at(-1)).toEqual({ type: 'status', status: 'unavailable' })
  expect(sockets).toHaveLength(1)
  const create = vi.fn()
  joinChat('studio\r\nPART #other', vi.fn(), create)
  expect(create).not.toHaveBeenCalled()
})

it('reconnects once per drop, ignores stale sockets and stops after three failed retries', () => {
  const { receive, events, sockets, join } = setup()
  join()
  receive(':tmi.twitch.tv RECONNECT', '@id=late :old!old PRIVMSG #studio :stale')
  expect(events.at(-1)).toEqual({ type: 'status', status: 'reconnecting' })
  for (const delay of [1_000, 2_000, 4_000]) {
    const count = sockets.length
    vi.advanceTimersByTime(delay - 1)
    expect(sockets).toHaveLength(count)
    vi.advanceTimersByTime(1)
    expect(sockets).toHaveLength(count + 1)
    sockets.at(-1)!.socket.dispatchEvent(new Event('error'))
  }
  expect(events.at(-1)).toEqual({ type: 'status', status: 'unavailable' })
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels an outstanding reconnect on leave', () => {
  const { client, socket, sockets } = setup()
  socket.close()
  client.leave()
  vi.advanceTimersByTime(60_000)
  expect(sockets).toHaveLength(1)
})
