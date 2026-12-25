import { afterEach, expect, test, vi } from 'vitest'
import type { Frame } from '@fkn/lib'
import { accountPath, accountRequest, accountRequests, viewerRecording } from '../../../src/account-requests'
import { frameTask, type Session } from '../../../src/auth'
import { blockedPeople, chatAccount, chatViewer, readChat } from '../../../src/chat/account'
import { moderate } from '../../../src/chat/moderation'
import { canDelete, sendMessage } from '../../../src/chat/submit'
import { subscriberPlaylist } from '../../../src/player/subscriber'

const data = {
  currentUser: { id: '42', login: 'me', bitsBalance: 0 },
  user: {
    id: '1', login: 'lake', chatSettings: { rules: ['Be kind'] }, self: { isModerator: false, chatRestrictedReasons: [] },
    channel: { id: '1', communityPointsSettings: { isEnabled: true }, self: { communityPoints: { balance: 0 } } },
  },
}
const viewer = chatViewer(data, 'lake')!

test('followers-only eligibility uses Twitch follow time and the current room minimum', () => {
  const now = Date.parse('2026-12-21T06:00:00Z')
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const restrictions = (minutes: number | null | undefined, followedAt?: string, other: string[] = []) =>
    chatViewer({ ...data, user: {
      ...data.user, chatSettings: { ...data.user.chatSettings, followersOnlyDurationMinutes: minutes },
      self: { ...data.user.self, follower: followedAt ? { followedAt } : null,
        chatRestrictedReasons: ['FOLLOWERS_ONLY', 'FOLLOWERS_ONLY_ZERO', ...other] },
    } }, 'lake')!.restrictions
  const blocked = ['FOLLOWERS_ONLY', 'FOLLOWERS_ONLY_ZERO']
  expect(restrictions(0, new Date(now).toISOString())).toEqual([])
  expect(restrictions(10, new Date(now - 600_000).toISOString())).toEqual([])
  expect(restrictions(10, new Date(now - 599_999).toISOString())).toEqual(blocked)
  expect(restrictions(10, new Date(now - 800_000).toISOString(), ['BANNED'])).toEqual(['BANNED'])
  expect(restrictions(0)).toEqual(blocked)
  expect(restrictions(0, new Date(now + 1000).toISOString())).toEqual(blocked)
  expect(restrictions(0, 'invalid')).toEqual(blocked)
  expect(restrictions(undefined, new Date(now - 800_000).toISOString())).toEqual(blocked)
  expect(restrictions(null)).toEqual([])
})
const query = 'query TallyChat($login: String!) { user(login: $login) { id } }'
const variables = { login: 'lake' }
const signal = new AbortController().signal

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const setup = () => {
  const client = {
    query: vi.fn().mockResolvedValue({ data }),
    mutate: vi.fn().mockResolvedValue({ data: { sendChatMessage: { message: { id: 'sent' }, dropReason: null } } }),
  }
  const node = { __reactFiber$entry: { return: { memoizedProps: { value: { client } } } } }
  const page = {
    hidden: false, signed: true,
    querySelector: (selector: string) => selector.includes('login-button') ? !page.signed : node,
  }
  const url = { origin: 'https://www.twitch.tv', pathname: accountPath }
  vi.stubGlobal('location', url)
  vi.stubGlobal('document', page)
  const permissions = vi.fn().mockResolvedValue([{ allow: true }])
  const evaluate = vi.fn(async (fn, arg) => fn(structuredClone(arg)))
  const frame = { requestPermissions: permissions, evaluate } as unknown as Frame
  const account = chatAccount(run => run(frame, signal), 'lake', () => viewer)
  return { client, frame, page, url, account, evaluate, permissions }
}

test('the viewer and balances must belong to the requested channel and authenticated user', () => {
  expect(viewer).toMatchObject({ channelID: '1', displayName: 'me', bits: 0, points: 0, rules: ['Be kind'], mod: false })
  expect(chatViewer(data, 'other')).toBeUndefined()
  expect(chatViewer({ ...data, currentUser: undefined }, 'lake')).toBeUndefined()
  expect(chatViewer({ ...data, user: { ...data.user, chatSettings: {} } }, 'lake')).toBeUndefined()
  expect(chatViewer({ ...data, user: { ...data.user, channel: { id: '2' } } }, 'lake')).toBeUndefined()
  expect(chatViewer({ ...data, currentUser: { ...data.currentUser, bitsBalance: -1 } }, 'lake')?.bits).toBeUndefined()
})

