import { expect, test } from 'vitest'
import { prependHistory, updateRows } from '../../../src/chat/history'
import { twitchHistory } from '../../../src/chat/recent'
import { roomEvents, visiblePin } from '../../../src/chat/events'
import { defaults } from '../../../src/chat/preferences'

const sample = {
  id: 'line-1', sentAt: '2026-01-02T12:00:00Z', deletedAt: null,
  sender: { id: '21', login: 'River', displayName: '川' },
  senderChatColor: '#1E90FF',
  content: { text: 'Hello world' },
}

test('only a different source room is shared and an invalid source cannot grant local actions', () => {
  const messages = twitchHistory([
    { ...sample, id: 'local', sourceChannel: null },
    { ...sample, id: 'same', sourceChannel: { id: '1' } },
    { ...sample, id: 'foreign', sourceChannel: { id: '2' } },
    { ...sample, id: 'invalid', sourceChannel: { id: 'invalid' } },
    { ...sample, id: 'empty', sourceChannel: {} },
  ], '1')
  expect(messages.map(row => [row.id, row.shared])).toEqual([['local', undefined], ['same', undefined], ['foreign', true]])
})

test('the stricter room origin wins on duplicate snapshots and pins even if a local copy is available', () => {
  const shared = { ...sample, sourceChannel: { id: '2' } }
  for (const items of [[sample, shared], [shared, sample]]) expect(twitchHistory(items, '1')[0]?.shared).toBe(true)
  const node = { id: 'pin', type: 'MOD', startsAt: sample.sentAt, endsAt: null, pinnedMessage: shared }
  const channel = { id: '1', pinnedChatMessages: { edges: [{ node }] } }
  const pin = roomEvents({ user: { id: '1', login: 'lake', channel } }, 'lake', Date.parse(sample.sentAt))?.pin?.row
  expect(pin?.shared).toBe(true)
  const rows = twitchHistory([sample], '1')
  expect(visiblePin(pin!, { rows, moderation: [], prefs: { ...defaults, hideShared: true } })).toBeUndefined()
})

test('signed-in replies retain the shared source, thread root and recipient only for intact references', () => {
  const parentMessage = { id: 'parent', deletedAt: null, sender: { id: '42' } }
  const threadParentMessage = { id: 'root', deletedAt: null }
  const reply = { ...sample, parentMessage, threadParentMessage, sourceChannel: { id: '2' } }
  expect(twitchHistory([reply], '1')[0]).toMatchObject({
    shared: true, replyTo: 'parent', replyRoot: 'root', replyUserId: '42',
  })
  for (const invalid of [null, { ...parentMessage, deletedAt: sample.sentAt }, { ...parentMessage, id: '../bad' }]) {
    const [message] = twitchHistory([{ ...reply, parentMessage: invalid }], '1')
    expect(message?.replyTo).toBeUndefined()
    expect(message?.replyRoot).toBeUndefined()
    expect(message?.replyUserId).toBeUndefined()
  }
  for (const id of ['0', '00', 'bad', '1'.repeat(21), 42]) {
    const [message] = twitchHistory([{ ...reply, parentMessage: { ...parentMessage, sender: { id } } }], '1')
    expect(message?.replyUserId).toBeUndefined()
    expect(message?.replyRoot).toBe('root')
  }
  for (const invalid of [null, { ...threadParentMessage, deletedAt: sample.sentAt }, { ...threadParentMessage, id: '../bad' }]) {
    const [message] = twitchHistory([{ ...reply, threadParentMessage: invalid }], '1')
    expect(message?.replyRoot).toBeUndefined()
    expect(message?.replyUserId).toBe('42')
  }
})

test('earlier messages preserve real identifiers and match the live room for moderation', () => {
  const messages = twitchHistory([sample, { ...sample, id: 'line-2' }], '1')
  expect(messages[0]).toEqual({
    id: 'line-1', userId: '21', login: 'river', displayName: '川', color: '#1e90ff',
    text: 'Hello world', first: false, sentAt: Date.parse(sample.sentAt), emotes: [],
  })
  const [first, second] = messages
  const merged = prependHistory([second!], messages, [])
  expect(merged).toEqual([{ ...first, earlier: true }, second])
  expect(updateRows(merged, { type: 'delete', id: 'line-1', login: 'river' }, false).map(row => row.text))
    .toEqual(['', 'Hello world'])
  expect(prependHistory([], messages, [{ type: 'clear', userId: '21' }])).toEqual([])
})

