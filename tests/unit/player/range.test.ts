import { expect, it } from 'vite-plus/test'
import { bufferedWindow, rangeAt, rangeBytes, rangeDraft, readRange, recordingBounds, resizeRange, zoomRange } from '../../../src/player/range'

const spans = (...values: [number, number][]): TimeRanges => ({
  length: values.length, start: i => values[i]![0], end: i => values[i]![1],
})
const video = {
  currentTime: 83.6, readyState: 4, duration: Infinity, error: null, ended: false, seeking: false,
  buffered: spans([2, 44], [73.2, 90.8]), seekable: spans([40, 94]),
}

it('only offers contiguous buffered seconds in the current seekable live window', () => {
  const stream = { live: true, window: () => ({ start: 55, end: 87.5 }) }
  expect(bufferedWindow(video, stream)).toEqual({ start: 74, end: 87 })
  expect(bufferedWindow(video, { ...stream, window: () => ({ start: 75.2, end: 93 }) })).toEqual({ start: 76, end: 90 })
  expect(bufferedWindow(video, { ...stream, live: false })).toBeUndefined()
  expect(bufferedWindow({ ...video, currentTime: 68 }, stream)).toBeUndefined()
  expect(bufferedWindow({ ...video, seekable: spans([85, 90]) }, stream)).toBeUndefined()
})

it('places new selections near the playhead, retaining the whole last fractional segment', () => {
  const bounds = recordingBounds(109.125)
  expect(rangeAt(bounds)).toEqual({ start: 0, end: 110 })
  expect(rangeAt(bounds, 5)).toEqual({ start: 0, end: 30 })
  expect(rangeAt(bounds, 93.5)).toEqual({ start: 63, end: 93 })
  expect(rangeAt({ start: 74, end: 87 }, 80)).toEqual({ start: 74, end: 87 })
  expect(resizeRange(bounds, 35, 60)).toEqual({ start: 35, end: 95 })
  expect(resizeRange(bounds, 77, 60)).toEqual({ start: 50, end: 110 })
})

it('keeps the filmstrip zoom on the selection at both ends of a long recording', () => {
  const bounds = recordingBounds(5220)
  expect(zoomRange(bounds, { start: 2255, end: 2285 })).toEqual({ start: 2215, end: 2325 })
  expect(zoomRange(bounds, { start: 0, end: 60 })).toEqual({ start: 0, end: 150 })
  expect(zoomRange(bounds, { start: 5160, end: 5220 })).toEqual({ start: 5070, end: 5220 })
  expect(zoomRange(bounds, bounds)).toEqual(bounds)
})

it('never expands an invalid, partial or expired selection to a valid download', () => {
  const bounds = { start: 60, end: 4800 }
  const range = { start: 65, end: 3700 }
  expect(readRange(rangeDraft(range), bounds)).toEqual({ cut: range })
  for (const [start, end] of [['0:59', '1:30'], ['1:', '2:00'], ['2:00', '2:00'], ['90', '89'], ['70', '4801']] as const) {
    const read = readRange({ start, end }, bounds)
    expect(read.cut).toBeUndefined()
    expect(read.error).toBeTruthy()
  }
})

it('uses the actual rendition bitrate and never presents a guess for a missing size', () => {
  expect(rangeBytes(30, 6_000_000)).toBe(22_500_000)
  expect(rangeBytes(30, 3_000_000)).toBe(11_250_000)
  for (const rate of [0, -3, undefined, Infinity, NaN]) expect(rangeBytes(30, rate)).toBeUndefined()
})
