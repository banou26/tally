import { sample as captureElement, type Result } from '@banou/magni'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { watchMusic } from '../../../src/player/automatic-music'
import { identifyPlayback, type MusicChannel } from '../../../src/player/magni-client'

vi.mock('@banou/magni', async importOriginal => ({
  ...await importOriginal<typeof import('@banou/magni')>(), sample: vi.fn(),
}))
vi.mock('../../../src/player/magni-client', () => ({ identifyPlayback: vi.fn() }))

const chord = Float32Array.from({ length: 64_000 }, (_, i) =>
  [220, 329.63, 440, 554.37, 659.25].reduce((sum, hz) => sum + Math.sin(2 * Math.PI * hz * i / 16000) / 6, 0))

const match = { status: 'match', track: { title: 'Test', artist: 'Band', provider: 'shazam' } } as const
const start = (muted = false, channel?: () => MusicChannel | undefined) => {
  vi.useFakeTimers()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', doc)
  const video = Object.assign(new EventTarget(), {
    muted, paused: false, ended: false, seeking: false, readyState: 4, volume: 1,
  })
  const stop = new AbortController()
  const report = vi.fn()
  let eligible = true
  watchMusic(video as HTMLVideoElement, 'all', () => eligible, stop.signal, report, channel)
  return { doc, report, video, stop, setEligible: (value: boolean) => {
    eligible = value
    video.dispatchEvent(new Event('timeupdate'))
  } }
}

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('takes the channel at the start of the captured sample, before recognition or late metadata', async () => {
  const pending = Promise.withResolvers<Float32Array>()
  vi.mocked(captureElement).mockReturnValueOnce(pending.promise)
  const identify = vi.mocked(identifyPlayback).mockResolvedValue(match)
  let login = 'lake'
  const { stop } = start(false, () => ({ login, stillPublic: () => true }))
  login = 'studio'
  pending.resolve(chord)
  await vi.advanceTimersByTimeAsync(1)
  expect(identify.mock.calls[0]?.[1]?.channel?.login).toBe('lake')
  stop.abort()
})

it('checks locally and reuses one captured sample only after music is detected', async () => {
  const capture = vi.mocked(captureElement).mockRejectedValueOnce('no-audio')
    .mockResolvedValueOnce(new Float32Array(64_000)).mockResolvedValue(chord)
  const identify = vi.mocked(identifyPlayback).mockResolvedValue(match)
  const { stop, report } = start()
  await vi.advanceTimersByTimeAsync(7_999)
  expect(capture).toHaveBeenCalledTimes(2)
  expect(identify).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(4_500)
  expect(identify).toHaveBeenCalledOnce()
  const options = identify.mock.calls[0]![1]!
  expect(options.provider).toBe('all')
  expect(options.installedOnly).toBe(true)
  expect(identify.mock.calls[0]![0]).toBe(chord)
  expect(report).toHaveBeenLastCalledWith(match)
  stop.abort()
  expect(vi.getTimerCount()).toBe(0)
})

it('waits for active playback, cancels across boundaries and ignores a late result', async () => {
  const capture = vi.mocked(captureElement).mockResolvedValue(chord)
  const pending = Promise.withResolvers<Result>()
  vi.mocked(identifyPlayback).mockReturnValue(pending.promise)
  const { video, setEligible, doc, stop, report } = start(true)
  expect(capture).not.toHaveBeenCalled()
  video.muted = false
  video.dispatchEvent(new Event('volumechange'))
  await vi.advanceTimersByTimeAsync(1)
  expect(identifyPlayback).toHaveBeenCalledOnce()
  setEligible(false)
  expect(capture.mock.calls[0]![1].aborted).toBe(true)
  pending.resolve(match)
  await vi.advanceTimersByTimeAsync(100_000)
  expect(report).not.toHaveBeenCalledWith(match)
  expect(capture).toHaveBeenCalledOnce()
  doc.hidden = true
  setEligible(true)
  expect(capture).toHaveBeenCalledOnce()
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  expect(capture).toHaveBeenCalledTimes(2)
  video.paused = true
  video.dispatchEvent(new Event('pause'))
  expect(capture.mock.calls[1]![1].aborted).toBe(true)
  video.paused = false
  video.seeking = true
  video.dispatchEvent(new Event('seeking'))
  expect(capture).toHaveBeenCalledTimes(2)
  video.seeking = false
  video.dispatchEvent(new Event('seeked'))
  expect(capture).toHaveBeenCalledTimes(3)
  stop.abort()
  expect(capture.mock.calls[2]![1].aborted).toBe(true)
  video.dispatchEvent(new Event('playing'))
  expect(capture).toHaveBeenCalledTimes(3)
})

it('does not request installation again after a refusal or a service failure', async () => {
  for (const result of [{ status: 'cancelled' }, { status: 'error', reason: 'limit' }] as const) {
    const capture = vi.mocked(captureElement).mockClear().mockResolvedValue(chord)
    vi.mocked(identifyPlayback).mockResolvedValue(result)
    const { stop, report, video } = start()
    await vi.advanceTimersByTimeAsync(180_000)
    video.dispatchEvent(new Event('timeupdate'))
    expect(capture).toHaveBeenCalledOnce()
    expect(report).toHaveBeenLastCalledWith(result)
    stop.abort()
  }
})