test('the account history query requests the source room and bars deletion of shared messages', async () => {
  const { frame, client } = setup()
  const sample = { id: 'a', sender: { id: viewer.id, login: viewer.login }, content: { text: 'Hi' } }
  const recentChatMessages = [{ ...sample, sourceChannel: { id: '2' } }, { ...sample, id: 'b', sourceChannel: { id: '1' } }]
  client.query.mockResolvedValueOnce({ data: { ...data, user: { ...data.user, channel: { ...data.user.channel, recentChatMessages } } } })
  const { recent } = await readChat(frame, signal, 'lake', {} as Session)
  expect(JSON.stringify(client.query.mock.calls[0]![0].query)).toContain('"sourceChannel"')
  expect(recent.map(row => canDelete(viewer, row))).toEqual([false, true])
})

test('the directory uses a read-only document for history, then a distinct, freshly authorized write', async () => {
  const { frame, client, permissions, account } = setup()
  expect(await readChat(frame, signal, 'lake', {} as Session)).toMatchObject({ viewer, recent: [] })
  expect(client.mutate).not.toHaveBeenCalled()
  client.query.mockClear()
  expect(await sendMessage(account, viewer, 'hello', 'other', () => true)).toBe('sent')
  expect(client.query).toHaveBeenCalledOnce()
  expect(permissions.mock.calls.map(([grants]) => grants[0].category)).toEqual(['evaluation', 'interaction'])
  expect(client.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    mutation: expect.objectContaining({ kind: 'Document' }), fetchPolicy: 'no-cache',
    variables: { input: { message: 'hello', channelID: '1', nonce: expect.any(String), replyParentMessageID: 'other' } },
  }))
})

test('the people a viewer blocked are read once per account, and the chat works without them', async () => {
  const { frame, client, permissions } = setup()
  const session = {} as Session
  let account = data.currentUser
  // Twitch leaves the whole viewer out when it cannot give the list, and keeps a gap for an account that is gone.
  const answers = [null, { id: '42', blockedUsers: [null, { login: 'river' }] }, { id: '77', blockedUsers: [{ login: 'moss' }] }]
  client.query.mockImplementation(async ({ query }) => ({
    data: query.definitions[0].name.value === 'TallyBlocked' ? { currentUser: answers.shift() } : { ...data, currentUser: account },
  }))
  const read = async () => (await readChat(frame, signal, 'lake', session)).viewer.id
  expect(await read()).toBe('42')
  expect(permissions.mock.calls[0]![0][0].reason).toContain('the people you blocked')
  expect(blockedPeople.has(session)).toBe(false)
  for (let i = 0; i < 2; i++) expect(await read()).toBe('42')
  expect(blockedPeople.get(session)?.people).toEqual(new Set(['river']))
  // The viewer changes accounts on twitch.tv.
  account = { ...account, id: '77' }
  for (let i = 0; i < 2; i++) expect(await read()).toBe('77')
  expect(blockedPeople.get(session)?.people).toEqual(new Set(['moss']))
  expect(client.query).toHaveBeenCalledTimes(8)
})

test('the chat waits three seconds for a list of blocked people that never comes', async () => {
  vi.useFakeTimers()
  const { frame, client } = setup()
  const session = {} as Session
  client.query.mockImplementation(({ query }) => query.definitions[0].name.value === 'TallyBlocked' ? new Promise(() => {}) : Promise.resolve({ data }))
  const reading = readChat(frame, signal, 'lake', session)
  await vi.advanceTimersByTimeAsync(3000)
  expect(await reading).toMatchObject({ viewer })
  expect(blockedPeople.has(session)).toBe(false)
})

test('a partial account check cannot authorize a chat send', async () => {
  const { account, client } = setup()
  for (const self of [{}, { chatRestrictedReasons: 'NONE' }, { chatRestrictedReasons: [null] }]) {
    client.query.mockResolvedValueOnce({ data: { ...data, user: { ...data.user, self } } })
    await expect(sendMessage(account, viewer, 'Hold this draft', undefined, () => true)).rejects.toThrow('Check chat restrictions')
  }
  expect(client.mutate).not.toHaveBeenCalled()
})

test('real Twitch restriction payloads allow exempt viewers and inactive room modes while blocking active ones', async () => {
  const { account, client } = setup()
  const send = () => sendMessage(account, viewer, 'salut', undefined, () => true)
  client.query.mockResolvedValueOnce({ data: { ...data, user: { ...data.user, self: { ...data.user.self, chatRestrictedReasons: null } } } })
  await expect(send()).resolves.toBe('sent')
  client.query.mockResolvedValueOnce({
    data: {
      ...data,
      user: {
        ...data.user,
        chatSettings: { rules: ['Be kind'], isSubscribersOnlyModeEnabled: false, slowModeDurationSeconds: null, followersOnlyDurationMinutes: 10 },
        self: { ...data.user.self, chatRestrictedReasons: ['SUBSCRIBERS_ONLY', 'SLOW_MODE'] },
      },
    },
  })
  await expect(send()).resolves.toBe('sent')
  client.query.mockResolvedValueOnce({
    data: {
      ...data,
      user: {
        ...data.user,
        chatSettings: { rules: ['Be kind'], isSubscribersOnlyModeEnabled: false, followersOnlyDurationMinutes: 10 },
        self: { ...data.user.self, chatRestrictedReasons: ['SUBSCRIBERS_ONLY', 'FOLLOWERS_ONLY', 'SLOW_MODE'] },
      },
    },
  })
  await expect(send()).rejects.toThrow('Only eligible followers can chat.')
  expect(client.mutate).toHaveBeenCalledTimes(2)
  const doc = client.mutate.mock.calls[0]![0].mutation
  expect(doc.definitions[0].name.value).toBe('sendChatMessage')
})

