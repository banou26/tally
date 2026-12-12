import type { MediaFragment } from 'hls.js'
import type { SeekWindow } from '../replay'
import { retainedStart } from '../replay'

export const bufferLimits = { backBufferLength: 60, maxBufferLength: 18, maxMaxBufferLength: 32 }
const historySeconds = bufferLimits.backBufferLength

/** Move the existing budget ahead of a rewound playhead so incoming segments don't expire unread. */
export const shareBuffer = (config: typeof bufferLimits) => {
  let last = config.maxMaxBufferLength
  let ceiling = Infinity
  return (behind: number) => {
    if (!Number.isFinite(behind)) return
    // Respect any lower limit imposed by hls.js after a buffer quota error.
    if (config.maxMaxBufferLength < last) ceiling = Math.min(ceiling, config.maxMaxBufferLength)
    const ahead = Math.min(historySeconds, Math.max(0, Math.floor(behind)))
    config.backBufferLength = historySeconds - ahead
    config.maxBufferLength = Math.min(ceiling, bufferLimits.maxBufferLength + ahead)
    config.maxMaxBufferLength = Math.min(ceiling, bufferLimits.maxMaxBufferLength + ahead)
    last = config.maxMaxBufferLength
  }
}

type Timing = Pick<MediaFragment, 'sn' | 'cc' | 'start' | 'end' | 'programDateTime'>
type Segment = Timing & { gap?: boolean, rawProgramDateTime?: string | null }
type Stamp = Timing & { dated: boolean }
const adjacent = (a: Stamp, b: Stamp) => {
  if (a.sn + 1 !== b.sn || Math.abs(a.end - b.start) > 0.25) return false
  if (a.programDateTime == null || b.programDateTime == null) return a.cc === b.cc
  // A transport discontinuity can still carry continuous video. Require an explicit new timestamp there.
  if (a.cc !== b.cc && (a.cc + 1 !== b.cc || !b.dated)) return false
  return Math.abs(a.programDateTime + (a.end - a.start) * 1000 - b.programDateTime) < 250
}

/** Keep only timing data for the last continuous run. Never retain a fragment, URL or media bytes. */
export const liveHistory = () => {
  const maxSegments = 256
  let known: Stamp[] = []
  let retired: Stamp[] = []
  const update = (fragments: readonly Segment[]) => {
    const latest: Stamp[] = []
    for (let i = fragments.length - 1; i >= 0 && latest.length < maxSegments; i--) {
      const item = fragments[i]
      if (!item || item.gap) break
      const { sn, cc, start, end, programDateTime } = item
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) break
      const stamp = { sn, cc, start, end, programDateTime, dated: !!item.rawProgramDateTime }
      const next = latest.at(-1)
      if (next && !adjacent(stamp, next)) break
      latest.push(stamp)
    }
    latest.reverse()
    retired = []
    const first = latest[0]
    // A gap in the current list also rules out reaching anything before the list.
    if (first && latest.length === fragments.length) {
      const boundary = known.findIndex(item => adjacent(item, first))
      if (boundary >= 0) {
        retired = known.slice(Math.max(0, boundary + 1 + latest.length - maxSegments), boundary + 1)
          .filter(item => item.end > first.start - historySeconds)
      }
    }
    known = retired.concat(latest)
  }
  const extend = (video: Pick<HTMLVideoElement, 'currentTime' | 'buffered' | 'seekable'>, window: SeekWindow): SeekWindow => {
    if (!retired.length || window.start >= window.end) return window
    const local = retainedStart(video, window.start)
    if (local === undefined) return window
    const oldest = Math.max(local, retired[0]!.start, window.end - historySeconds)
    return oldest < window.start ? { start: oldest, end: window.end } : window
  }
  return { update, extend, get retired(): readonly Stamp[] { return retired } }
}
