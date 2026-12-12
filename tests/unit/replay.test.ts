import { expect, it } from 'vite-plus/test'
import { replayTargets } from '../../src/replay'

const ranges = (...spans: [number, number][]): TimeRanges => ({
  length: spans.length,
  start: i => spans[i]![0],
  end: i => spans[i]![1],
})

const live = {
  duration: Infinity, currentTime: 51, ended: false, seeking: false, readyState: 4, error: null,
  buffered: ranges([22.04, 56]), seekable: ranges([0, 1073741824]),
}

it('ignores the placeholder live duration and returns inside the actual buffer', () => {
  expect(replayTargets(live)).toEqual({ back: 41, live: 53.5 })
  expect(replayTargets({ ...live, currentTime: 53 })).toEqual({ back: 43, live: undefined })
})

it('keeps a margin at the oldest sample and follows the moving buffer', () => {
  expect(replayTargets({ ...live, buffered: ranges([45.9, 56]) })?.back).toBeCloseTo(46)
  expect(replayTargets({ ...live, buffered: ranges([50.9, 56]) })?.back).toBeUndefined()
  expect(replayTargets({ ...live, buffered: ranges([52, 64]) })).toBeUndefined()
})

it('never crosses a discontinuity or seeks outside a more restrictive range', () => {
  expect(replayTargets({ ...live, buffered: ranges([10, 46], [49, 56]) })?.back).toBeCloseTo(49.1)
  expect(replayTargets({ ...live, seekable: ranges([48, 52]) })).toEqual({ back: 48.1, live: undefined })
  expect(replayTargets({ ...live, buffered: ranges([2, 49], [52, 60]) })).toBeUndefined()
  expect(replayTargets({ ...live, buffered: ranges([0, 58], [60, 80]) })?.live).toBeUndefined()
  expect(replayTargets({ ...live, seekable: ranges([0, 54], [55, 90]) })?.live).toBeUndefined()
})

it('leaves playback alone without a usable live range', () => {
  for (const changed of [
    { duration: 300 }, { duration: NaN }, { currentTime: NaN }, { ended: true }, { seeking: true },
    { error: {} as MediaError }, { readyState: 1 }, { buffered: ranges() }, { seekable: ranges() },
    { buffered: ranges([0, Infinity]) }, { buffered: ranges([0, NaN]) }, { seekable: ranges([55, 49]) },
  ]) {
    expect(replayTargets({ ...live, ...changed })).toBeUndefined()
  }
})

it('seeks inside the moving playlist without relying on a zero-based stream', () => {
  const stream = { ...live, currentTime: 105, buffered: ranges([104, 118]) }
  expect(replayTargets(stream, { start: 32, end: 160 })).toEqual({ back: 95, live: 160 })
  expect(replayTargets(stream, { start: 98, end: 106 })).toEqual({ back: 98.1, live: 106 })
  expect(replayTargets(stream, { start: 160, end: 130 })).toBeUndefined()
})