test('announcements and shoutouts recheck the caller and require explicit success', async () => {
  const { client, frame } = setup()
  const mod = { ...viewer, mod: true }
  const room = { ...data.user, self: { ...data.user.self, isModerator: true } }
  const account = chatAccount(run => run(frame, signal), room.login, () => mod)
  const ask = () => moderate(account, mod, { kind: 'shoutout', target: { login: 'river' } }, () => true)
  for (const login of ['me', 'lake', 'a/b', '']) {
    await expect(moderate(account, mod, { kind: 'shoutout', target: { login } }, () => true)).rejects.toThrow()
  }
  expect(client.query).not.toHaveBeenCalled()
  client.query.mockResolvedValueOnce({ data: { currentUser: { ...data.currentUser, login: 'changed' }, user: room } })
  await expect(ask()).rejects.toThrow('Action canceled.')
  expect(client.mutate).not.toHaveBeenCalled()
  client.query.mockResolvedValue({ data: { ...data, user: room } })
  client.mutate.mockResolvedValue({ data: { createShoutout: {}, sendAnnouncementMessage: {} } })
  await expect(ask()).rejects.toThrow('Change not confirmed.')
  const announce = () => moderate(account, mod, { kind: 'announce', text: 'Check this out', color: 'primary' }, () => true)
  await expect(announce()).rejects.toThrow('Change not confirmed.')
  expect(client.mutate).toHaveBeenCalledTimes(2)
  client.mutate.mockResolvedValueOnce({ data: { sendAnnouncementMessage: { error: null } } })
  await expect(announce()).resolves.toBeUndefined()
  expect(client.mutate.mock.calls[2]![0].variables.input).toEqual({ channelID: '1', color: 'PRIMARY', message: 'Check this out' })
})

test('the directory rejects other destinations, signed-out sessions and mixed operations', async () => {
  const { client, frame, url, page } = setup()
  const read = () => accountRequest(frame, signal, query, variables)
  url.pathname = '/login'
  await expect(read()).rejects.toThrow()
  url.pathname = accountPath
  url.origin = 'https://example.org'
  await expect(read()).rejects.toThrow()
  url.origin = 'https://www.twitch.tv'
  page.signed = false
  await expect(read()).rejects.toThrow()
  page.signed = true
  await expect(accountRequest(frame, signal, query + ' mutation Other { test }', variables)).rejects.toThrow()
  await expect(accountRequest(frame, signal, query, variables, true)).rejects.toThrow()
  expect(client.query).not.toHaveBeenCalled()
  expect(client.mutate).not.toHaveBeenCalled()
})

test('aborting before delivery never runs either operation, and an uncertain mutation never retries', async () => {
  const { frame, client, account, evaluate } = setup()
  await expect(accountRequest(frame, AbortSignal.abort(), query, variables)).rejects.toThrow()
  expect(evaluate).not.toHaveBeenCalled()
  client.mutate.mockResolvedValue({ data: { sendChatMessage: { message: { id: 'sent' } } }, errors: [{}] })
  await expect(sendMessage(account, viewer, 'hello', undefined, () => true)).rejects.toThrow()
  expect(client.mutate).toHaveBeenCalledTimes(1)
})

/** Opens Twitch's pages in `frames`. None of them ever answers `evaluate`. */
const directories = (answer = Promise.resolve([{ allow: true }])) => {
  vi.useFakeTimers()
  const owner = new AbortController()
  const frames: { remove: () => void, isConnected: boolean }[] = []
  vi.stubGlobal('document', {
    createElement: () => ({ isConnected: true, remove() { this.isConnected = false } }),
    body: { append: (item: typeof frames[number]) => frames.push(item) },
  })
  const goto = vi.fn()
  const evaluate = vi.fn(() => new Promise(() => {}))
  const attach = vi.fn(async () => ({ requestPermissions: () => answer, goto, locator: () => ({ count: async () => 1 }), evaluate }))
  return { owner, frames, goto, evaluate, attach, session: { signal: owner.signal, attach } as unknown as Session }
}

