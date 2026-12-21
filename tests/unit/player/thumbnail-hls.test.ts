import { expect, it } from 'vitest'
import { recordingLevels } from '../../../src/player/thumbnail-hls'

const levels = [2160, 720, 0, 360, 160, 1080, 480].map(height => ({
  height, width: Math.round(height * 16 / 9), bitrate: height * 1000,
}))

it('chooses the smallest recording rendition that covers a card at the current display density', () => {
  expect(recordingLevels(levels, 275, 155, 1)[0]?.height).toBe(160)
  expect(recordingLevels(levels, 275, 155, 2)[0]?.height).toBe(360)
  expect(recordingLevels(levels, 275, 155, 3)[0]?.height).toBe(360)
  expect(recordingLevels(levels, 400, 225, 2)[0]?.height).toBe(480)
  expect(recordingLevels(levels, 560, 315, 2).map(level => level.height)).toEqual([480, 360, 160])
  expect(recordingLevels(levels.slice(0, 3), 320, 180, 1)).toEqual([])
  expect(levels.map(level => level.height)).toEqual([2160, 720, 0, 360, 160, 1080, 480])
})

it('uses the lower bandwidth at equal size and rejects unknown or oversized sources in either orientation', () => {
  const low = { width: 360, height: 640, bitrate: 150000 }
  const high = { ...low, bitrate: 450000 }
  expect(recordingLevels([high, { ...low, width: 0 }, low, { ...low, height: 1920 }], 180, 320, 1)).toEqual([low, high])
})
