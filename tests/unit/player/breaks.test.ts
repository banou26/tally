import { expect, it } from 'vite-plus/test'
import { breakAhead, breakSegment, compatibleCodecs, pictureLevels, pictureOffset, picturePosition } from '../../../src/player/breaks'

const commercial = { class: 'twitch-stitched-ad', startDate: new Date(10_000), endDate: new Date(22_000), plannedDuration: null }
const part = { programDateTime: 12_000, duration: 2, title: 'commercial' }

it('prepares only a matching imminent break and never looks across a gap', () => {
  const next = { ...part, start: 12 }
  expect(breakAhead(9.5, [next], { commercial })).toBe(true)
  expect(breakAhead(9.49, [next], { commercial })).toBe(false)
  expect(breakAhead(12, [next], { commercial })).toBe(false)
  expect(breakAhead(10, [], { commercial })).toBe(false)
  expect(breakAhead(10, [next], {})).toBe(false)
  expect(breakAhead(10, [{ ...next, start: 11, gap: true }, next], { commercial })).toBe(false)
  for (const invalid of [{ title: 'live' }, { gap: true }, { programDateTime: null }, { programDateTime: 30_000 }]) {
    expect(breakAhead(10, [{ ...next, ...invalid }], { commercial })).toBe(false)
  }
})

it('limits the break to a playing segment within a dated, finite Twitch commercial', () => {
  expect(breakSegment(part, { commercial })).toBe(true)
  expect(breakSegment(part, { commercial: { ...commercial, endDate: null, plannedDuration: 5 } })).toBe(true)
  expect(breakSegment({ ...part, programDateTime: 9_960 }, { commercial })).toBe(true)
  for (const programDateTime of [null, NaN, 3_000, 8_000, 21_999, 22_000, 32_000]) {
    expect(breakSegment({ ...part, programDateTime }, { commercial })).toBe(false)
  }
})

it('does not treat an unrelated range, a resumed live segment or an open-ended marker as a commercial', () => {
  expect(breakSegment({ ...part, title: 'live' }, { commercial })).toBe(false)
  expect(breakSegment(part, { old: undefined })).toBe(false)
  expect(breakSegment(part, { other: { ...commercial, class: 'chapter' } })).toBe(false)
  expect(breakSegment(part, { unbounded: { ...commercial, endDate: null } })).toBe(false)
})

it('only recognizes a timed break, including on a fragment without a title', () => {
  const startDate = new Date('2026-01-01T12:00:02Z')
  const ranges = { event: { ...commercial, startDate, endDate: new Date('2026-01-01T12:00:06Z') } }
  const segment = { duration: 2, title: '', programDateTime: startDate.getTime() }
  expect(breakSegment(segment, ranges)).toBe(true)
  expect(breakSegment({ ...segment, programDateTime: startDate.getTime() + 2000 }, ranges)).toBe(true)
  for (const offset of [-2000, 4000, 6000]) expect(breakSegment({ ...segment, programDateTime: startDate.getTime() + offset }, ranges)).toBe(false)
  expect(breakSegment({ ...segment, title: 'stitched', duration: 0 }, ranges)).toBe(false)
  expect(breakSegment({ ...segment, title: 'stitched' }, {})).toBe(false)
})

it('matches a dated live moment across different sequence numbers without bridging a gap or discontinuity', () => {
  const a = { sn: 100, programDateTime: 2000, title: 'live', duration: 2, start: 20 }
  const b = { ...a, sn: 700, start: 100 }
  const next = { ...b, sn: 701, start: 102, programDateTime: 4000 }
  expect(picturePosition(3, [a])).toBe(21)
  expect(picturePosition(3, [b])).toBe(101)
  expect(picturePosition(4, [b, next])).toBe(102)
  expect(picturePosition(2.25, [{ ...b, gap: true }])).toBeUndefined()
  expect(picturePosition(3, [a, b])).toBeUndefined()
  expect(picturePosition(3, [{ ...b, title: 'ad' }])).toBeUndefined()
  expect(picturePosition(3, [{ ...b, programDateTime: null }])).toBeUndefined()
  for (const time of [undefined, NaN, Infinity, 1, 6]) expect(picturePosition(time, [b, next])).toBeUndefined()
})

it('ranks compatible small renditions by picture size and frame rate without changing the master order', () => {
  const primary = 'avc1.4d4028, mp4a.40.2'
  const sample = { width: 640, height: 360, frameRate: 30, bitrate: 280000, videoCodec: 'avc1.4d401e', audioCodec: 'mp4a.40.2' }
  const fast = { ...sample, frameRate: 60, bitrate: 460000 }
  const low = { ...sample, width: 320, height: 180 }
  const list = [sample, low, { ...sample, height: 720 }, { ...sample, width: 720 }, { ...sample, audioCodec: 'opus' },
    { ...sample, videoCodec: 'hvc1.1.6' }, { ...sample, height: 0 }, fast]
  expect(pictureLevels(list, primary, 60)).toEqual([fast, sample, low])
  expect(pictureLevels(list, primary, 30)).toEqual([sample, fast, low])
  expect(list[0]).toBe(sample)
  expect(compatibleCodecs(primary, 'avc1.64001e', 'opus')).toBe(false)
})

it('can verify the currently decoded picture at a moving edge without predicting the next fragment', () => {
  const last = { start: 28, duration: 2.01, programDateTime: 28_000, title: 'live' }
  expect(picturePosition(30.03, [last])).toBeUndefined()
  expect(pictureOffset(30.03, 29.90, [last])).toBeCloseTo(-0.13)
  expect(pictureOffset(30.03, 30.04, [last])).toBeUndefined()
  expect(pictureOffset(30.03, 29.90, [{ ...last, gap: true }])).toBeUndefined()
})
