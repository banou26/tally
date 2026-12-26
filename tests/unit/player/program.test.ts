import { expect, it } from 'vite-plus/test'
import { programClock } from '../../../src/player/program'

const utc = Date.UTC(2026, 11, 13) / 1000
const parts = [
  { start: 10, end: 12, programDateTime: utc * 1000 },
  { start: 12, end: 14, programDateTime: (utc + 2) * 1000, gap: true },
  { start: 14, end: 16, programDateTime: (utc + 30) * 1000 },
  { start: 16, end: 18, programDateTime: (utc + 32) * 1000 },
  { start: 18, end: 20, programDateTime: null },
]

it('uses the segment that contains the actual broadcast timestamp without crossing gaps or discontinuities', () => {
  const clock = programClock(() => parts, () => ({ start: 10, end: 20 }))
  expect(clock.broadcast(11.25)).toBe(utc + 1.25)
  expect(clock.local(utc + 30.75)).toBe(14.75)
  expect(clock.broadcast(16)).toBe(utc + 32)
  for (const position of [8, 12, 13.5, 19, 20, NaN]) expect(clock.broadcast(position)).toBeUndefined()
  for (const time of [utc - 1, utc + 2, utc + 20, utc + 34, Infinity, NaN]) expect(clock.local(time)).toBeUndefined()
})

it('follows a shared moment near live as far as this viewer’s own sync point permits', () => {
  let start = 14
  let live = 16
  const clock = programClock(() => parts, () => ({ start, end: 16.5 }), () => live)
  expect(clock.local(utc + 33)).toBe(16.5)
  expect(clock.local(utc + 34)).toBeUndefined()
  expect(clock.local(utc + 31)).toBe(15)
  // It goes on while the end of the window waits for the next playlist.
  live = 17.25
  expect(clock.local(utc + 33)).toBe(17)
  expect(clock.local(utc + 33.5)).toBe(17.25)
  start = 16
  expect(clock.local(utc + 31)).toBeUndefined()
  expect(clock.broadcast(15)).toBeUndefined()
  expect(programClock(() => parts, () => undefined).local(utc + 33)).toBeUndefined()
})
