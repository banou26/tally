import { expect, test } from 'vitest'
import { prependHistory, updateRows } from '../../../src/chat/history'
import { twitchHistory } from '../../../src/chat/recent'

const sample = {
  id: 'line-1', sentAt: '2026-01-02T12:00:00Z', deletedAt: null,
  sender: { id: '21', login: 'River', displayName: '川' },
  senderChatColor: '#1E90FF',
  content: { text: 'Hello world' },
}

test('earlier messages preserve real identifiers and match the live room for moderation', () => {
  const messages = twitchHistory([sample, { ...sample, id: 'line-2' }])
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
  ] }])
  expect(rows[0]?.badges).toEqual([
    { set: 'subscriber', version: '3', title: '3-Month Subscriber', url: badge.imageURL },
    { set: 'vip', version: '1' },
  ])
  const many = Array.from({ length: 8 }, (_, index) => ({ ...badge, setID: 'badge' + index }))
  expect(twitchHistory([{ ...sample, senderBadges: many }])[0]?.badges).toHaveLength(6)
})

test('native emotes use UTF-16 offsets and only intact fragments can supply styling or cheers', () => {
  const content = { text: '🌊 Kappa Cheer5', fragments: [
    { text: '🌊 ' }, { text: 'Kappa', content: { emoteID: '25' } },
    { text: ' ' }, { text: 'Cheer5', content: { bitsAmount: 5 } },
  ] }
  const [row, mismatch] = twitchHistory([
    { ...sample, content, parentMessage: { id: 'parent', deletedAt: null } },
    { ...sample, id: 'line-2', content: { ...content, text: 'different' }, parentMessage: { id: 'parent', deletedAt: sample.sentAt } },
  ])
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
  ])
  for (const row of [partial, invalid]) {
    expect(row?.emotes).toEqual([])
    expect(row?.bits).toBeUndefined()
  }
})

test('a deletion wins over stale duplicates in either order without hiding other messages', () => {
  const removed = { id: sample.id, deletedAt: sample.sentAt }
  const kept = { ...sample, id: 'line-2' }
  expect(twitchHistory([sample, removed, kept])).toEqual(twitchHistory([kept]))
  expect(twitchHistory([removed, sample, kept])).toEqual(twitchHistory([kept]))
})

test('malformed or removed rows cannot reappear and incomplete optional fields fall back to plain text', () => {
  expect(twitchHistory(null)).toEqual([])
  expect(twitchHistory({})).toEqual([])
  for (const row of [
    null, {}, { ...sample, id: '../a' }, { ...sample, deletedAt: sample.sentAt },
    { ...sample, sender: null }, { ...sample, sender: { login: 'invalid login' } },
    { ...sample, content: { text: ' '.repeat(10) } }, { ...sample, content: { text: 'x'.repeat(1201) } },
    { ...sample, content: { text: 'two\nlines' } },
  ]) expect(twitchHistory([row])).toEqual([])
  const [plain] = twitchHistory([{ ...sample, sender: { login: 'River' }, senderChatColor: 'red', sentAt: 'bad' }])
  expect(plain).toMatchObject({ login: 'river', displayName: 'river', userId: '', color: '', text: 'Hello world' })
  expect(plain?.sentAt).toBeUndefined()
})

test('keep only the newest 25 distinct messages in chronological order', () => {
  const rows = Array.from({ length: 32 }, (_, index) => ({
    ...sample, id: 'm' + index, sentAt: new Date(Date.parse(sample.sentAt) + index * 1000).toISOString(),
  }))
  const earlier = twitchHistory([rows[31], ...rows.toReversed()])
  expect(earlier.map(message => message.id)).toEqual(rows.slice(-25).map(message => message.id))
})
