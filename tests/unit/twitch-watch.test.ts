import { expect, test } from 'vite-plus/test'
import { watchedSeconds } from '../../src/twitch-watch'

test('counts elapsed playback in real seconds and never counts a jump, stall or sleep', () => {
  expect(watchedSeconds(1, 1, 1)).toBe(1)
  expect(watchedSeconds(1, 2, 2)).toBe(1)
  expect(watchedSeconds(1, .5, .5)).toBe(1)
  expect(watchedSeconds(1, .4, 1)).toBe(.4)
  expect(watchedSeconds(1, 0, 1)).toBe(0)
  expect(watchedSeconds(1, -5, 1)).toBe(0)
  expect(watchedSeconds(.1, 15, 1)).toBe(0)
  expect(watchedSeconds(600, 600, 1)).toBe(0)
  expect(watchedSeconds(1, 1, 0)).toBe(0)
  expect(watchedSeconds(1, -1, -1)).toBe(0)
  expect(watchedSeconds(1, NaN, 1)).toBe(0)
})