test('Twitch badge details keep the expected channel identity and reject untrusted artwork', () => {
  const badge = { setID: 'subscriber', version: '3', title: ' 3-Month Subscriber ', imageURL: 'https://static-cdn.jtvnw.net/badges/v1/sub-3/2' }
  const rows = twitchHistory([{ ...sample, senderBadges: [
    badge, { ...badge, version: '4' }, { setID: 'vip', version: '1' }, null,
    { ...badge, setID: 'other', imageURL: 'https://example.org/badges/v1/bad/2' },
    { ...badge, setID: 'fake', imageURL: badge.imageURL + '?tracker' },
    { ...badge, setID: '../bad' },
  ] }], '1')
  expect(rows[0]?.badges).toEqual([
    { set: 'subscriber', version: '3', title: '3-Month Subscriber', url: badge.imageURL },
    { set: 'vip', version: '1' },
  ])
  const many = Array.from({ length: 8 }, (_, index) => ({ ...badge, setID: 'badge' + index }))
  expect(twitchHistory([{ ...sample, senderBadges: many }], '1')[0]?.badges).toHaveLength(6)
})

test('native emotes use UTF-16 offsets and only intact fragments can supply styling or cheers', () => {
  const content = { text: '🌊 Kappa Cheer5', fragments: [
    { text: '🌊 ' }, { text: 'Kappa', content: { emoteID: '25' } },
    { text: ' ' }, { text: 'Cheer5', content: { bitsAmount: 5 } },
  ] }
  const [row, mismatch] = twitchHistory([
    { ...sample, content, parentMessage: { id: 'parent', deletedAt: null } },
    { ...sample, id: 'line-2', content: { ...content, text: 'different' }, parentMessage: { id: 'parent', deletedAt: sample.sentAt } },
  ], '1')
  expect(row).toMatchObject({ text: content.text, emotes: [{ id: '25', start: 3, end: 8 }], bits: 5, replyTo: 'parent' })
  expect(mismatch).toMatchObject({ text: 'different', emotes: [] })
  expect(mismatch?.bits).toBeUndefined()
  expect(mismatch?.replyTo).toBeUndefined()
})

test('incomplete fragments cannot style a matching prefix and invalid tokens stay plain', () => {
  const fragments = [{ text: 'Kappa', content: { emoteID: '25' } }, { text: ' Cheer5', content: { bitsAmount: 5 } }]
  const [partial, invalid] = twitchHistory([
    { ...sample, content: { text: 'Kappa Cheer5 extra', fragments } },
    { ...sample, id: 'line-2', content: { text: 'Kappa', fragments: [
      { text: 'Kappa', content: { emoteID: '../../fake', bitsAmount: -1 } },
    ] } },
  ], '1')
  for (const row of [partial, invalid]) {
    expect(row?.emotes).toEqual([])
    expect(row?.bits).toBeUndefined()
  }
})

test('a deletion wins over stale duplicates in either order without hiding other messages', () => {
  const removed = { id: sample.id, deletedAt: sample.sentAt }
  const kept = { ...sample, id: 'line-2' }
  expect(twitchHistory([sample, removed, kept], '1')).toEqual(twitchHistory([kept], '1'))
  expect(twitchHistory([removed, sample, kept], '1')).toEqual(twitchHistory([kept], '1'))
})

test('malformed or removed rows cannot reappear and incomplete optional fields fall back to plain text', () => {
  expect(twitchHistory(null, '1')).toEqual([])
  expect(twitchHistory({}, '1')).toEqual([])
  for (const row of [
    null, {}, { ...sample, id: '../a' }, { ...sample, deletedAt: sample.sentAt },
    { ...sample, sender: null }, { ...sample, sender: { login: 'invalid login' } },
    { ...sample, content: { text: ' '.repeat(10) } }, { ...sample, content: { text: 'x'.repeat(1201) } },
    { ...sample, content: { text: 'two\nlines' } },
  ]) expect(twitchHistory([row], '1')).toEqual([])
  const [plain] = twitchHistory([{ ...sample, sender: { login: 'River' }, senderChatColor: 'red', sentAt: 'bad' }], '1')
  expect(plain).toMatchObject({ login: 'river', displayName: 'river', userId: '', color: '', text: 'Hello world' })
  expect(plain?.sentAt).toBeUndefined()
})

test('keep only the newest 25 distinct messages in chronological order', () => {
  const rows = Array.from({ length: 32 }, (_, index) => ({
    ...sample, id: 'm' + index, sentAt: new Date(Date.parse(sample.sentAt) + index * 1000).toISOString(),
  }))
  const earlier = twitchHistory([rows[31], ...rows.toReversed()], '1')
  expect(earlier.map(message => message.id)).toEqual(rows.slice(-25).map(message => message.id))
})
