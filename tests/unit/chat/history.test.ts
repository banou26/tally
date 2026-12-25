import { expect, test } from 'vitest'
import { prependHistory, rowStripes, updateRows } from '../../../src/chat/history'
import type { Row } from '../../../src/chat/history'
import { messageGroups } from '../../../src/chat/filters'

const row = (id: string): Row => ({ id, userId: id, login: id, color: '', displayName: id, first: false,
  text: 'Hello', emotes: [{ id: '42', start: 0, end: 5 }] })

test('stripes stay with retained message IDs as the window grows, shrinks or changes rooms', () => {
  const stripes = (ids: string, previous?: Map<string, boolean>) => rowStripes([...ids].map(row), previous)
  const first = stripes('abc')
  expect([...first.values()]).toEqual([false, true, false])
  const rollover = stripes('bcd', first)
  expect([...rollover]).toEqual([['b', true], ['c', false], ['d', true]])
  expect([...stripes('abcd', rollover).values()]).toEqual([false, true, false, true])
  expect([...stripes('xyzabc', first).values()]).toEqual([true, false, true, false, true, false])
  expect([...stripes('ace', first).values()]).toEqual([false, false, true])
  expect([...stripes('xy', rollover).values()]).toEqual([false, true])
  expect(stripes('', first).size).toBe(0)
})

test('each joined author counts once across prepends, evictions, read marks and reverse display', () => {
  const rows = [...'abcde'].map((id, i) => ({ ...row(id), login: i < 3 ? 'sky' : id, userId: i < 3 ? '1' : id }))
  const colors = (list: Row[], old?: Map<string, boolean>, mark?: string) =>
    rowStripes(list, old, messageGroups(list.toReversed(), true, mark))
  const first = colors(rows.slice(1))
  expect([...first.values()]).toEqual([false, false, true, false])
  expect([...colors(rows, first).values()]).toEqual([false, false, false, true, false])
  expect([...colors(rows.slice(2), first).values()]).toEqual([false, true, false])
  expect([...colors(rows, first, 'a').values()]).toEqual([true, false, false, true, false])
})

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

test('a chat that stands at an earlier moment keeps its rows, those that come next and the last ones of the room', () => {
  const at = (id: number): Row => ({ ...row(String(id)), sentAt: id })
  const say = (rows: Row[], from: number, to: number, moment?: number) => {
    for (let id = from; id < to; id++) rows = updateRows(rows, { type: 'message', message: at(id) }, false, undefined, moment)
    return rows
  }
  const ends = (rows: Row[]) => [rows[0]?.id, rows.at(-1)?.id]
  const rows = say(say([], 0, 400), 400, 1000, 399)
  expect(ends(rows)).toEqual(['100', '999'])
  const long = say(rows, 1000, 5000, 399)
  expect(ends(long)).toEqual(['100', '4999'])
  expect(long).toHaveLength(3300)
  expect([long[2999]?.id, long[3000]?.id]).toEqual(['3099', '4700'])
  // The picture moves on, and the rows it left behind go.
  expect(ends(say(rows, 1000, 1001, 600))).toEqual(['301', '1000'])
  expect(ends(prependHistory(rows, [], [], undefined, 399))).toEqual(['100', '999'])
  expect(ends(say(rows, 1000, 1001))).toEqual(['701', '1000'])
  // Before the first row that is known.
  expect(ends(say([], 10, 20, 5))).toEqual(['10', '19'])
})

test('messages for the viewer are kept after they left a busy room, the last 50 of them', () => {
  const mine = (item: Row) => !item.removed && item.text === 'For you'
  const say = (rows: Row[], from: number, count: number, text: string, viewer = mine) => Array.from({ length: count }, (_, i) => String(from + i))
    .reduce((old, id) => updateRows(old, { type: 'message', message: { ...row(id), text } }, false, viewer), rows)
  const kept = (rows: Row[]) => rows.filter(item => item.kept).map(item => item.id)
  let rows = say([], 0, 3, 'For you')
  rows = say(rows, 100, 299, 'For all')
  expect(kept(rows)).toEqual(['0', '1'])
  expect(rows).toHaveLength(302)
  // Only a new row is drawn, so the kept ones have to stay the same objects.
  expect(say(rows, 399, 1, 'For all')[0]).toBe(rows[0])
  rows = updateRows(rows, { type: 'delete', id: '1' }, false)
  expect(rows.filter(mine).map(item => item.id)).toEqual(['0', '2'])
  // A new snapshot goes before the live rows. While the account is read again, nobody is known for a moment.
  rows = prependHistory(rows, [{ ...row('early'), text: 'For you' }, row('early too')], [], mine)
  rows = say(rows, 400, 1, 'For all')
  rows = say(rows, 401, 1, 'For all', () => false)
  expect(rows.filter(mine).map(item => item.id)).toEqual(['early', '0', '2'])
  rows = say(rows, 500, 60, 'For you')
  rows = say(rows, 600, 300, 'For all')
  expect(kept(rows)).toEqual(Array.from({ length: 50 }, (_, i) => String(510 + i)))
  expect(rows).toHaveLength(350)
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

test('either arrival order preserves shared origin and exactly one live message with its IRC details', () => {
  for (const viaHistory of [true, false]) {
    const earlier = { ...row('a'), text: 'Earlier', ...(viaHistory && { shared: true }) }
    const live = { ...row('a'), text: 'Live', bits: 5, ...(!viaHistory && { shared: true }) }
    const expected = [{ ...live, shared: true }]
    const historical = prependHistory([], [earlier], [])
    const merged = updateRows(historical, { type: 'message', message: live }, false)
    expect(merged).toEqual(expected)
    expect(prependHistory([live], [earlier], [])).toEqual(expected)
    expect(prependHistory(merged, [], [])).toEqual(expected)
    expect(historical[0]?.text).toBe('Earlier')
  }
})

test('a deleted history row cannot be restored by its live copy or a later snapshot', () => {
  const earlier = prependHistory([], [row('a')], [])
  for (const change of [{ type: 'delete', id: 'a' }, { type: 'clear', userId: 'a' }, { type: 'clear' }] as const) {
    for (const restore of [false, true]) {
      const removed = updateRows(earlier, change, restore)
      const rows = updateRows(removed, { type: 'message', message: { ...row('a'), text: 'Stale' } }, restore)
      expect(rows).toEqual(removed)
      expect(prependHistory(rows, [row('a')], [change]).some(item => !item.removed)).toBe(false)
    }
  }
})
