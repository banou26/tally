import type { Row } from '../../../src/chat/history'

import { expect, it } from 'vitest'

import {
  isBotMessage, isGroupedContinuation, matchesSearch, parseSearchCommand, parseUserList, primaryRole, splitSpoilers,
  threadMessages, toggleUserInList,
} from '../../../src/chat/filters'

const row = (partial: Partial<Row> & Pick<Row, 'id' | 'text'>): Row => ({
  login: 'viewer',
  userId: '1',
  displayName: 'Viewer',
  color: '',
  first: false,
  emotes: [],
  ...partial,
})

it('splits ||spoiler|| spans and preserves shifted native Twitch emote positions', () => {
  expect(splitSpoilers('', [])).toEqual([])
  expect(splitSpoilers('plain text', [])).toEqual([{ text: 'plain text', spoiler: false, emotes: [] }])
  expect(splitSpoilers('unclosed ||text here', [])).toEqual([{ text: 'unclosed ||text here', spoiler: false, emotes: [] }])
  expect(splitSpoilers('empty |||| ignored', [])).toEqual([{ text: 'empty |||| ignored', spoiler: false, emotes: [] }])

  const msg = 'Hi Kappa ||bye Kappa world|| and 🎉 Kappa'
  // Positions in msg: Kappa@3..8, inside spoiler Kappa@15..20 -> shifted by 11 -> 4..9, final Kappa@36..41 -> shifted by 28 -> 8..13
  const segments = splitSpoilers(msg, [
    { id: '25', start: 3, end: 8 },
    { id: '25', start: 15, end: 20 },
    { id: '25', start: 36, end: 41 },
  ])
  expect(segments).toEqual([
    { text: 'Hi Kappa ', spoiler: false, emotes: [{ id: '25', start: 3, end: 8 }] },
    { text: 'bye Kappa world', spoiler: true, emotes: [{ id: '25', start: 4, end: 9 }] },
    { text: ' and 🎉 Kappa', spoiler: false, emotes: [{ id: '25', start: 8, end: 13 }] },
  ])
  for (const segment of segments) {
    for (const span of segment.emotes) expect(segment.text.slice(span.start, span.end)).toBe('Kappa')
  }
})

it('parses /search commands without confusing partial words or normal chat', () => {
  expect(parseSearchCommand('/search')).toEqual({ matched: true, query: '' })
  expect(parseSearchCommand('  /SEARCH   from:alice boss  ')).toEqual({ matched: true, query: 'from:alice boss' })
  expect(parseSearchCommand('/searchfoo')).toEqual({ matched: false })
  expect(parseSearchCommand('hello /search')).toEqual({ matched: false })
})

it('matches search queries by text, author, from:login, and notice text', () => {
  const normal = row({ id: '1', login: 'alice', displayName: 'Alice_TV', text: 'Boss fight next!' })
  const notice = row({
    id: '2', login: 'bob', displayName: 'Bob', text: 'Congrats',
    notice: { kind: 'raid', msgId: 'raid', systemMessage: '50 raiders from Bob have joined!' },
  })
  expect(matchesSearch(normal, '')).toBe(true)
  expect(matchesSearch(normal, 'boss')).toBe(true)
  expect(matchesSearch(normal, 'from:@Alice fight')).toBe(true)
  expect(matchesSearch(normal, 'from:alice_tv')).toBe(false)
  expect(matchesSearch(notice, 'raiders bob')).toBe(true)
  expect(matchesSearch(notice, 'from:alice')).toBe(false)
})

it('extracts conversation threads chronologically and guards against cycles and removals', () => {
  const rows: Row[] = [
    row({ id: 'a', text: 'Root topic' }),
    row({ id: 'u', text: 'Unrelated' }),
    row({ id: 'b', text: 'Reply one', replyTo: 'a' }),
    row({ id: 'c', text: 'Sibling branch', replyTo: 'a' }),
    row({ id: 'd', text: 'Deep reply', replyTo: 'b' }),
    row({ id: 'r', text: 'Deleted reply', replyTo: 'b', removed: true }),
    row({ id: 'x', text: 'Cycle A', replyTo: 'y' }),
    row({ id: 'y', text: 'Cycle B', replyTo: 'x' }),
  ]
  expect(threadMessages(rows, 'd').map(r => r.id)).toEqual(['a', 'b', 'c', 'd'])
  expect(threadMessages(rows, 'a').map(r => r.id)).toEqual(['a', 'b', 'c', 'd'])
  expect(threadMessages(rows, 'missing')).toEqual([])
  expect(threadMessages(rows, 'y').map(r => r.id)).toEqual(['y'])
})

it('identifies known bots, badge precedence, tracked user lists, and grouped continuations', () => {
  expect(isBotMessage(row({ id: '1', login: 'nightbot', text: '!uptime' }))).toBe(true)
  expect(isBotMessage(row({ id: '2', login: 'custom', text: 'hi', badges: [{ set: 'bot-badge', version: '1' }] }))).toBe(true)
  expect(isBotMessage(row({ id: '3', login: 'nightbot', text: 'hi', badges: [{ set: 'broadcaster', version: '1' }] }))).toBe(false)

  expect(primaryRole([{ set: 'subscriber', version: '6' }, { set: 'moderator', version: '1' }])).toBe('moderator')
  expect(primaryRole([{ set: 'founder', version: '0' }])).toBe('subscriber')
  expect(primaryRole([{ set: 'vip', version: '1' }, { set: 'broadcaster', version: '1' }])).toBe('broadcaster')
  expect(primaryRole([{ set: 'premium', version: '1' }])).toBeUndefined()

  expect([...parseUserList('@Alice, bob, alice, ')]).toEqual(['alice', 'bob'])
  expect(toggleUserInList('alice, bob', '@Carol')).toBe('alice, bob, carol')
  expect(toggleUserInList('alice, bob', 'ALICE')).toBe('bob')

  const base = row({ id: '1', login: 'alice', text: 'hi', sentAt: 1_000_000 })
  expect(isGroupedContinuation(base, row({ id: '2', login: 'alice', text: 'again', sentAt: 1_050_000 }))).toBe(true)
  expect(isGroupedContinuation(base, row({ id: '3', login: 'alice', text: 'late', sentAt: 1_200_000 }))).toBe(false)
  expect(isGroupedContinuation(base, row({ id: '4', login: 'alice', text: 'reply', replyTo: '1', sentAt: 1_010_000 }))).toBe(false)
  expect(isGroupedContinuation(base, row({ id: '5', login: 'alice', text: 'cheer', bits: 50, sentAt: 1_010_000 }))).toBe(false)
  expect(isGroupedContinuation(base, row({
    id: '6', login: 'alice', text: 'sub', sentAt: 1_010_000,
    notice: { kind: 'sub', msgId: 'sub', systemMessage: 'Alice subbed' },
  }))).toBe(false)
})