test('an account request reuses a single quiet directory and removes it on idle, reset or disconnect', async () => {
  const { owner, frames, goto, attach, session } = directories()
  const cancel = new AbortController()
  const run = accountRequests(session, cancel.signal)
  await Promise.all([run(async () => {}), run(async () => {})])
  expect(attach).toHaveBeenCalledTimes(1)
  expect(goto).toHaveBeenCalledWith('https://www.twitch.tv/directory/following/channels?no-mobile-redirect=true', expect.any(Object))
  await vi.advanceTimersByTimeAsync(45_001)
  expect(frames[0]?.isConnected).toBe(false)
  await run(async () => {})
  expect(attach).toHaveBeenCalledTimes(2)
  const held = run(async () => new Promise(() => {}))
  cancel.abort()
  await expect(held).rejects.toThrow()
  expect(frames[1]?.isConnected).toBe(false)
  await expect(run(async () => {})).rejects.toThrow()
  const next = accountRequests(session, signal)
  await next(async () => {})
  owner.abort()
  expect(frames[2]?.isConnected).toBe(false)
})

for (const step of ['loading', 'request']) test('a page of Twitch that stops answering at its ' + step + ' is given up after 45 seconds, and the next one is new', async () => {
  const { frames, goto, session } = directories()
  const run = accountRequests(session, signal)
  if (step === 'loading') goto.mockReturnValueOnce(new Promise(() => {}))
  else await run(async () => {})
  const failed = expect(run((frame, active) => accountRequest(frame, active, query, variables))).rejects.toMatchObject({ name: 'TimeoutError' })
  await vi.advanceTimersByTimeAsync(44_900)
  expect(frames[0]?.isConnected).toBe(true)
  await vi.advanceTimersByTimeAsync(200)
  await failed
  expect(frames[0]?.isConnected).toBe(false)
  await run(async () => {})
  expect(frames).toHaveLength(2)
})

test('a page of Twitch on which FKN itself ran out of time is not used again', async () => {
  const { frames, evaluate, session } = directories()
  evaluate.mockRejectedValueOnce(Object.assign(Error('Evaluation timed out'), { name: 'TimeoutError' }))
  const run = accountRequests(session, signal)
  await expect(run((frame, active) => accountRequest(frame, active, query, variables))).rejects.toThrow()
  expect(frames[0]?.isConnected).toBe(false)
  await run(async () => {})
  expect(frames).toHaveLength(2)
})

test('a question that lost its answer keeps nobody waiting for more than ten minutes', async () => {
  const { frames, session } = directories(new Promise(() => {}))
  const run = accountRequests(session, signal)
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const limit = new AbortController()
    setTimeout(() => limit.abort(new DOMException('Too slow', 'TimeoutError')), ms)
    return limit.signal
  })
  const freed = expect(run(async () => {})).rejects.toMatchObject({ name: 'TimeoutError' })
  await vi.advanceTimersByTimeAsync(599_900)
  expect(frames[0]?.isConnected).toBe(true)
  await vi.advanceTimersByTimeAsync(200)
  await freed
  expect(frames[0]?.isConnected).toBe(false)
})

test('a no is heard even when the request it was for has ended meanwhile', async () => {
  const answer = Promise.withResolvers<{ allow: boolean }[]>()
  const { frame, permissions } = setup()
  permissions.mockReturnValue(answer.promise)
  const left = new AbortController()
  const refused = vi.fn()
  const account = chatAccount(run => frameTask(left.signal, () => run(frame, left.signal)), 'lake', () => viewer)
  const change = expect(account.change('Claim', 'mutation TallyClaim { claim }', {}, undefined, undefined, refused)).rejects.toThrow()
  left.abort()
  await change
  expect(refused).not.toHaveBeenCalled()
  answer.resolve([{ allow: false }])
  await vi.waitFor(() => expect(refused).toHaveBeenCalledOnce())
})

for (const [what, read] of [
  ['recording', viewerRecording], ['live channel', subscriberPlaylist],
] as const) test('playback of a ' + what + ' waits for the viewer, and then 45 seconds for Twitch', async () => {
  const answer = Promise.withResolvers<{ allow: boolean }[]>()
  const { frames, evaluate, session } = directories(answer.promise)
  const failed = expect(read(session, '123', signal)).rejects.toMatchObject({ name: 'TimeoutError' })
  await vi.advanceTimersByTimeAsync(300_000)
  answer.resolve([{ allow: true }])
  await vi.advanceTimersByTimeAsync(44_900)
  expect(evaluate).toHaveBeenCalled()
  expect(frames[0]?.isConnected).toBe(true)
  await vi.advanceTimersByTimeAsync(200)
  await failed
  expect(frames[0]?.isConnected).toBe(false)
})
