import { expect, test } from 'vitest'
import { prependHistory, updateRows } from '../../../src/chat/history'
import type { Row } from '../../../src/chat/history'

const row = (id: string): Row => ({ id, userId: id, login: id, color: '', displayName: id, first: false,
  text: 'Hello', emotes: [{ id: '42', start: 0, end: 5 }] })

test('single, viewer and full clears honor the opt-in and erase disabled text', () => {
  const rows = [row('1'), row('2')]
  const kept = updateRows(rows, { type: 'delete', id: '2' }, true)
  expect(kept[1]).toMatchObject({ text: 'Hello', removed: true })
  const cleared = updateRows(kept, { type: 'clear', userId: '1' }, false)
  expect(cleared[0]).toMatchObject({ text: '', emotes: [], removed: true })
  expect(cleared[1]?.text).toBe('Hello')
  expect(updateRows(cleared, { type: 'clear' }, false).map(r => r.text)).toEqual(['', ''])
})

test('only the last 300 rows stay in a busy room', () => {
  let rows: Row[] = []
  for (let i = 0; i < 320; i++) rows = updateRows(rows, { type: 'message', message: row(String(i)) }, false)
  expect(rows).toHaveLength(300)
  expect(rows[0]?.id).toBe('20')
})

test('clearing one viewer uses login for untagged rows and preserves other viewers with a matching name', () => {
  const rows = [row('1'), { ...row('2'), login: '1', userId: '' }, { ...row('3'), login: '1' }, row('4')]
  const clear = { type: 'clear', userId: '1', login: '1' } as const
  expect(updateRows(rows, clear, false).map(r => r.text)).toEqual(['', '', 'Hello', 'Hello'])
  expect(updateRows(rows, { type: 'clear', userId: '1' }, false).map(r => r.text)).toEqual(['', 'Hello', 'Hello', 'Hello'])
})

test('history fills the remaining room without evicting live messages, even with duplicate identifiers', () => {
  const live = Array.from({ length: 299 }, (_, i) => row(String(i)))
  const recent = prependHistory(live, [row('older'), row('old'), row('old'), row('0')], [])
  expect(recent).toHaveLength(300)
  expect(recent[0]).toMatchObject({ id: 'old', earlier: true })
  expect(recent.slice(1)).toEqual(live)
})

test('a known live deletion leaves previous messages by the same author in place', () => {
  const messages = [{ ...row('twitch:1'), login: 'cloud' }, { ...row('new'), login: 'cloud' }]
  const changed = updateRows(messages, { type: 'delete', id: 'new', login: 'cloud' }, false)
  expect(changed[0]).toEqual(messages[0])
  expect(changed[1]).toMatchObject({ removed: true, text: '' })
  expect(prependHistory([], messages, [{ type: 'clear' }])).toEqual([])
})
