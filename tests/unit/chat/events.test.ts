import { afterEach, expect, test, vi } from 'vitest'
import type { ChatAccount, ChatViewer } from '../../../src/chat/account'
import { participation, predictionAmount, roomEvents, submitBallot, visiblePin } from '../../../src/chat/events'
import { defaults } from '../../../src/chat/preferences'

const startedAt = '2026-01-02T10:00:00Z'
const now = Date.parse(startedAt) + 1000
const viewer: ChatViewer = {
  id: '12', login: 'lake', channelID: '34', displayName: 'Lake', color: '', mod: false, vip: false,
  restrictions: [], rules: [],
}
const poll = {
  id: 'poll-1', title: 'Next game?', status: 'ACTIVE', startedAt, endedAt: null, durationSeconds: 60,
  remainingDurationMilliseconds: 55_000, self: { voter: null },
  choices: [{ id: 'a', title: 'Puzzle', votes: { total: 0 } }, { id: 'b', title: 'Racing', votes: { total: 3 } }],
}
const prediction = {
  id: 'forecast', title: 'Finish ||in first place||?', status: 'ACTIVE', createdAt: startedAt, predictionWindowSeconds: 60,
  outcomes: [{ id: 'one', title: 'Yes', totalPoints: 150 }, { id: 'two', title: 'No', totalPoints: 0 }],
}
const node = {
  id: 'pin', type: 'MOD', startsAt: startedAt, endsAt: null,
  pinnedMessage: {
    id: 'line', deletedAt: null, sentAt: startedAt, sender: { id: '56', login: 'river' },
    content: { text: 'Hello world' },
  },
}
const channel = {
  id: '34', pinnedChatMessages: { edges: [{ node }] }, activePredictionEvents: [prediction],
  predictionSettings: { isEligibleForPredictions: true },
  self: { communityPoints: { balance: 100 }, recentPredictions: [] },
}
const user = { login: 'sky', id: '34', viewablePoll: poll, channel }
const data = {
  user, currentUser: { id: '12', predictionsSettings: { hasAcceptedTOS: true } },
  predictionEvent: { id: 'forecast', self: { restriction: null } },
}
const snapshot = roomEvents(data, 'sky', now)!

test('guest room events have a bounded lifetime, visible counts and spoiler-safe labels', () => {
  expect(snapshot.poll?.closes).toBe(now + 55_000)
  expect(snapshot.poll?.choices[0]?.count).toBe(0)
  expect(snapshot.prediction?.title).toBe('Finish [spoiler]?')
  expect(snapshot.prediction?.choices[0]?.count).toBe(150)
  expect(roomEvents(data, 'other', now)).toBeUndefined()
  expect(roomEvents({ user: { ...user, id: '56' } }, 'sky', now)).toBeUndefined()
  const expired = roomEvents(data, 'sky', now + 60_000)
  expect(expired?.poll).toBeUndefined()
  expect(expired?.prediction).toBeUndefined()
  const locked = { ...channel, activePredictionEvents: [], lockedPredictionEvents: [{ ...prediction, status: 'LOCKED' }] }
  const event = roomEvents({ user: { ...user, channel: locked } }, 'sky', now)?.prediction
  expect(event?.id).toBe('forecast')
  expect(event?.closes).toBeUndefined()
})

test('ended, empty, malformed and duplicate choices do not become polls', () => {
  for (const viewablePoll of [
    { ...poll, status: 'COMPLETED' }, { ...poll, endedAt: startedAt }, { ...poll, remainingDurationMilliseconds: 0 },
    { ...poll, startedAt: 'unknown' }, { ...poll, choices: [] }, { ...poll, choices: [poll.choices[0]!, poll.choices[0]!] },
    { ...poll, choices: [...poll.choices, { id: 'c', title: 'Test', votes: { total: -1 } }] },
  ]) expect(roomEvents({ user: { ...user, viewablePoll } }, 'sky', now)?.poll).toBeUndefined()
})

