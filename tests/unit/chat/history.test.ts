import { expect, test } from 'vitest'
import { updateRows } from '../../../src/chat/history'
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
