import { expect, test } from 'vite-plus/test'
import { programClock } from '../../../src/player/program'
import { chatTimestamp, reactionPosition, reactions, rowsAt } from '../../../src/chat/timing'
import { updateRows, type Row } from '../../../src/chat/history'

const epoch = Date.UTC(2026, 0, 1)
const row = (id: number, time?: number): Row => ({
  id: String(id), login: 'rain', userId: '1', displayName: 'Rain', text: 'Hi', color: '', first: false, emotes: [],
  sentAt: time == null ? undefined : epoch + time,
})

test('a seek rounded down to media microseconds keeps the clicked reaction without revealing the next millisecond', () => {
  const seconds = epoch / 1000 + 4.166666 - 2 / 12
  const stamp = chatTimestamp(seconds)
  expect(stamp).toBe(epoch + 4000)
  expect(rowsAt([row(1, 4000), row(2, 4001)], stamp)).toEqual([row(1, 4000)])
  expect(chatTimestamp(seconds - 0.00001)).toBe(epoch + 3999)
  expect(chatTimestamp(NaN)).toBeUndefined()
  expect(chatTimestamp()).toBeUndefined()
})

test('a held chat respects incoming moderation and the playhead, and stays in a busy room', () => {
  const early = row(1, 1000)
  const now = row(2, 2000)
  const next = row(3, 2001)
  const undated = row(4)
  const rows = [early, now, next, undated]
  const at = rowsAt(rows, epoch + 2000)
  expect(at).toEqual([early, now])
  expect(rowsAt(rows)).toEqual(rows)
  const held = new Set(at.map(item => item.id))
  const changed = updateRows(rows, { type: 'delete', id: '1' }, false)
  expect(rowsAt(changed, undefined, held)).toEqual([{ ...early, text: '', removed: true }, now])
  expect(rowsAt(changed, epoch + 1500, held)).toHaveLength(1)
  let full = changed
  for (let i = 5; i < 305; i++) full = updateRows(full, { type: 'message', message: row(i, 3000 + i) }, false, undefined, now.sentAt)
  expect(rowsAt(full, undefined, held)).toEqual(rowsAt(changed, undefined, held))
  full = updateRows(full, { type: 'message', message: row(305, 4000) }, false)
  expect(rowsAt(full, undefined, held)).toEqual([])
  expect(rowsAt(full)).toHaveLength(300)
})

test('reaction timestamps reject gaps, stale ranges, missing dates and clamps to the live point', () => {
  const segments = [
    { start: 10, end: 12, programDateTime: epoch },
    { start: 12, end: 14, programDateTime: epoch + 2000, gap: true },
    { start: 14, end: 16, programDateTime: epoch + 30000 },
    { start: 16, end: 18, programDateTime: epoch + 32000 },
  ]
  const range = { start: 10, end: 16.5 }
  const stream = { live: true, window: () => range, program: programClock(() => segments, () => range) }
  expect(reactionPosition(stream, range, epoch + 1234)).toBeCloseTo(11.234)
  expect(reactionPosition(stream, range, epoch + 31000)).toBe(15)
  expect(reactionPosition(stream, range, epoch + 32500)).toBe(16.5)
  expect(reactionPosition({ ...stream, live: false }, range, epoch + 31000)).toBeUndefined()
  expect(reactionPosition({ ...stream, program: undefined }, range, epoch + 31000)).toBeUndefined()
  for (const stamp of [undefined, NaN, epoch - 1, epoch + 2000, epoch + 5200, epoch + 32501, epoch + 36000]) {
    expect(reactionPosition(stream, range, stamp)).toBeUndefined()
  }
  range.start = 14
  expect(reactionPosition(stream, range, epoch + 1234)).toBeUndefined()
})

test('catch-up keeps only playable reaction counts and times from the busiest intervals', () => {
  const rows = [row(0), row(1, 1100), row(2, 6100), row(3, 5700), row(4, 13000),
    row(5, 15000), row(6, 15100), row(7, 24000), { ...row(8, 700), removed: true }]
  expect(reactions(rows, stamp => stamp < epoch + 18000 ? (stamp - epoch) / 1000 : undefined)).toEqual([
    { sentAt: epoch + 5700, position: 5.7, count: 2 },
    { sentAt: epoch + 13000, position: 13, count: 1 },
    { sentAt: epoch + 15000, position: 15, count: 2 },
  ])
})