test('expired or deleted pins stay hidden and moderation outlives the rolling log', () => {
  for (const item of [
    { ...node, endsAt: startedAt }, { ...node, type: 'OTHER' },
    { ...node, pinnedMessage: { ...node.pinnedMessage, deletedAt: startedAt } },
  ]) {
    const source = { ...channel, pinnedChatMessages: { edges: [{ node: item }] } }
    expect(roomEvents({ user: { ...user, channel: source } }, 'sky', now)?.pin).toBeUndefined()
  }
  const pin = snapshot.pin!.row
  const room = { prefs: defaults, rows: [], moderation: [] }
  expect(visiblePin(pin, room)?.text).toBe('Hello world')
  expect(visiblePin(pin, { ...room, prefs: { ...defaults, blocked: 'hello' } })).toBeUndefined()
  expect(visiblePin(pin, { ...room, prefs: { ...defaults, restore: true }, rows: [{ ...pin, removed: true }] })).toBeUndefined()
  expect(visiblePin(pin, { ...room, moderation: [{ type: 'delete', id: 'line' }] })).toBeUndefined()
  expect(visiblePin(pin, { ...room, moderation: [{ type: 'clear', userId: '56' }] })).toBeUndefined()
  expect(visiblePin(pin, { ...room, moderation: [{ type: 'clear' }] })).toBeUndefined()
  expect(visiblePin(pin, { ...room, moderation: [{ type: 'delete', id: 'other' }] })?.id).toBe('line')
})

test('a free vote requires an unchanged active poll and an explicit absence of an earlier vote', () => {
  const vote = snapshot.poll!
  expect(participation(data, viewer, vote, now).reason).toBeUndefined()
  const emptyVote = { ...poll, self: { voter: { id: 'voter', choices: [] } } }
  expect(participation({ ...data, user: { ...user, viewablePoll: emptyVote } }, viewer, vote, now).reason).toBeUndefined()
  expect(participation(data, { ...viewer, id: '13' }, vote, now).reason).toBeTruthy()
  expect(participation(data, viewer, vote, now + 60_000).reason).toBeTruthy()
  for (const viewablePoll of [
    { ...poll, id: 'poll-2' }, { ...poll, choices: poll.choices.toReversed() },
    { ...poll, title: 'Different question' }, { ...poll, self: undefined }, { ...poll, self: { voter: { id: 'voter' } } },
    { ...poll, self: { voter: { id: 'voter', choices: [{ votes: { total: 1 } }] } } },
  ]) {
    const source = { ...data, user: { ...user, viewablePoll } }
    expect(participation(source, viewer, vote, now).reason).toBeTruthy()
  }
})

test('prediction requires accepted terms, no restrictions and a current balance in the correct channel', () => {
  const event = snapshot.prediction!
  expect(participation(data, viewer, event, now)).toMatchObject({ used: 0, limit: 100 })
  const broadcaster = { ...data, currentUser: { ...data.currentUser, id: '34' } }
  expect(participation(broadcaster, { ...viewer, id: '34' }, event, now).reason).toBeTruthy()
  for (const source of [
    { ...data, currentUser: { id: '12', predictionsSettings: { hasAcceptedTOS: false } } },
    { ...data, user: { ...user, channel: { ...channel, self: undefined } } },
    { ...data, user: { ...user, channel: { ...channel, predictionSettings: { isEligibleForPredictions: false } } } },
    { ...data, predictionEvent: { ...data.predictionEvent, id: 'other' } },
    ...[undefined, 'CAN_MANAGE_PREDICTIONS', 'REGION_LOCKED', 'CATEGORY_REGION_LOCKED', 'unknown'].map(restriction =>
      ({ ...data, predictionEvent: { id: 'forecast', self: { restriction } } })),
  ]) expect(participation(source, viewer, event, now).reason).toBeTruthy()
})

test('only a chosen outcome and an explicit integer within the remaining allowance are valid', () => {
  const entry = { event: { id: 'forecast' }, outcome: { id: 'two' }, points: 249_950 }
  const self = { ...channel.self, recentPredictions: [entry, { ...entry, event: { id: 'other' } }] }
  const access = participation({ ...data, user: { ...user, channel: { ...channel, self } } }, viewer, snapshot.prediction!, now)
  expect(access).toMatchObject({ used: 249_950, limit: 50, balance: 100, prior: 'two' })
  expect(predictionAmount('50', 'two', access)).toBe(50)
  expect(predictionAmount('50', 'one', access)).toBeUndefined()
  for (const invalid of ['', '0', '51', '-1', '1.5', '1e1', ' 1', '250001']) {
    expect(predictionAmount(invalid, 'two', access)).toBeUndefined()
  }
})

