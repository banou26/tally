import { expect, it } from 'vite-plus/test'
import { bufferLimits, liveHistory, shareBuffer } from '../../../src/player/history'
import { programClock } from '../../../src/player/program'

const ranges = (...spans: [number, number][]): TimeRanges => ({
  length: spans.length, start: i => spans[i]![0], end: i => spans[i]![1],
})
const utc = Date.UTC(2026, 11, 13)
const media = { currentTime: 32, buffered: ranges([2, 50]), seekable: ranges([0, 51]) }
const current = { start: 30, end: 42 }
const list = (start: number, count = 12) => Array.from({ length: count }, (_, i) => {
  const sn = start + i
  return { sn, start: sn * 2, end: sn * 2 + 2, cc: 0, programDateTime: utc + 2000 * sn, url: 'not retained' }
})

it('extends a sliding playlist only over playable, remembered samples and keeps no fragment URLs', () => {
  const history = liveHistory()
  history.update(list(0))
  history.update(list(8))
  history.update(list(15))
  expect(history.extend(media, current)).toEqual({ start: 2, end: 42 })
  expect(history.extend({ ...media, seekable: ranges([15, 52]) }, current)).toEqual({ start: 15, end: 42 })
  expect(history.extend({ ...media, buffered: ranges([2, 28], [31, 50]) }, current)).toEqual(current)
  expect(history.extend({ ...media, currentTime: 10, buffered: ranges([2, 28], [31, 50]) }, current)).toEqual(current)
  expect(history.extend({ ...media, currentTime: 10, seekable: ranges([2, 28], [31, 50]) }, current)).toEqual(current)
  expect(history.extend({ ...media, currentTime: 10 }, current)).toEqual({ start: 2, end: 42 })
  expect(history.retired).toHaveLength(15)
  expect(JSON.stringify(history.retired)).not.toContain('url')
  history.update(list(15))
  expect(history.retired).toHaveLength(15)
  history.update([])
  expect(history.extend(media, current)).toEqual(current)
})

it('keeps the last gap boundary when the tag rolls away and drops history on missing segments or clock changes', () => {
  const history = liveHistory()
  history.update(list(0).map(f => ({ ...f, gap: f.sn === 4 })))
  history.update(list(5))
  history.update(list(15))
  expect(history.extend(media, current).start).toBe(10)
  for (const part of [list(16), list(12).map(f => ({ ...f, cc: 1 })),
    list(12).map(f => ({ ...f, programDateTime: f.programDateTime + 3000 })),
    list(12).map(f => ({ ...f, start: f.start + 1, end: f.end + 1 }))]) {
    history.update(list(0))
    history.update(part)
    expect(history.retired).toHaveLength(0)
  }
})

it('caps extra history at one minute and never shrinks a longer upstream playlist', () => {
  const history = liveHistory()
  for (let i = 0; i <= 200; i += 5) history.update(list(i))
  const v = { currentTime: 410, buffered: ranges([0, 422]), seekable: ranges([0, 424]) }
  expect(history.retired).toHaveLength(30)
  expect(history.extend(v, { start: 400, end: 416 })).toEqual({ start: 356, end: 416 })
  expect(history.extend(v, { start: 400, end: 495 })).toEqual({ start: 400, end: 495 })
  expect(history.extend(v, { start: 450, end: 445 })).toEqual({ start: 450, end: 445 })
})

it('a new continuity counter needs a matching broadcast timestamp and consecutive, buffered media', () => {
  const next = list(12).map((item, index) => ({
    ...item, cc: 1, programDateTime: item.programDateTime + 40,
    rawProgramDateTime: index === 0 ? new Date(item.programDateTime + 40).toISOString() : null,
  }))
  const history = liveHistory()
  const before = list(0)
  history.update(before)
  history.update([...before.slice(6), ...next.slice(0, 6)])
  history.update(next)
  expect(history.extend(media, { start: 24, end: 42 }).start).toBe(2)
  const buffered = (hole: number) => ({ ...media, buffered: ranges([2, 24 - hole], [24, 50]) })
  expect(history.extend(buffered(.4), { start: 24, end: 42 }).start).toBe(2)
  expect(history.extend(buffered(.6), { start: 24, end: 42 }).start).toBe(24)
  for (const altered of [next.map(s => ({ ...s, programDateTime: s.programDateTime + 3000 })),
    next.map(s => ({ ...s, cc: 4 })), next.map(s => ({ ...s, rawProgramDateTime: null })),
    next.slice(1), next.map((s, i) => ({ ...s, gap: i === 0 }))]) {
    history.update(before)
    history.update(altered)
    expect(history.retired).toHaveLength(0)
  }
})

it('uses an older timestamp for Watch Together only while both timing and playable data exist', () => {
  const history = liveHistory()
  history.update(list(4))
  history.update(list(15))
  const player = { ...media }
  const link = programClock(() => [...history.retired, ...list(15)], () => history.extend(player, current))
  expect(link.broadcast(10.4)).toBeCloseTo(utc / 1000 + 10.4)
  expect(link.local(utc / 1000 + 10.4)).toBeCloseTo(10.4)
  expect(link.broadcast(7.9)).toBeUndefined()
  player.buffered = ranges([12, 50])
  expect(link.broadcast(10.4)).toBeUndefined()
  expect(link.local(utc / 1000 + 10.4)).toBeUndefined()
})

it('shifts a fixed-length buffer ahead while rewound and honors reductions by the media engine', () => {
  const config = { ...bufferLimits }
  const adjust = shareBuffer(config)
  for (const lag of [20, 41.1, 40, 60, 80, -1, 0]) {
    adjust(lag)
    expect(config.backBufferLength + config.maxBufferLength).toBe(78)
    expect(config.backBufferLength + config.maxMaxBufferLength).toBe(92)
    expect(config.backBufferLength).toBeGreaterThanOrEqual(0)
  }
  expect(config).toEqual(bufferLimits)
  adjust(40)
  expect(config).toEqual({ backBufferLength: 20, maxBufferLength: 58, maxMaxBufferLength: 72 })
  config.maxMaxBufferLength = 25
  adjust(50)
  expect(config.maxMaxBufferLength).toBe(25)
  expect(config.maxBufferLength).toBe(25)
  adjust(0)
  adjust(NaN)
  expect(config).toEqual({ ...bufferLimits, maxMaxBufferLength: 25 })
})
