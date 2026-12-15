import { afterEach, expect, it, vi } from 'vite-plus/test'
import { playerAudio } from '../../../src/player/audio'

const player = (muted = false) => {
  vi.useFakeTimers()
  const notify = vi.fn()
  const audio = playerAudio({ muted, volume: 0.5 }, notify)
  const video = Object.assign(new EventTarget(), { volume: 0.5, muted, paused: false, played: { length: 0 } }) as HTMLVideoElement
  return { audio, video, notify }
}

afterEach(() => {
  vi.useRealTimers()
})

it('limits the audio hold from the first playing frame, independent of startup time', () => {
  const { audio, video, notify } = player()
  const release = audio.hold(video)
  vi.advanceTimersByTime(1200)
  expect(video.muted).toBe(false)
  video.dispatchEvent(new Event('playing'))
  vi.advanceTimersByTime(1499)
  expect(video.muted).toBe(true)
  expect(audio.output(video).muted).toBe(false)
  vi.advanceTimersByTime(1)
  expect(video.muted).toBe(false)
  release()
  expect(notify).not.toHaveBeenCalled()
})

it('keeps user mute and volume decisions through the pending preview', () => {
  const { audio, video, notify } = player()
  const release = audio.hold(video)
  video.dispatchEvent(new Event('playing'))
  audio.step(video, -1)
  expect(video.muted).toBe(true)
  expect(audio.output(video)).toEqual({ muted: false, volume: 0.45 })
  audio.toggle(video)
  release()
  expect(video.muted).toBe(true)
  expect(video.volume).toBe(0.45)
  expect(notify).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('leaves an autoplay mute alone and removes a pending listener on cancellation', () => {
  const { audio, video } = player()
  video.muted = true
  const release = audio.hold(video)
  video.dispatchEvent(new Event('playing'))
  release()
  expect(video.muted).toBe(true)
  video.muted = false
  audio.hold(video)()
  video.dispatchEvent(new Event('playing'))
  expect(video.muted).toBe(false)
})
