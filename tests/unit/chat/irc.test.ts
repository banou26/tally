import type { ChatEvent } from '../../../src/chat/irc'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { earlierMessage, joinChat } from '../../../src/chat/irc'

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

it('uses authenticated GIF positions from Twitch tags, with Unicode offsets and the complete media link', () => {
  const url = 'https://media4.giphy.com/media/joSNxeswxuc74Juo8X/giphy.gif?cid=example&ep=v1_gifs_trending&rid=giphy.gif&ct=g'
  const caption = '[Y A Y Yes GIF by Djemilah Birnie]'
  const raw = '🎨 ' + caption + ' Kappa'
  const end = 2 + caption.length - 1
  const read = (tag: string) => earlierMessage('@id=abc;gifs=' + tag + ' :river!r PRIVMSG #studio :' + raw, 'studio')
  const tag = '2-' + end + '|joSNxeswxuc74Juo8X|' + url
  expect(read(tag)?.gifs).toEqual([{ start: 3, end: 3 + caption.length, url }])
  for (const invalid of [tag.replace('media4.', 'media4.fake.'), tag.replace('https:', 'http:'),
    tag.replace('|joSNxeswxuc74Juo8X|', '|otherid|'), tag.replace('/giphy.gif', '/elsewhere'),
    tag.replace('media4.', 'third@media4.'), tag.replace('2-', '90-'), tag.replace('2-', '0-'),
    tag.replace('giphy.com/', 'giphy.com.example/'), tag.replace('giphy.com/', 'giphy.com:444/')]) {
    expect(read(invalid)?.gifs).toBeUndefined()
  }
  expect(read(tag + ',' + tag)?.gifs).toHaveLength(1)
  expect(read('')?.text).toBe(raw)
})

const tab = { hidden: false }
beforeEach(() => {
  tab.hidden = false
  vi.stubGlobal('document', tab)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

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
      action: true,
      text: '🎨 Kappa ok Kappa :D',
      emotes: [{ id: '25', start: 3, end: 8 }, { id: 'emotesv2_ok', start: 9, end: 11 }, { id: '25', start: 12, end: 17 }],
    },
  }])
})

it('retains badge IDs and the reply reference without importing quoted message text', () => {
  const { join, receive, events } = setup()
  join()
  receive('@id=m;badges=moderator/1,subscriber/6,bot-badge/1;badge-info=subscriber/8;mod=1;tmi-sent-ts=1643904084794;' +
    'reply-parent-msg-id=parent;reply-parent-msg-body=private\\stext :studio!s@s PRIVMSG #studio :Reply')
  const message = events.at(-1)
  expect(message).toMatchObject({
    type: 'message',
    message: {
      sentAt: 1643904084794, replyTo: 'parent', text: 'Reply',
      badges: [
        { set: 'moderator', version: '1' }, { set: 'subscriber', version: '6', months: 8 },
        { set: 'bot-badge', version: '1' },
      ],
    },
  })
  expect(JSON.stringify(message)).not.toContain('private')
})

