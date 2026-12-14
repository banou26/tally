import { afterEach, expect, it, vi } from 'vite-plus/test'
import { formatSleepRemaining, sleepLabel } from '../../../src/player/sleep-timer'
import {
  LONG_PRESS_DELAY_MS,
  LONG_PRESS_SPEED,
  canStartSpeedBoost,
  createSpeedBoostController,
  shouldStopSpeedBoost,
} from '../../../src/player/speed-boost'

afterEach(() => {
  vi.useRealTimers()
})

const ranges = (end: number) => ({
  length: 1,
  start: () => 0,
  end: () => end,
}) as unknown as TimeRanges

const makeVideo = (overrides: Partial<{
  paused: boolean
  ended: boolean
  currentTime: number
  duration: number
  playbackRate: number
  rangeEnd: number
}> = {}) => {
  const rangeEnd = overrides.rangeEnd ?? overrides.duration ?? 60
  return {
    paused: overrides.paused ?? false,
    ended: overrides.ended ?? false,
    currentTime: overrides.currentTime ?? 10,
    duration: overrides.duration ?? 60,
    playbackRate: overrides.playbackRate ?? 1,
    readyState: 4,
    seeking: false,
    error: null,
    seekable: ranges(rangeEnd),
    buffered: ranges(rangeEnd),
  }
}

it('activates 2x speed after holding past delay, restores prior rate, and suppresses trailing click', () => {
  vi.useFakeTimers()
  let clock = 1000
  const video = makeVideo({ playbackRate: 1.25 })
  const states: boolean[] = []
  const controller = createSpeedBoostController({
    video,
    live: () => false,
    window: () => undefined,
    onChange: active => states.push(active),
    now: () => clock,
  })

  controller.pointerDown({ isPrimary: true, button: 0, pointerId: 1, clientX: 50, clientY: 50 })
  vi.advanceTimersByTime(LONG_PRESS_DELAY_MS - 1)
  expect(video.playbackRate).toBe(1.25)
  expect(controller.active()).toBe(false)

  vi.advanceTimersByTime(1)
  expect(video.playbackRate).toBe(LONG_PRESS_SPEED)
  expect(controller.active()).toBe(true)
  expect(controller.shouldSuppressClick()).toBe(false)

  clock = 1500
  controller.pointerEnd(1)
  expect(video.playbackRate).toBe(1.25)
  expect(controller.active()).toBe(false)
  expect(states).toEqual([true, false])
  expect(controller.shouldSuppressClick()).toBe(true)

  clock = 1901
  expect(controller.shouldSuppressClick()).toBe(false)
  controller.dispose()
})

it('ignores short taps and cancels pending boost when pointer moves beyond slop', () => {
  vi.useFakeTimers()
  const video = makeVideo()
  const states: boolean[] = []
  const controller = createSpeedBoostController({
    video,
    live: () => false,
    window: () => undefined,
    onChange: active => states.push(active),
  })

  controller.pointerDown({ isPrimary: true, button: 0, pointerId: 1, clientX: 20, clientY: 20 })
  vi.advanceTimersByTime(150)
  controller.pointerEnd(1)
  vi.advanceTimersByTime(400)
  expect(video.playbackRate).toBe(1)
  expect(states).toEqual([])
  expect(controller.shouldSuppressClick()).toBe(false)

  controller.pointerDown({ isPrimary: true, button: 0, pointerId: 2, clientX: 20, clientY: 20 })
  controller.pointerMove({ pointerId: 2, clientX: 35, clientY: 20 })
  vi.advanceTimersByTime(LONG_PRESS_DELAY_MS + 50)
  expect(video.playbackRate).toBe(1)
  expect(states).toEqual([])
  controller.dispose()
})

it('enforces live-edge margins on live streams and auto-stops near live edge', () => {
  vi.useFakeTimers()
  const nearEdge = makeVideo({ currentTime: 27.5, rangeEnd: 30, duration: Number.NaN })
  expect(canStartSpeedBoost(nearEdge, true, { start: 0, end: 30 })).toBe(false)

  const behind = makeVideo({ currentTime: 22, rangeEnd: 30, duration: Number.NaN })
  expect(canStartSpeedBoost(behind, true, { start: 0, end: 30 })).toBe(true)

  const states: boolean[] = []
  const controller = createSpeedBoostController({
    video: behind,
    live: () => true,
    window: () => ({ start: 0, end: 30 }),
    onChange: active => states.push(active),
  })
  controller.pointerDown({ isPrimary: true, button: 0, pointerId: 3, clientX: 10, clientY: 10 })
  vi.advanceTimersByTime(LONG_PRESS_DELAY_MS)
  expect(behind.playbackRate).toBe(2)

  behind.currentTime = 28.8
  expect(shouldStopSpeedBoost(behind, true, { start: 0, end: 30 })).toBe(true)
  controller.onTimeUpdate()
  expect(behind.playbackRate).toBe(1)
  expect(states).toEqual([true, false])

  behind.paused = true
  expect(canStartSpeedBoost(behind, false, undefined)).toBe(false)
  controller.dispose()
})

it('formats sleep timer labels and countdown durations', () => {
  expect(sleepLabel(0)).toBe('Off')
  expect(sleepLabel(15)).toBe('15 min')
  expect(formatSleepRemaining(0)).toBe('0:00')
  expect(formatSleepRemaining(100)).toBe('0:01')
  expect(formatSleepRemaining(899_000)).toBe('14:59')
  expect(formatSleepRemaining(900_000)).toBe('15:00')
  expect(formatSleepRemaining(3_661_000)).toBe('1:01:01')
})
