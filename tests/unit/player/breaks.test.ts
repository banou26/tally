import { expect, it } from 'vite-plus/test'
import { breakSegment } from '../../../src/player/breaks'

const commercial = { class: 'twitch-stitched-ad', startDate: new Date(10_000), endDate: new Date(22_000), plannedDuration: null }
const part = { programDateTime: 12_000, duration: 2, title: 'commercial' }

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
