import { expect, it } from 'vite-plus/test'
import { clock, followsLive, recordingOrigin, replayTargets, resumeTarget, retainedStart, seekWindow } from '../../src/replay'

const ranges = (...spans: [number, number][]): TimeRanges => ({
  length: spans.length,
  start: i => spans[i]![0],
  end: i => spans[i]![1],
})

const live = {
  duration: Infinity, currentTime: 51, ended: false, seeking: false, readyState: 4, error: null,
  buffered: ranges([22.04, 56]), seekable: ranges([0, 1073741824]),
}

it('absorbs a short delay only while playback follows live', () => {
  const playing = { paused: false, seeking: false, currentTime: 20, played: ranges([18, 20]) }
  let following = false
  const states = [4, 1.1, .8, 1.5, 4.9, 1, .2, 5, 1.2, .4].map(delay =>
    following = followsLive(playing, delay, following))
  expect(states).toEqual([false, false, true, true, true, true, true, false, false, true])
  expect(followsLive({ ...playing, paused: true }, 1.2, true)).toBe(false)
  expect(followsLive({ ...playing, seeking: true, currentTime: 18.5 }, 1.2, true)).toBe(false)
  expect(followsLive({ ...playing, currentTime: 18.5 }, 1.2, true, new Event('seeking'))).toBe(false)
  // To end a wait or over a hole, by hls.js itself.
  expect(followsLive({ ...playing, seeking: true, currentTime: 20.1 }, 1.2, true)).toBe(true)
  expect(followsLive({ ...playing, currentTime: 20.1 }, 1.2, true, new Event('seeking'))).toBe(true)
  expect(followsLive({ ...playing, seeking: true, currentTime: 20.1 }, 5, true)).toBe(false)
  const starting = { ...playing, seeking: true, played: ranges() }
  expect(followsLive(starting, 20, true)).toBe(true)
  expect(followsLive(starting, 20, false)).toBe(false)
  expect(followsLive({ ...starting, paused: true }, 20, true)).toBe(false)
})

it('ignores the placeholder live duration and returns inside the actual buffer', () => {
  expect(replayTargets(live)).toEqual({ back: 41, live: 53.5 })
  expect(replayTargets({ ...live, currentTime: 53 })).toEqual({ back: 43, live: undefined })
})

it('aligns earlier frames from the recording start only for the same dated live window', () => {
  const range = { start: 200, end: 245 }
  const archive = { start: 1000, seconds: 1200 }
  expect(recordingOrigin(range, 2245, archive)).toBe(-1000)
  expect(recordingOrigin({ start: 1310, end: 1355 }, 2245, archive)).toBe(110)
  expect(recordingOrigin(range, undefined, archive)).toBeUndefined()
  expect(recordingOrigin(range, 2500, archive)).toBeUndefined()
  expect(recordingOrigin(range, 1020, { ...archive, seconds: 20 })).toBeUndefined()
  expect(recordingOrigin(range, 2245, undefined)).toBeUndefined()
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

it('can rejoin live after the paused playhead falls out of a sliding window', () => {
  const stale = { ...live, currentTime: 5, seekable: ranges([22, 56]) }
  const playlist = { start: 23, end: 48 }
  expect(seekWindow(stale, true, playlist)).toEqual(playlist)
  expect(replayTargets(stale, playlist)).toEqual({ back: undefined, live: 48 })
  expect(replayTargets({ ...stale, readyState: 1 }, playlist)).toEqual({ back: undefined, live: 48 })
  expect(replayTargets({ ...stale, seekable: ranges([2, 9], [22, 56]) }, playlist)).toEqual({ back: undefined, live: 48 })
  expect(replayTargets({ ...stale, seekable: ranges([2, 9]) }, playlist)).toBeUndefined()
  expect(replayTargets(stale)).toBeUndefined()
})

it('keeps the last playlist bounds when a live stream ends on a nonzero segment', () => {
  const last = { start: 22, end: 56 }
  expect(seekWindow({ ...live, duration: 56 }, false, last)).toEqual(last)
  expect(seekWindow({ ...live, duration: 56 }, false)).toEqual({ start: 0, end: 56 })
  expect(clock(24.166666 - 12.166666666666666)).toBe('0:12')
})

it('skips a retired interval on Play only when the current buffer cannot bridge it', () => {
  const list = { start: 72, end: 120 }
  expect(resumeTarget(live, list)).toBe(72.1)
  expect(resumeTarget({ ...live, buffered: ranges([20, 58], [65, 84]) }, list)).toBe(72.1)
  expect(resumeTarget({ ...live, buffered: ranges([20, 72]) }, list)).toBeUndefined()
  // Between two commercials a few frames can be missing.
  expect(resumeTarget({ ...live, buffered: ranges([20, 58], [58.15, 84]) }, list)).toBeUndefined()
  expect(retainedStart({ ...live, buffered: ranges([2, 9], [20, 58], [58.15, 84]) }, 72)).toBe(20)
  expect(retainedStart({ ...live, buffered: ranges([20, 58], [58.6, 84]) }, 72)).toBeUndefined()
  expect(resumeTarget({ ...live, seekable: ranges([82, 125]) }, list)).toBe(82.1)
  expect(resumeTarget({ ...live, seekable: ranges([20, 65]) }, list)).toBeUndefined()
  expect(resumeTarget({ ...live, currentTime: 80 }, list)).toBeUndefined()
  expect(resumeTarget({ ...live, seeking: true }, list)).toBeUndefined()
  expect(resumeTarget(live)).toBeUndefined()
})