it('uses role flags for missing badges without guessing a bot from a login or displaying invalid metadata', () => {
  const { join, receive, events } = setup()
  join()
  receive(
    '@id=a;mod=1;subscriber=1;badges=bad///,founder/0,founder/1,broken,foo/<svg>;tmi-sent-ts=987x :bluebot!b@b PRIVMSG #studio :hi',
    '@id=b;badges=vip/1,launch-event/blue-2;reply-parent-msg-id=a\\sb :star!s@s PRIVMSG #studio :hello',
    '@id=c;mod=1;badges=broadcaster/1 :studio!s@s PRIVMSG #studio :wave',
  )
  const rows = events.filter(event => event.type === 'message').map(event => event.message)
  expect(rows[0]?.badges).toEqual([{ set: 'moderator', version: '1' }, { set: 'founder', version: '0' }])
  expect(rows[0]?.sentAt).toBeUndefined()
  expect(rows[1]?.badges).toEqual([{ set: 'vip', version: '1' }, { set: 'launch-event', version: 'blue-2' }])
  expect(rows[1]?.replyTo).toBeUndefined()
  expect(rows[2]?.badges).toEqual([{ set: 'broadcaster', version: '1' }])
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

it('stops after an explicit refusal and never connects to an invalid channel', () => {
  const { receive, events, sockets } = setup()
  receive(':tmi.twitch.tv NOTICE * :Login authentication failed')
  expect(events.at(-1)).toEqual({ type: 'status', status: 'unavailable' })
  const suspended = setup()
  suspended.receive('@msg-id=msg_channel_suspended :tmi.twitch.tv NOTICE #studio :Unavailable')
  vi.advanceTimersByTime(60_000)
  expect(suspended.events.slice(-2)).toEqual([{ type: 'notice', text: 'Unavailable' }, { type: 'status', status: 'unavailable' }])
  expect(suspended.sockets).toHaveLength(1)
  expect(sockets).toHaveLength(1)
  const create = vi.fn()
  joinChat('studio\r\nPART #other', vi.fn(), create)
  expect(create).not.toHaveBeenCalled()
})

it('says that chat is unavailable after three silent handshakes, keeps trying, and never treats a PING as a successful join', () => {
  const { client, events, sockets, receive } = setup()
  vi.advanceTimersByTime(11_000)
  receive('PING :tmi.twitch.tv')
  vi.advanceTimersByTime(1_000)
  expect(events.at(-1)).toEqual({ type: 'status', status: 'reconnecting' })
  vi.advanceTimersByTime(3 * 12_000 + 1_000 + 2_000 + 4_000)
  expect(sockets).toHaveLength(4)
  for (const { socket } of sockets) expect(socket.close).toHaveBeenCalledOnce()
  expect(events.at(-1)).toEqual({ type: 'status', status: 'unavailable' })
  vi.advanceTimersByTime(8_000)
  expect(sockets).toHaveLength(5)
  sockets[4]!.receive('@room-id=78 :tmi.twitch.tv ROOMSTATE #studio')
  expect(events).toContainEqual({ type: 'status', status: 'joined' })
  client.leave()
  expect(vi.getTimerCount()).toBe(0)
})

it('can recover from an initial socket creation failure and resets its retry delay on joining', () => {
  vi.useFakeTimers()
  const next = fakeSocket('test')
  const open = vi.fn(() => fakeSocket('test').socket)
    .mockImplementationOnce(() => { throw Error('not connected') })
    .mockReturnValueOnce(next.socket)
  const events: ChatEvent[] = []
  const client = joinChat('studio', event => events.push(event), open)
  vi.advanceTimersByTime(1_000)
  expect(open).toHaveBeenCalledTimes(2)
  next.open()
  next.receive('@room-id=78 :tmi.twitch.tv ROOMSTATE #studio')
  expect(events.at(-1)).toEqual({ type: 'room', id: '78' })
  next.socket.close()
  vi.advanceTimersByTime(1_000)
  expect(open).toHaveBeenCalledTimes(3)
  client.leave()
  expect(vi.getTimerCount()).toBe(0)
})

it('pings a quiet room and keeps it open after a reply or normal activity', () => {
  const { join, client, sent, receive, sockets } = setup()
  join()
  vi.advanceTimersByTime(55_000)
  receive('@id=m :user!user PRIVMSG #studio :still here')
  vi.advanceTimersByTime(59_999)
  expect(sent().at(-1)).toBe('JOIN #studio\r\n')
  vi.advanceTimersByTime(1)
  expect(sent().at(-1)).toBe('PING\r\n')
  receive(':tmi.twitch.tv PONG tmi.twitch.tv :tmi.twitch.tv')
  vi.advanceTimersByTime(60_000)
  expect(sent().filter(line => line === 'PING\r\n')).toHaveLength(2)
  receive('PING :tmi.twitch.tv')
  vi.advanceTimersByTime(12_000)
  expect(sent().at(-1)).toBe('PONG :tmi.twitch.tv\r\n')
  expect(sockets).toHaveLength(1)
  client.leave()
  expect(vi.getTimerCount()).toBe(0)
})

it('recovers a silent joined socket, ignoring late messages, events and keepalives from it', () => {
  const { join, receive, client, socket, sockets, events } = setup()
  join()
  vi.advanceTimersByTime(72_000)
  expect(socket.close).toHaveBeenCalledOnce()
  expect(events.at(-1)).toEqual({ type: 'status', status: 'reconnecting' })
  vi.advanceTimersByTime(1_000)
  const fresh = sockets[1]!
  fresh.open()
  fresh.receive(':tmi.twitch.tv 001 nick :Welcome', '@room-id=78 :tmi.twitch.tv ROOMSTATE #studio')
  fresh.receive('@id=active :new!new PRIVMSG #studio :current')
  vi.advanceTimersByTime(60_000)
  const before = events.length
  receive('PONG', ':tmi.twitch.tv RECONNECT', '@id=late :old!old PRIVMSG #studio :stale', ':tmi.twitch.tv CLEARCHAT #studio')
  socket.dispatchEvent(new Event('error'))
  expect(events).toHaveLength(before)
  expect(events.at(-1)).toMatchObject({ type: 'message', message: { text: 'current' } })
  vi.advanceTimersByTime(12_000)
  expect(fresh.socket.close).toHaveBeenCalledOnce()
  client.leave()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not reintroduce removed text when the deletion arrives first or the message is replayed', () => {
  const { join, receive, sockets, events, client } = setup()
  join()
  const late = '@id=removed :name!name PRIVMSG #studio :late'
  const existing = '@id=existing :name!name PRIVMSG #studio :first'
  receive('@target-msg-id=removed :tmi.twitch.tv CLEARMSG #studio :late', late, existing, ':tmi.twitch.tv RECONNECT')
  vi.advanceTimersByTime(1_000)
  sockets[1]!.receive('@room-id=78 :tmi.twitch.tv ROOMSTATE #studio', late, existing, '@target-msg-id=existing :tmi.twitch.tv CLEARMSG #studio')
  expect(events.filter(e => e.type === 'message').map(e => e.message.id)).toEqual(['existing'])
  expect(events.filter(e => e.type === 'delete')).toEqual([{ type: 'delete', id: 'removed' }, { type: 'delete', id: 'existing' }])
  client.leave()
})

it.each([
  ['a few seconds', false, [1_000, 2_000, 4_000, 8_000, 8_000, 8_000]],
  ['a minute in a hidden tab', true, [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]],
] as const)('reconnects once per drop, ignores stale sockets and waits longer each time, up to %s', (_, hidden, waits) => {
  tab.hidden = hidden
  const { client, receive, events, sockets, join } = setup()
  join()
  receive(':tmi.twitch.tv RECONNECT', '@id=late :old!old PRIVMSG #studio :stale')
  expect(events.at(-1)).toEqual({ type: 'status', status: 'reconnecting' })
  for (const delay of waits) {
    expect(events.at(-1)).toEqual({ type: 'status', status: delay < 8_000 ? 'reconnecting' : 'unavailable' })
    const count = sockets.length
    vi.advanceTimersByTime(delay - 1)
    expect(sockets).toHaveLength(count)
    vi.advanceTimersByTime(1)
    expect(sockets).toHaveLength(count + 1)
    sockets.at(-1)!.socket.dispatchEvent(new Event('error'))
  }
  client.leave()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not wait for the next try when the network or the viewer returns', () => {
  const { client, events, receive, sockets, join } = setup()
  client.hurry()
  expect(sockets).toHaveLength(1)
  join()
  receive(':tmi.twitch.tv RECONNECT')
  tab.hidden = true
  for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000]) {
    vi.advanceTimersByTime(delay)
    sockets.at(-1)!.socket.close()
  }
  expect(sockets).toHaveLength(6)
  const before = events.length
  tab.hidden = false
  client.hurry()
  expect(sockets).toHaveLength(7)
  // One more failure is no news for the viewer, who can still write. The next wait is a short one.
  sockets[6]!.socket.close()
  expect(events.slice(before)).toEqual([{ type: 'status', status: 'unavailable' }])
  vi.advanceTimersByTime(8_000)
  expect(sockets).toHaveLength(8)
  sockets[7]!.receive('@msg-id=msg_channel_suspended :tmi.twitch.tv NOTICE #studio :Unavailable')
  client.hurry()
  vi.advanceTimersByTime(60_000)
  expect(sockets).toHaveLength(8)
  client.leave()
  client.hurry()
  expect(sockets).toHaveLength(8)
})

