import { expect, it, vi } from 'vite-plus/test'
import { attachLiveCatchUp, shouldCatchUp } from '../../../src/player/live-catchup'

it('limits recovery to delays worth it and settles without chasing every small change', () => {
  for (const lag of [-1, 0, 0.15, 30, 600, Infinity, NaN]) {
    expect(shouldCatchUp(lag, 3, false, false)).toBe(false)
    expect(shouldCatchUp(lag, 3, true, false)).toBe(false)
  }
  expect(shouldCatchUp(0.4, 3, false, false)).toBe(false)
  expect(shouldCatchUp(0.4, 3, true, false)).toBe(true)
  expect(shouldCatchUp(29.9, 3, false, false)).toBe(true)
  expect(shouldCatchUp(2, 1.2, false, false)).toBe(false)
  expect(shouldCatchUp(2, 1.2, true, false)).toBe(true)
  expect(shouldCatchUp(2, 0.99, true, false)).toBe(false)
  expect(shouldCatchUp(4.99, 3, false, true)).toBe(true)
  expect(shouldCatchUp(5, 3, true, true)).toBe(false)
})

const setup = () => {
  const video = Object.assign(new EventTarget(), {
    paused: false, seeking: false, ended: false, readyState: 4, playbackRate: 1, currentTime: 10,
    buffered: { length: 1, start: () => 8, end: () => 13 } as TimeRanges, played: { length: 1, end: () => 10 },
  })
  let lag = 2
  let shared = false
  let sessionChanged = () => {}
  const release = vi.fn()
  const stream = { live: true, previewLow: false, window: () => ({ start: 0, end: 12 }), metrics: () => ({ latency: lag + 6, targetLatency: 6 }) }
  const dispose = attachLiveCatchUp(video as unknown as HTMLVideoElement, stream, {
    getState: () => shared ? { status: 'joining', invite: '' } : { status: 'idle' },
    subscribe: notify => {
      sessionChanged = () => notify(shared ? { status: 'joining', invite: '' } : { status: 'idle' })
      return release
    },
  })
  const update = (delay = lag) => {
    lag = delay
    video.dispatchEvent(new Event('timeupdate'))
    return video.playbackRate
  }
  return { video, stream, update, dispose, release, join: () => { shared = true; sessionChanged() } }
}

it('holds automatic catch-up while the playing preview has a short buffer', () => {
  const { video, stream, update, dispose } = setup()
  expect(update()).toBe(1.05)
  stream.previewLow = true
  expect(update()).toBe(1)
  expect(update()).toBe(1)
  video.playbackRate = 1.5
  expect(update()).toBe(1.5)
  video.playbackRate = 1
  stream.previewLow = false
  expect(update()).toBe(1.05)
  dispose()
})

it('drops its own speed on a stall, seek, pause, lost clock or end and cleans up on channel change', () => {
  const { video, stream, update, dispose, release } = setup()
  for (const name of ['waiting', 'seeking', 'pause', 'ended', 'emptied', 'error']) {
    expect(update()).toBe(1.05)
    video.dispatchEvent(new Event(name))
    expect(video.playbackRate).toBe(1)
  }
  expect(update()).toBe(1.05)
  expect(update(0.1)).toBe(1)
  expect(update(1)).toBe(1.05)
  expect(update(NaN)).toBe(1)
  stream.live = false
  expect(update(2)).toBe(1)
  stream.live = true
  expect(update()).toBe(1.05)
  dispose()
  expect(update()).toBe(1)
  expect(release).toHaveBeenCalledOnce()
})

it('makes up for a longer hiccup, and leaves whoever paused or went back where they are', () => {
  const { video, update, dispose } = setup()
  video.buffered = { length: 1, start: () => 0, end: () => 60 }
  const jump = (time: number) => {
    video.currentTime = time
    video.dispatchEvent(new Event('seeking'))
  }
  // Put there by a player that started again far from live.
  expect(update(12)).toBe(1)
  expect(update(2)).toBe(1.05)
  video.dispatchEvent(new Event('waiting'))
  expect(update(12)).toBe(1.05)
  // Over a hole, by the player itself.
  jump(11)
  expect(update(11)).toBe(1.05)
  jump(4)
  expect(update(18)).toBe(1)
  jump(9)
  expect(update(13)).toBe(1)
  expect(update(0)).toBe(1)
  expect(update(13)).toBe(1.05)
  video.dispatchEvent(new Event('pause'))
  expect(update(14)).toBe(1)
  dispose()
})

it('requires contiguous playable video and leaves hold-to-2x and party corrections alone', () => {
  const { video, update, join, dispose } = setup()
  video.buffered = { length: 2, start: (i = 0) => i ? 12 : 8, end: (i = 0) => i ? 16 : 10.5 }
  expect(update()).toBe(1)
  video.currentTime = 12.2
  expect(update()).toBe(1.05)
  video.playbackRate = 2
  expect(update()).toBe(2)
  video.playbackRate = 1
  expect(update()).toBe(1.05)
  join()
  expect(update()).toBe(1)
  video.playbackRate = 1.05
  expect(update(0)).toBe(1.05)
  dispose()
  expect(video.playbackRate).toBe(1.05)
})