afterEach(() => { vi.restoreAllMocks() })

const simulate = (reply: unknown, after: unknown = data, onGrant?: () => void) => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const writes: Record<string, unknown>[] = []
  const account: ChatAccount = {
    channelLogin: user.login,
    load: async () => { throw Error('Unexpected account load') },
    query: async <T>() => (writes.length ? after : data) as T,
    change: async <T>(_reason: string, _mutation: string, variables: Record<string, unknown>,
      valid?: (viewer: ChatViewer) => boolean, afterGrant?: () => Promise<void>) => {
      onGrant?.()
      if (!valid?.(viewer)) throw Error('Canceled')
      await afterGrant?.()
      writes.push(variables)
      return reply as T
    },
  }
  return { writes, account }
}

test('a confirmed free vote sends one chosen option without a points or token field', async () => {
  const { writes, account } = simulate({ voteInPoll: { error: null, voter: { id: 'voter' } } })
  const send = (choice: string, amount = '') => submitBallot(account, viewer, 'sky', snapshot.poll!, choice, amount, () => true)
  await expect(send('other')).rejects.toThrow()
  await expect(send('a', '10')).rejects.toThrow()
  await expect(send('a')).resolves.toEqual({ message: 'Voted' })
  expect(writes).toEqual([{ input: { choiceID: 'a', pollID: 'poll-1', userID: '12', voteID: expect.stringMatching(/^[a-f0-9]{32}$/) } }])
})

test('an event closed or a balance spent during the permission prompt cancels the write', async () => {
  for (const isPoll of [true, false]) {
    let changed = false
    const { account, writes } = simulate({}, data, () => { changed = true })
    const wallet = { ...channel.self, communityPoints: { balance: 1 } }
    const update = { ...data, user: { ...user, viewablePoll: null, channel: { ...channel, self: wallet } } }
    account.query = async <T>() => (changed ? update : data) as T
    await expect(submitBallot(account, viewer, 'sky', isPoll ? snapshot.poll! : snapshot.prediction!,
      isPoll ? 'a' : 'one', isPoll ? '' : '10', () => true)).rejects.toThrow()
    expect(writes).toHaveLength(0)
  }
})

test('a prediction reports the refreshed balance only after the chosen outcome and total are confirmed', async () => {
  const entry = { event: { id: 'forecast' }, outcome: { id: 'one' }, points: 25 }
  const self = { communityPoints: { balance: 77 }, recentPredictions: [entry] }
  const updated = { ...data, user: { ...user, channel: { ...channel, self } } }
  const { writes, account } = simulate({ makePrediction: { error: null } }, updated)
  const send = (amount: string) => submitBallot(account, viewer, 'sky', snapshot.prediction!, 'one', amount, () => true)
  await expect(send('101')).rejects.toThrow()
  await expect(send('25')).resolves.toMatchObject({ balance: 77 })
  expect(writes).toEqual([{ input: {
    eventID: 'forecast', outcomeID: 'one', points: 25, transactionID: expect.stringMatching(/^[a-f0-9]{32}$/),
  } }])
})

test('a closed panel or an event that expires during confirmation cancels the pending write', async () => {
  let open = true
  const closed = simulate({}, data, () => { open = false })
  await expect(submitBallot(closed.account, viewer, 'sky', snapshot.poll!, 'a', '', () => open)).rejects.toThrow('Canceled')
  expect(closed.writes).toHaveLength(0)
  const expired = simulate({}, data, () => { vi.mocked(Date.now).mockReturnValue(now + 60_000) })
  await expect(submitBallot(expired.account, viewer, 'sky', snapshot.prediction!, 'one', '10', () => true)).rejects.toThrow('Canceled')
  expect(expired.writes).toHaveLength(0)
})

test('an uncertain prediction or stale post-submit read never reports success or triggers a retry', async () => {
  for (const reply of [{}, { makePrediction: { error: { code: 'REFUSED' } } }, { makePrediction: { error: null } }]) {
    const { account, writes } = simulate(reply)
    await expect(submitBallot(account, viewer, 'sky', snapshot.prediction!, 'one', '10', () => true)).rejects.toThrow('unconfirmed')
    expect(writes).toHaveLength(1)
  }
})
