import { expect, it } from 'vitest'
import type { LibraryEntry } from '../../src/collection'
import { recordingDays, recordingTime } from '../../src/recording-timeline'

const time = new Date(2026, 11, 21, 0, 30).getTime()
const item = (id: string, date?: string): LibraryEntry => ({
  target: { kind: 'video', id, seconds: 2 }, thumbnail: '', title: 'Café ' + id, channel: 'studio', game: 'Art', date,
})
const criteria = { from: '', to: '', oldest: false, query: '' }

it('uses elapsed hours but calendar days for localized Twitch labels', () => {
  const yesterday = new Date(2026, 11, 20, 0, 30).getTime()
  for (const label of ['yesterday', '1 day ago', 'il y a un jour', 'hier', '1日前', '昨日']) {
    expect(recordingTime(label, time)).toEqual({ time: yesterday, estimated: true })
  }
  expect(recordingTime('avant-hier', time)?.time).toBe(new Date(2026, 11, 19, 0, 30).getTime())
  expect(recordingTime('il y a 2 heures', time)?.time).toBe(time - 7200_000)
  expect(recordingTime('il y a 3 minutes', time)?.time).toBe(time - 180_000)
  expect(recordingTime('1週間前', time)?.time).toBe(new Date(2026, 11, 14, 0, 30).getTime())
  expect(recordingTime('2026-12-19', time)).toEqual({ time: new Date(2026, 11, 19).getTime(), estimated: false })
  expect(recordingTime('2026-12-21T00:10:30+09:00', time)?.time).toBe(Date.parse('2026-12-20T15:10:30Z'))
})

it('keeps unknown dates last, preserves ties and never assigns a date based on views or playback duration', () => {
  for (const value of ['Dec', '2026-02-30', '2:21:26', '2.4K views', '2026-13-01', '', undefined]) {
    expect(recordingTime(value, time)).toBeUndefined()
  }
  const rows = [item('1'), item('2', '1 hour ago'), item('3', '2 minutes ago'), item('4', '2 minutes ago'), item('5', 'hier')]
  const days = recordingDays(rows, time, criteria)
  expect(days.map(d => d.label)).toEqual(['Today', 'Yesterday', 'Date unavailable'])
  expect(days.map(d => d.entries.map(entry => entry.target.id))).toEqual([['3', '4'], ['2', '5'], ['1']])
  const reversed = recordingDays(rows, time, { ...criteria, oldest: true })
  expect(reversed.map(d => d.entries.map(entry => entry.target.id))).toEqual([['5', '2'], ['3', '4'], ['1']])
  expect(rows.map(v => v.target.id)).toEqual(['1', '2', '3', '4', '5'])
})

it('applies inclusive local date ranges and a multi-term filter to the currently loaded cards', () => {
  const rows = [item('1', 'Yesterday'), item('2', '2026-12-17'), item('3'), item('4', '1 minute ago')]
  const days = recordingDays(rows, time, { ...criteria, from: '2026-12-17', to: '2026-12-20', query: 'STUDIO cafe art' })
  expect(days.map(d => d.day)).toEqual(['2026-12-20', '2026-12-17'])
  expect(days.map(d => d.estimated)).toEqual([true, false])
  expect(recordingDays(rows, time, { ...criteria, to: '2026-12-16' })).toEqual([])
  expect(recordingDays(rows, time, { ...criteria, query: 'unlisted' })).toEqual([])
})
