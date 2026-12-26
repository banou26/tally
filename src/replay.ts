/** Seconds in the presentation's timeline, including live windows that no longer start at zero. */
export type SeekWindow = { start: number, end: number }

/** Project the first recorded frame onto the live player's clock. Away from
 * the rolling window these positions are for display and recording seeks only. */
export const recordingOrigin = (range: SeekWindow, broadcastEnd: number | undefined,
  archive?: { start: number, seconds: number }) => {
  if (!archive || range.end <= range.start || broadcastEnd == null || !Number.isFinite(broadcastEnd)) return
  const elapsed = broadcastEnd - archive.start
  // Channel metadata refreshes every 90 seconds. Ignore a stale recording on a restarted channel.
  if (Math.abs(elapsed - archive.seconds) > 150) return
  const origin = range.end - elapsed
  return origin < range.start - 1 ? origin : undefined
}

/** Tally makes up for a shorter delay by itself, at a slightly higher speed. */
export const LIVE_EDGE_MARGIN_SEC = 5

/** Whether the viewer returned to video already seen. hls.js moves the picture as well, but only ever ahead: over a hole, or to end a wait. */
export const wentBack = ({ played, currentTime }: Pick<HTMLVideoElement, 'played' | 'currentTime'>) =>
  played.length > 0 && played.end(played.length - 1) > currentTime + .25

/** The live point steps forward by a two-second segment at a time, and a slow start or a short wait costs more.
 * Only absorb that while following live. A held or deliberately selected position stays exact.
 * The jump to the live point before the first picture is the player's own. */
export const followsLive = (video: Pick<HTMLVideoElement, 'paused' | 'seeking' | 'played' | 'currentTime'>, delay: number, following: boolean, event?: Event) =>
  delay < 1 || (following && !video.paused && (!video.played.length ||
    (delay < LIVE_EDGE_MARGIN_SEC && !((video.seeking || event?.type === 'seeking') && wentBack(video)))))

type Playback = Pick<HTMLVideoElement, 'currentTime' | 'duration' | 'seekable' | 'buffered' | 'ended' | 'seeking' | 'readyState' | 'error'>

/** In seconds. The picture of a commercial can end a few frames before the next one starts, and the player steps over that. */
export const smallHole = .5

const spanAt = (ranges: TimeRanges, current: number) => {
  let span: { start: number, end: number, last: boolean } | undefined
  for (let i = 0; i < ranges.length; i++) {
    const start = ranges.start(i)
    const end = ranges.end(i)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) continue
    const joined = span && start - span.end <= smallHole
    if (span && !joined && span.end >= current) break
    span = { start: joined ? span!.start : start, end, last: i === ranges.length - 1 }
  }
  if (span && span.start <= current && current <= span.end) return span
}

/** Earlier samples are useful only if the same playable span still connects to the rolling playlist. */
export const retainedStart = (video: Pick<Playback, 'currentTime' | 'seekable' | 'buffered'>, boundary: number) => {
  const buffered = spanAt(video.buffered, video.currentTime)
  const seekable = spanAt(video.seekable, video.currentTime)
  if (!buffered || !seekable || Math.min(buffered.end, seekable.end) < boundary) return
  const start = Math.max(0, buffered.start, seekable.start)
  if (start < boundary) return start
}

/** Prefer the actual playlist window. Without it, seek only within contiguous buffered live media. */
export const seekWindow = (video: Playback, live: boolean, playlist?: SeekWindow): SeekWindow | undefined => {
  if (video.readyState < 1 || video.error) return
  const bounds = playlist ?? (live ? spanAt(video.buffered, video.currentTime) : { start: 0, end: video.duration })
  if (!bounds) return
  // A paused playhead may outlive its seekable span. Use the span that contains the sync point.
  const anchor = playlist && video.currentTime < playlist.start ? playlist.end : video.currentTime
  const span = live ? spanAt(video.seekable, anchor) : { start: 0, end: video.duration }
  if (!span) return
  const start = Math.max(span.start, bounds.start, 0)
  const end = Math.min(span.end, bounds.end)
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : undefined
}

/** Keep a paused frame if its buffer reaches the live playlist. Otherwise skip only the missing interval. */
export const resumeTarget = (video: Playback, playlist?: SeekWindow) => {
  if (!playlist || video.seeking || video.ended || video.currentTime >= playlist.start) return
  const range = seekWindow(video, true, playlist)
  if (!range) return
  const buffered = spanAt(video.buffered, video.currentTime)
  if (buffered && buffered.end + 0.1 >= range.start) return
  return Math.min(range.start + 0.1, range.end)
}

/** Recheck both bounds on each click. Use the live sync point and never seek across a missing span. */
export const replayTargets = (video: Playback, playlist?: SeekWindow) => {
  if ((!playlist && video.duration !== Infinity) || video.seeking || video.ended || video.error) return
  if (video.readyState < 2 && !(playlist && video.currentTime < playlist.start)) return
  const bounds = seekWindow(video, true, playlist)
  if (!bounds) return
  const time = video.currentTime
  const back = Math.max(time - 10, bounds.start + 0.1)
  const live = playlist ? bounds.end : bounds.end - 2.5
  const latest = spanAt(video.seekable, bounds.end)?.last && (playlist || spanAt(video.buffered, time)?.last)
  return {
    back: time - back >= 1 ? back : undefined,
    live: latest && live - time >= 1 ? live : undefined,
  }
}

/** Show elapsed media time without using wall clock time for a live broadcast. */
export const clock = (value: number) => {
  // MediaSource rounds to microseconds. Subtracting a segment timestamp can lose that last microsecond.
  const total = Number.isFinite(value) ? Math.max(0, Math.floor(value + 1e-6)) : 0
  const parts = [Math.floor(total / 60) % 60, total % 60]
  if (total >= 3600) parts.unshift(Math.floor(total / 3600))
  return parts.map((n, i) => i ? String(n).padStart(2, '0') : String(n)).join(':')
}
