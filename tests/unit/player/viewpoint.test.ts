import { expect, it } from 'vite-plus/test'
import { programClock } from '../../../src/player/program'
import { viewpointPosition } from '../../../src/player/viewpoint'

const origin = 1_712_345_600
const window = () => ({ start: 10, end: 25 })
const parts = [
  { start: 10, end: 14, programDateTime: origin * 1000 },
  { start: 14, end: 16, programDateTime: (origin + 4) * 1000, gap: true },
  { start: 16, end: 28, programDateTime: (origin + 6) * 1000 },
]
const stream = { live: true, window, program: programClock(() => parts, window) }
const video = {
  currentTime: 22, readyState: 4, duration: Infinity, error: null, ended: false, seeking: false,
  buffered: { length: 0, start: () => 0, end: () => 0 },
  seekable: { length: 1, start: () => 11, end: () => 28 },
}

it('carries the exact UTC moment across distinct media timelines', () => {
  const first = programClock(() => [{ start: 80, end: 100, programDateTime: origin * 1000 }], () => ({ start: 80, end: 100 }))
  expect(viewpointPosition(video, stream, first.broadcast(91.5)!)).toBe(21.5)
})

it('declines an unavailable moment, including a requested time clamped to the live edge', () => {
  for (const instant of [0, .5, 4, 5, 16, 30, NaN]) expect(viewpointPosition(video, stream, origin + instant)).toBeUndefined()
  expect(viewpointPosition(video, { ...stream, program: undefined }, origin + 11)).toBeUndefined()
  expect(viewpointPosition(video, { ...stream, live: false }, origin + 11)).toBeUndefined()
})