it('asks a connection that looks open whether it still is when the network or the viewer returns', () => {
  const { client, events, receive, sent, sockets, join } = setup()
  join()
  client.hurry()
  expect(sent().at(-1)).toBe('PING\r\n')
  receive(':tmi.twitch.tv PONG tmi.twitch.tv')
  vi.advanceTimersByTime(59_000)
  expect(sockets).toHaveLength(1)
  client.hurry()
  vi.advanceTimersByTime(6_000)
  // Coming back again does not start the wait over.
  client.hurry()
  vi.advanceTimersByTime(6_000)
  expect(events.at(-1)).toEqual({ type: 'status', status: 'reconnecting' })
  client.leave()
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels an outstanding reconnect on leave', () => {
  const { client, socket, sockets } = setup()
  socket.close()
  client.leave()
  vi.advanceTimersByTime(60_000)
  expect(sockets).toHaveLength(1)
})

it.each([
  ['join', '@room-id=78 :tmi.twitch.tv ROOMSTATE #studio'],
  ['notice', ':tmi.twitch.tv NOTICE * :Unavailable'],
])('stops delivery if the viewer leaves inside the %s callback', (_, line) => {
  vi.useFakeTimers()
  const entry = fakeSocket('test')
  const events: ChatEvent[] = []
  const client = joinChat('studio', event => {
    events.push(event)
    if (event.type === 'notice' || (event.type === 'status' && event.status === 'joined')) client.leave()
  }, () => entry.socket)
  entry.open()
  entry.receive(line, '@id=late :old!old PRIVMSG #studio :stale')
  expect(events).toHaveLength(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('reports only the mode changes Twitch sent, with zero distinct from followers-only being off', () => {
  const { join, receive, events, client } = setup()
  join()
  receive(
    '@room-id=78;followers-only=0;slow=20;subs-only=0;emote-only=1;r9k=1 :tmi.twitch.tv ROOMSTATE #studio',
    '@slow=3 :tmi.twitch.tv ROOMSTATE #studio',
    '@followers-only=60 :tmi.twitch.tv ROOMSTATE #studio',
    '@followers-only=-1;slow=0;subs-only=1;emote-only=0;r9k=0 :tmi.twitch.tv ROOMSTATE #studio',
  )
  expect(events.filter(e => e.type === 'modes').map(e => e.changes)).toEqual([
    { followers: 0, slow: 20, subscribers: false, emotes: true, unique: true },
    { slow: 3 },
    { followers: 60 },
    { followers: -1, slow: 0, subscribers: true, emotes: false, unique: false },
  ])
  client.leave()
})

it('ignores malformed room settings, other channels and commands that only look like a room update', () => {
  const { join, receive, events, client } = setup()
  join()
  receive(
    '@followers-only=20;emote-only=1 :tmi.twitch.tv ROOMSTATE #other',
    '@followers-only=5 :tmi.twitch.tv NOTICE #studio :A notice',
    '@followers-only=-2;slow=-1;subs-only=yes;emote-only=8;r9k=false :tmi.twitch.tv ROOMSTATE #studio',
    '@followers-only=;slow=300ms :tmi.twitch.tv ROOMSTATE #studio',
    '@followers-only=9999999999999999999999999;slow=1.2 :tmi.twitch.tv ROOMSTATE #studio',
    '@followers-only=9min;slow=15 :tmi.twitch.tv ROOMSTATE #studio',
  )
  expect(events.filter(e => e.type === 'modes')).toEqual([{ type: 'modes', changes: { slow: 15 } }])
  client.leave()
})

it('parses USERNOTICE stream events, cheers with bits, and deduplicates notice IDs', () => {
  const { join, receive, events, client } = setup()
  join()
  receive(
    '@id=sub1;login=alice;display-name=Alice;msg-id=sub;msg-param-cumulative-months=1;system-msg=Alice\\ssubscribed\\sat\\sTier\\s1. :tmi.twitch.tv USERNOTICE #studio',
    '@id=resub1;login=bob;display-name=Bob;badges=subscriber/12;badge-info=subscriber/14;msg-id=resub;msg-param-cumulative-months=14;system-msg=Bob\\ssubscribed\\sfor\\s14\\smonths! :tmi.twitch.tv USERNOTICE #studio :Keep it up!',
    '@id=resub1;login=bob;msg-id=resub;system-msg=Duplicate :tmi.twitch.tv USERNOTICE #studio :dup',
    '@id=gift1;login=carol;msg-id=subgift;msg-param-recipient-display-name=Dan;system-msg=Carol\\sgifted\\sa\\sTier\\s1\\ssub\\sto\\sDan! :tmi.twitch.tv USERNOTICE #studio',
    '@id=mgift1;login=carol;msg-id=submysterygift;msg-param-mass-gift-count=5;system-msg=Carol\\sis\\sgifting\\s5\\ssubs! :tmi.twitch.tv USERNOTICE #studio',
    '@id=raid1;login=raider;msg-id=raid;msg-param-viewerCount=42;system-msg=42\\sraiders\\sfrom\\sraider\\shave\\sjoined! :tmi.twitch.tv USERNOTICE #studio',
    '@id=ann1;login=studio;display-name=Studio;msg-id=announcement;msg-param-color=BLUE :tmi.twitch.tv USERNOTICE #studio :Stream schedule moved',
    '@id=other1;msg-id=bitsbadgetier;system-msg=Unlocked\\sa\\snew\\sBits\\sbadge :tmi.twitch.tv USERNOTICE #studio',
    '@id=cheer1;bits=250 :donor!d@d PRIVMSG #studio :Cheer250 nice play',
    '@id=cheerbad;bits=0 :donor!d@d PRIVMSG #studio :Not bits',
    '@id=cheerabc;bits=abc :donor!d@d PRIVMSG #studio :Still not bits',
    '@id=empty;msg-id=sub :tmi.twitch.tv USERNOTICE #studio',
    '@id=wrongroom;msg-id=sub;system-msg=Wrong :tmi.twitch.tv USERNOTICE #other',
  )
  const msgs = events.filter(e => e.type === 'message').map(e => e.message)
  expect(msgs.map(m => m.id)).toEqual(['sub1', 'resub1', 'gift1', 'mgift1', 'raid1', 'ann1', 'other1', 'cheer1', 'cheerbad', 'cheerabc'])
  expect(msgs[0]?.notice).toEqual({ kind: 'sub', msgId: 'sub', systemMessage: 'Alice subscribed at Tier 1.', months: 1 })
  expect(msgs[1]?.notice).toEqual({ kind: 'resub', msgId: 'resub', systemMessage: 'Bob subscribed for 14 months!', months: 14 })
  expect(msgs[1]?.text).toBe('Keep it up!')
  expect(msgs[2]?.notice).toEqual({ kind: 'subgift', msgId: 'subgift', systemMessage: 'Carol gifted a Tier 1 sub to Dan!', recipient: 'Dan' })
  expect(msgs[3]?.notice).toEqual({ kind: 'submysterygift', msgId: 'submysterygift', systemMessage: 'Carol is gifting 5 subs!', giftCount: 5 })
  expect(msgs[4]?.notice).toEqual({ kind: 'raid', msgId: 'raid', systemMessage: '42 raiders from raider have joined!', viewers: 42 })
  expect(msgs[5]?.notice).toEqual({ kind: 'announcement', msgId: 'announcement', systemMessage: 'Announcement', color: 'blue' })
  expect(msgs[5]?.text).toBe('Stream schedule moved')
  expect(msgs[6]?.displayName).toBe('Twitch')
  expect(msgs[6]?.notice).toEqual({ kind: 'other', msgId: 'bitsbadgetier', systemMessage: 'Unlocked a new Bits badge' })
  expect(msgs[7]?.bits).toBe(250)
  expect(msgs[8]?.bits).toBeUndefined()
  expect(msgs[9]?.bits).toBeUndefined()
  client.leave()
})

it('reads historical PRIVMSG bits and USERNOTICE lines via earlierMessage', () => {
  const ann = earlierMessage(
    '@id=h1;login=studio;msg-id=announcement;msg-param-color=green :tmi.twitch.tv USERNOTICE #studio :Rules reminder',
    'studio',
  )
  expect(ann?.notice).toEqual({ kind: 'announcement', msgId: 'announcement', systemMessage: 'Announcement', color: 'green' })
  expect(ann?.text).toBe('Rules reminder')
  const cheer = earlierMessage('@id=h2;bits=100 :fan!f@f PRIVMSG #studio :Cheer100 hype', 'studio')
  expect(cheer?.bits).toBe(100)
  expect(earlierMessage('@id=h3;rm-deleted=1;msg-id=sub;system-msg=Deleted :tmi.twitch.tv USERNOTICE #studio', 'studio')).toBeUndefined()
})

it('keeps only valid reply identifiers, never the parent text or display name', () => {
  const reply = earlierMessage('@id=post;reply-parent-msg-id=b;reply-parent-user-id=42;reply-thread-parent-msg-id=a;' +
    'reply-parent-msg-body=concealed;reply-parent-display-name=Former :river!r PRIVMSG #studio :Good news', 'studio')
  expect(reply).toMatchObject({ id: 'post', replyTo: 'b', replyRoot: 'a', replyUserId: '42' })
  expect(JSON.stringify(reply)).not.toMatch(/concealed|Former/)
  for (const tags of ['reply-parent-msg-id=a/b;reply-parent-user-id=42;reply-thread-parent-msg-id=a',
    'reply-parent-msg-id=a;reply-parent-user-id=abc;reply-thread-parent-msg-id=b/c']) {
    const row = earlierMessage('@id=test;' + tags + ' :river!r PRIVMSG #studio :Hi', 'studio')
    expect(row?.replyRoot).toBeUndefined()
    expect(row?.replyUserId).toBeUndefined()
  }
})

it('identifies highlighted messages and shared room notices without conflating the home channel', () => {
  const { client, events, receive, join } = setup()
  join()
  receive(
    '@id=one;room-id=78;source-room-id=78;msg-id=highlighted-message :rain!r PRIVMSG #studio :Hello',
    '@id=two;room-id=78;source-room-id=89;custom-reward-id=gift :iris!i PRIVMSG #studio :A reward',
    '@id=three;room-id=78;source-room-id=89;login=wave;msg-id=sharedchatnotice;source-msg-id=sub;system-msg=Subscribed :tmi.twitch.tv USERNOTICE #studio',
  )
  const messages = events.flatMap(event => event.type === 'message' ? [event.message] : [])
  expect(messages[0]).not.toHaveProperty('shared')
  expect(messages[0]?.reward).toBe('highlight')
  expect(messages[1]).toMatchObject({ shared: true, reward: 'redemption' })
  expect(messages[2]).toMatchObject({ shared: true, notice: { kind: 'sub' } })
  client.leave()
})
