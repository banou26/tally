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

it('passes live sound to the large picture even when the opening mute has not been released yet', () => {
  const { video, audio, notify } = player()
  const picture = player(true).video
  const release = audio.hold(video)
  video.dispatchEvent(new Event('playing'))
  expect(video.muted).toBe(true)
  const restore = audio.transfer(video, picture)
  expect(picture.muted).toBe(false)
  expect(picture.volume).toBe(.5)
  release()
  vi.advanceTimersByTime(2000)
  expect(video.muted).toBe(true)
  expect(picture.muted).toBe(false)
  restore()
  expect(video.muted).toBe(false)
  expect(notify).not.toHaveBeenCalled()
})

it('a choice to mute while the live picture loads lasts through the handoff', () => {
  const { video, audio } = player()
  const picture = player(true).video
  const release = audio.hold(video)
  video.dispatchEvent(new Event('playing'))
  audio.toggle(video)
  const restore = audio.transfer(video, picture)
  release()
  expect([video.muted, picture.muted]).toEqual([true, true])
  restore()
  expect(video.muted).toBe(true)
})

it('a sidebar preview silences the selected picture through a break and restores the viewer setting', () => {
  const { audio, video, notify } = player()
  const picture = player(true).video
  const restore = audio.quietForPreview(video)
  expect(video.muted).toBe(true)
  expect(audio.output(video).muted).toBe(false)
  const returnToMain = audio.transfer(video, picture)
  expect(picture.muted).toBe(true)
  audio.step(video, 1)
  expect(picture.muted).toBe(true)
  expect(picture.volume).toBe(.55)
  restore()
  expect(video.muted).toBe(true)
  expect(picture.muted).toBe(false)
  const release = audio.quietForPreview(video)
  returnToMain()
  expect(video.muted).toBe(true)
  release()
  expect(video.muted).toBe(false)
  expect(notify).toHaveBeenCalledOnce()
})

it('preview cleanup preserves an autoplay mute, an explicit mute and a pending break hold', () => {
  const { audio, video } = player()
  video.muted = true
  audio.quietForPreview(video)()
  expect(video.muted).toBe(true)
  video.muted = false
  const release = audio.hold(video)
  video.dispatchEvent(new Event('playing'))
  const restore = audio.quietForPreview(video)
  release()
  expect(video.muted).toBe(true)
  restore()
  expect(video.muted).toBe(false)
  const done = audio.quietForPreview(video)
  audio.toggle(video)
  done()
  expect(video.muted).toBe(true)
})
