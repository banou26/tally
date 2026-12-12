import type { RemoteVideoElement } from '@fkn/lib'

type LiveVideo = Pick<RemoteVideoElement,
  'currentTime' | 'duration' | 'buffered' | 'seekable' | 'ended' | 'seeking' | 'readyState' | 'error'>

const spanAt = (ranges: TimeRanges, current: number) => {
  for (let i = 0; i < ranges.length; i++) {
    const start = ranges.start(i)
    const end = ranges.end(i)
    if (Number.isFinite(start) && Number.isFinite(end) && start < end && start <= current && current <= end) {
      return { start, end, last: i === ranges.length - 1 }
    }
  }
}

/** Seek only in the contiguous live media under the playhead. Twitch can report 2^30 as the seekable end. */
export const replayTargets = (video: LiveVideo) => {
  if (video.duration !== Infinity || video.readyState < 2 || video.seeking || video.ended || video.error) return
  const time = video.currentTime
  const buffered = spanAt(video.buffered, time)
  const seekable = spanAt(video.seekable, time)
  if (!buffered || !seekable) return
  // Stay inside the oldest sample and leave some playback time while the next segment arrives.
  const back = Math.max(time - 10, Math.max(0, buffered.start, seekable.start) + 0.1)
  const live = Math.min(buffered.end, seekable.end) - 2.5
  return {
    back: time - back >= 1 ? back : undefined,
    live: buffered.last && seekable.last && live - time >= 1 ? live : undefined,
  }
}
