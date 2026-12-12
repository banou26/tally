/** Seconds in the presentation's timeline, including live windows that no longer start at zero. */
export type SeekWindow = { start: number, end: number }

type Playback = Pick<HTMLVideoElement, 'currentTime' | 'duration' | 'seekable' | 'buffered' | 'ended' | 'seeking' | 'readyState' | 'error'>

const spanAt = (ranges: TimeRanges, current: number) => {
  for (let i = 0; i < ranges.length; i++) {
    const start = ranges.start(i)
    const end = ranges.end(i)
    if (Number.isFinite(start) && Number.isFinite(end) && start < end && start <= current && current <= end) {
      return { start, end, last: i === ranges.length - 1 }
    }
  }
}

/** Prefer the actual playlist window. Without it, seek only within contiguous buffered live media. */
export const seekWindow = (video: Playback, live: boolean, playlist?: SeekWindow): SeekWindow | undefined => {
  if (video.readyState < 1 || video.error) return
  if (!live) return video.duration > 0 && Number.isFinite(video.duration) ? { start: 0, end: video.duration } : undefined
  const span = spanAt(video.seekable, video.currentTime)
  if (!span) return
  const bounds = playlist ?? spanAt(video.buffered, video.currentTime)
  if (!bounds) return
  const start = Math.max(span.start, bounds.start, 0)
  const end = Math.min(span.end, bounds.end)
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : undefined
}

/** Recheck both bounds on each click. Use the live sync point and never seek across a missing span. */
export const replayTargets = (video: Playback, playlist?: SeekWindow) => {
  if ((!playlist && video.duration !== Infinity) || video.readyState < 2 || video.seeking || video.ended || video.error) return
  const bounds = seekWindow(video, true, playlist)
  if (!bounds) return
  const time = video.currentTime
  const back = Math.max(time - 10, bounds.start + 0.1)
  const live = playlist ? bounds.end : bounds.end - 2.5
  const latest = spanAt(video.seekable, time)?.last && (playlist || spanAt(video.buffered, time)?.last)
  return {
    back: time - back >= 1 ? back : undefined,
    live: latest && live - time >= 1 ? live : undefined,
  }
}

/** Show elapsed media time without using wall clock time for a live broadcast. */
export const clock = (value: number) => {
  const total = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
  const parts = [Math.floor(total / 60) % 60, total % 60]
  if (total >= 3600) parts.unshift(Math.floor(total / 3600))
  return parts.map((n, i) => i ? String(n).padStart(2, '0') : String(n)).join(':')
}
