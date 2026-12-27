import { expect, it } from 'vitest'
import type { LibraryEntry } from '../../src/collection'
import { monthDays, recordingDays } from '../../src/recording-timeline'

const time = new Date(2026, 11, 21, 0, 30).getTime()

it('matches Monday columns, local midnight, leap years and whole months across clock changes', () => {
  const leap = monthDays('2024-02-29')
  expect(leap.offset).toBe(3)
  expect(leap.dates).toHaveLength(29)
  expect(leap.dates.at(-1)?.key).toBe('2024-02-29')
  expect(monthDays('2025-02-01').dates).toHaveLength(28)
  expect(monthDays('2026-03-01').offset).toBe(6)
  expect(monthDays('2026-06-01').offset).toBe(0)
  for (const month of ['2026-03', '2011-12']) {
    const grid = monthDays(month + '-31')
    expect(grid.dates.map(({ key }) => key)).toEqual(Array.from({ length: 31 }, (_, i) =>
      month + '-' + String(i + 1).padStart(2, '0')))
    expect(grid.dates.every(({ date, key }) => date.toISOString().slice(0, 10) === key)).toBe(true)
  }
})

const on = (day: number, hour = 12) => new Date(2026, 11, day, hour).toISOString()
const item = (id: string, date?: string): LibraryEntry => ({
  target: { kind: 'video', id, seconds: 2 }, thumbnail: '', title: 'Café ' + id, channel: 'studio', game: 'Art', date,
})
const criteria = { from: '', to: '', oldest: false, query: '' }
const ids = (days: ReturnType<typeof recordingDays>) => days.map(day => day.entries.map(entry => entry.target.id))

it('groups by the viewer’s own days, turns them around for the oldest first and keeps unknown dates last', () => {
  const rows = [item('1'), item('2', on(20, 23)), item('3', on(21)), item('4', on(21)), item('5', on(20, 0)), item('6', 'LIVE'), item('7', on(2))]
  const days = recordingDays(rows, time, criteria)
  expect(days.map(day => day.day)).toEqual(['2026-12-21', '2026-12-20', '2026-12-02', ''])
  expect(days.map(day => day.label)).toEqual(['Today', 'Yesterday', new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(2026, 11, 2)), 'Date unavailable'])
  // Twitch lists the newest first, and its cards of one day all have the same date.
  expect(ids(days)).toEqual([['3', '4'], ['2', '5'], ['7'], ['1', '6']])
  expect(ids(recordingDays(rows, time, { ...criteria, oldest: true }))).toEqual([['7'], ['5', '2'], ['4', '3'], ['1', '6']])
  expect(rows.map(row => row.target.id)).toEqual(['1', '2', '3', '4', '5', '6', '7'])
})

it('applies inclusive local date ranges and a multi-term filter to the currently loaded cards', () => {
  const rows = [item('1', on(20)), item('2', on(17)), item('3'), item('4', on(21))]
  const days = recordingDays(rows, time, { ...criteria, from: '2026-12-17', to: '2026-12-20', query: 'STUDIO cafe art' })
  expect(days.map(d => d.day)).toEqual(['2026-12-20', '2026-12-17'])
  expect(recordingDays(rows, time, { ...criteria, to: '2026-12-16' })).toEqual([])
  expect(recordingDays(rows, time, { ...criteria, query: 'unlisted' })).toEqual([])
})
