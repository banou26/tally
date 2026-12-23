import { expect, it, vi } from 'vite-plus/test'
import { MediaError } from '../../../src/player/request'
import {
  breakAhead, breakRange, bufferedSoundDelay, compatibleCodecs, hasStreamAudio,
  pendingLiveEdge, pictureLevels, pictureOffset, picturePosition, previewRequest, recordingPosition, refillingAtEdge,
} from '../../../src/player/breaks'
import { RecordingHls } from '../../../src/player/live-hls'

const commercial = { class: 'twitch-stitched-ad', startDate: new Date(10_000), endDate: new Date(22_000), plannedDuration: null }
const part = { programDateTime: 12_000, duration: 2, title: 'commercial' }

it('refreshes one temporary preview failure in the next second and stops when the viewer leaves', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(15_250)
    const stop = new AbortController()
    const error = new MediaError(new Response(null, { status: 503 }))
    const read = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce('ready')
    const answer = previewRequest(read, stop.signal)
    await vi.advanceTimersByTimeAsync(749)
    expect(read).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(await answer).toBe('ready')
    expect(read).toHaveBeenCalledTimes(2)

    const offline = vi.fn().mockRejectedValue(new TypeError('Interrupted'))
    const failed = expect(previewRequest(offline, stop.signal)).rejects.toThrow('Interrupted')
    await vi.advanceTimersByTimeAsync(1000)
    await failed
    expect(offline).toHaveBeenCalledTimes(2)
    const canceled = previewRequest(offline, stop.signal)
    await vi.advanceTimersByTimeAsync(1)
    stop.abort()
    await expect(canceled).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(offline).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('never repeats a preview refusal or an explicit cooldown', async () => {
  for (const status of [401, 403, 429, 503]) {
    const error = new MediaError(new Response(null, { status, headers: status === 503 ? { 'Retry-After': '15' } : {} }))
    const read = vi.fn().mockRejectedValue(error)
    await expect(previewRequest(read, new AbortController().signal)).rejects.toBe(error)
    expect(read).toHaveBeenCalledOnce()
  }
})

it('only a running preview can wait up to half a second past the last dated fragment', () => {
  const active = { state: 'alternate_playing' } as const
  const last = { end: 16, programDateTime: 14_000 }
  for (const position of [16, 16.166, 16.5]) expect(refillingAtEdge(position, last, false, active)).toBe(true)
  for (const position of [15.99, 16.501, NaN, Infinity]) expect(refillingAtEdge(position, last, false, active)).toBe(false)
  expect(refillingAtEdge(16, last, true, active)).toBe(false)
  expect(refillingAtEdge(16, last, false)).toBe(false)
  for (const state of ['ad_detected', 'original_fallback', 'original_restored'] as const) {
    expect(refillingAtEdge(16, last, false, { state, switchMs: 100 })).toBe(false)
  }
  for (const change of [{ gap: true }, { programDateTime: null }, { programDateTime: NaN }]) {
    expect(refillingAtEdge(16, { ...last, ...change }, false, active)).toBe(false)
  }
})

it('places a running recording by the broadcast clock, whatever the age of its newest step', () => {
  for (const end of [1001, 994, 986]) expect(recordingPosition(end, 1000, 5)).toBe(982)
  expect(recordingPosition(994, 1000, 60)).toBe(940)
  expect(recordingPosition(994)).toBe(976)
  // After an interruption the broadcast's count runs ahead, and an earlier broadcast has another count.
  for (const live of [1040, 5000, 60]) expect([5, 60].map(behind => recordingPosition(994, live, behind))).toEqual([976, 934])
  expect(recordingPosition(10, 14, 5)).toBe(0)
})

it('starts a recording where the viewer is, and leaves it alone once it plays', () => {
  const played = { length: 0 }
  const hls: RecordingHls = Object.create(RecordingHls.prototype, {
    latestLevelDetails: { value: { edge: 994 } }, media: { value: { played } }, stream: { value: { elapsed: { now: 940, end: 1000 } } },
  })
  expect(hls.liveSyncPosition).toBe(940)
  played.length = 1
  expect(hls.liveSyncPosition).toBeNull()
})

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

it('uses a prior time range only for nearby commercial fragments while the preview is playing', () => {
  const active = breakRange(part, { commercial })
  const next = { ...part, start: 18, programDateTime: 18_000 }
  expect(breakAhead(13, [next], {}, active)).toBe(true)
  expect(breakAhead(12.99, [next], { commercial }, active)).toBe(false)
  expect(breakAhead(16, [next], {})).toBe(false)
  for (const invalid of [{ gap: true }, { title: 'live' }, { programDateTime: null }, { programDateTime: 22_000 }]) {
    expect(breakAhead(16, [{ ...next, ...invalid }], {}, active)).toBe(false)
  }
})

it('limits the break to a playing segment within a dated, finite Twitch commercial', () => {
  expect(breakRange(part, { commercial })).toEqual({ start: 10_000, end: 22_000 })
  expect(breakRange(part, { commercial: { ...commercial, endDate: null, plannedDuration: 5 } })).toEqual({ start: 10_000, end: 15_000 })
  expect(breakRange(part, { commercial: { ...commercial, endDate: null, plannedDuration: Infinity } })).toBeUndefined()
  expect(breakRange({ ...part, programDateTime: 9_960 }, { commercial })).toBeDefined()
  for (const programDateTime of [null, NaN, 3_000, 8_000, 21_999, 22_000, 32_000]) {
    expect(breakRange({ ...part, programDateTime }, { commercial })).toBeUndefined()
  }
})

it('does not treat an unrelated range, a resumed live segment or an open-ended marker as a commercial', () => {
  expect(breakRange({ ...part, title: 'live' }, { commercial })).toBeUndefined()
  expect(breakRange(part, { old: undefined })).toBeUndefined()
  expect(breakRange(part, { other: { ...commercial, class: 'chapter' } })).toBeUndefined()
  expect(breakRange(part, { unbounded: { ...commercial, endDate: null } })).toBeUndefined()
})

it('only recognizes a timed break, including on a fragment without a title', () => {
  const startDate = new Date('2026-01-01T12:00:02Z')
  const ranges = { event: { ...commercial, startDate, endDate: new Date('2026-01-01T12:00:06Z') } }
  const segment = { duration: 2, title: '', programDateTime: startDate.getTime() }
  expect(breakRange(segment, ranges)).toBeDefined()
  expect(breakRange({ ...segment, programDateTime: startDate.getTime() + 2000 }, ranges)).toBeDefined()
  for (const offset of [-2000, 4000, 6000]) expect(breakRange({ ...segment, programDateTime: startDate.getTime() + offset }, ranges)).toBeUndefined()
  expect(breakRange({ ...segment, title: 'stitched', duration: 0 }, ranges)).toBeUndefined()
  expect(breakRange({ ...segment, title: 'stitched' }, {})).toBeUndefined()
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

it('retains a hidden soundtrack only for a known audio rendition', () => {
  expect(hasStreamAudio('avc1.4d400a, mp4a.40.2')).toBe(true)
  expect(hasStreamAudio('vp09, OPUS')).toBe(true)
  expect(hasStreamAudio('avc1.4d400a')).toBe(false)
  expect(hasStreamAudio(undefined)).toBe(false)
})

it('separates a buffered audio startup delay from an unrelated jump or a gap', () => {
  const ranges = (...spans: [number, number][]): TimeRanges => ({
    length: spans.length, start: i => spans[i]![0], end: i => spans[i]![1],
  })
  const whole = ranges([10, 16])
  expect(bufferedSoundDelay(1.91, 1.96, 12, 14, whole)).toBe(true)
  const live = ranges([24, 34])
  expect(bufferedSoundDelay(1.885, 2.178, 27.935, 30.113, live, -0.27)).toBe(true)
  expect(bufferedSoundDelay(1.885, 2.178, 27.935, 30.113, live, 0)).toBe(false)
  expect(bufferedSoundDelay(1.885, 2.178, 27.935, 30.113, live, 0.27)).toBe(false)
  expect(bufferedSoundDelay(0.1, 1.96, 12, 14, whole)).toBe(false)
  expect(bufferedSoundDelay(3.2, 1.96, 12, 14, whole)).toBe(false)
  expect(bufferedSoundDelay(2.8, 2.6, 12, 14.6, whole)).toBe(false)
  expect(bufferedSoundDelay(2, 2, 12, undefined, whole)).toBe(false)
  expect(bufferedSoundDelay(2, 2, 12, 13.5, whole)).toBe(false)
  expect(bufferedSoundDelay(2, 2, 12, 14, ranges([10, 13], [13.2, 16]))).toBe(false)
  expect(bufferedSoundDelay(2, 2, 12, 14, ranges([10, 14]))).toBe(false)
})

it('waits for a short live edge only inside a known range with a continuous clock', () => {
  const active = { start: 0, end: 24_000 }
  const rows = [14, 16].map(start => ({ start, programDateTime: start * 1000, duration: 2, title: 'live' }))
  expect(pendingLiveEdge(14, 14, rows, active)).toBe(16_000)
  expect(pendingLiveEdge(14, 14, rows)).toBeUndefined()
  expect(pendingLiveEdge(14, 14, rows, { ...active, end: 18_000 })).toBeUndefined()
  expect(pendingLiveEdge(14, 14, rows, { ...active, start: 15_000 })).toBeUndefined()
  for (const time of [undefined, NaN, Infinity]) expect(pendingLiveEdge(14, time, rows, active)).toBeUndefined()
  expect(pendingLiveEdge(14, 14, rows.slice(1), active)).toBeUndefined()
  expect(pendingLiveEdge(14, 14, [{ ...rows[0]!, duration: 1 }, rows[1]!], active)).toBeUndefined()
  expect(pendingLiveEdge(14, 14, [...rows, { ...rows[0]!, start: 18, programDateTime: 18_000 }], active)).toBeUndefined()
  for (const change of [{ gap: true }, { title: '' }, { duration: NaN }, { programDateTime: null },
    { programDateTime: NaN }, { programDateTime: 12_000 }]) {
    expect(pendingLiveEdge(14, 14, [{ ...rows[0]!, ...change }, rows[1]!], active)).toBeUndefined()
  }
  expect(pendingLiveEdge(14, 14, [rows[0]!, { ...rows[1]!, duration: 0 }], active)).toBeUndefined()
})
