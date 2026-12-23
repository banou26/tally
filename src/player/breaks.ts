import type { DateRange, Fragment } from 'hls.js'
import { delay } from '../delay'
import { MediaError } from './request'

type Marker = Pick<DateRange, 'class' | 'startDate' | 'endDate' | 'plannedDuration'>
type BreakRange = { start: number, end: number }
type Segment = Pick<Fragment, 'programDateTime' | 'duration' | 'title'>
type PlaylistSegment = Segment & Pick<Fragment, 'start' | 'gap'>
const decisionWindow = 5

/** Retry an interrupted preview request once. Never repeat a refusal or a server cooldown. */
export const previewRequest = async <T>(read: () => Promise<T>, signal: AbortSignal) => {
  try { return await read() } catch (error) {
    if (!(error instanceof MediaError ? error.temporary : error instanceof TypeError)) throw error
    // Playlist and playback lookups share a cache key for one second.
    await delay(error instanceof MediaError ? 1000 - Date.now() % 1000 : 100, signal)
    return read()
  }
}

/** A rolling playlist can contain completed and future breaks at once. Match the actual playing fragment. */
export const breakRange = (segment: Segment, ranges: Record<string, Marker | undefined>, previous?: BreakRange) => {
  const time = segment.programDateTime
  if (time == null || !Number.isFinite(time) || !Number.isFinite(segment.duration) ||
    segment.duration <= 0 || segment.title?.trim().toLowerCase() === 'live') return
  // Compare the midpoint to allow small rounding differences between the programme and break clocks.
  const middle = time + segment.duration * 500
  if (previous && middle >= previous.start && middle < previous.end) return previous
  for (const range of Object.values(ranges)) {
    if (range?.class !== 'twitch-stitched-ad') continue
    const start = range.startDate.getTime()
    const end = range.endDate?.getTime() ?? start + (range.plannedDuration ?? 0) * 1000
    if (Number.isFinite(end) && middle >= start && middle < end) return { start, end }
  }
}

/** A playing preview can bridge short live runs. New lookups still require an imminent marked fragment. */
export const breakAhead = (position: number, fragments: readonly PlaylistSegment[],
  ranges: Record<string, Marker | undefined>, active?: BreakRange) => {
  const horizon = active ? decisionWindow : 2.5
  for (const part of fragments) {
    if (!part || part.start <= position) continue
    if (part.gap || part.start - position > horizon) return false
    if (breakRange(part, ranges, active)) return true
  }
  return false
}

/** Return the last fragment's broadcast timestamp in ms only when a continuous run of live
 * fragments ends inside the known break before the five-second lookahead is complete. */
export const pendingLiveEdge = (position: number, time: number | undefined, fragments: readonly PlaylistSegment[],
  active?: BreakRange) => {
  if (!active || time == null || !Number.isFinite(time) || time * 1000 < active.start) return
  const last = fragments.at(-1)
  if (!last || last.programDateTime == null) return
  const ahead = last.start + last.duration - position
  if (!(ahead > 0 && ahead <= decisionWindow) || last.programDateTime + last.duration * 1000 >= active.end) return
  let covered = position
  for (const part of fragments) {
    if (!part) return
    if (part.start + part.duration <= position) continue
    if (part.gap || part.title?.trim().toLowerCase() !== 'live' || part.programDateTime == null ||
      !Number.isFinite(part.programDateTime) || !Number.isFinite(part.start) || part.start > covered + 0.1 ||
      !Number.isFinite(part.duration) || part.duration <= 0 ||
      Math.abs(part.programDateTime / 1000 - time - (part.start - position)) > 0.1) return
    covered = part.start + part.duration
  }
  return last.programDateTime
}

export type BreakReport = {
  state: 'ad_detected' | 'alternate_playing' | 'original_fallback' | 'original_restored'
  switchMs?: number
  offset?: number
  audio?: boolean
  reason?: string
}

/** A decision that reached the screen stays put through short gaps, including a fallback after a switch. */
export const keepBreakChoice = (report?: BreakReport) => report?.state === 'alternate_playing' ||
  (report?.state === 'original_fallback' && report.switchMs != null)

/** A decoder can advance past a dated playlist before it signals waiting. Only hold a playing
 * preview at that edge, without extrapolating a timestamp or starting a new lookup. */
export const refillingAtEdge = (position: number, last: Pick<Fragment, 'end' | 'gap' | 'programDateTime'>,
  seeking: boolean, report?: BreakReport) =>
  !seeking && report?.state === 'alternate_playing' && !last.gap && Number.isFinite(last.programDateTime) &&
  position >= last.end && position - last.end <= 0.5

// Twitch adds ten seconds to a running recording at a time, up to fourteen after they were live.
// Each step also has to be noticed and downloaded before the picture gets there.
const recordingDelay = 18

/** Where to play a running recording, in its own seconds: the viewer's own moment, or as close to the live point as it can go on. */
export const recordingPosition = (end: number, broadcast?: { now: number, end: number }) => {
  const late = broadcast ? broadcast.end - end : NaN
  // A broadcast that dropped out for a while counts on, its recording does not. Then only the recording's own end is left.
  return Math.max(0, broadcast && late > -5 && late < 15 ? Math.min(broadcast.now, broadcast.end - recordingDelay) : end - recordingDelay)
}

type Rendition = { width: number, height: number, frameRate?: number, bitrate: number, audioCodec?: string, videoCodec?: string }
const family = (codec: string) => codec.trim().split('.')[0]?.toLowerCase()

/** Only a primary rendition with a known audio track needs a matching soundtrack. */
export const hasStreamAudio = (codecs?: string) => /mp4a|opus|ac-3|ec-3/i.test(codecs ?? '')

/** Two independent decoders may use different levels of the same codec. */
export const compatibleCodecs = (primary: string | undefined, video?: string, audio?: string) => {
  if (!primary) return true
  const expected = primary.split(',').map(family)
  return (!video || expected.includes(family(video))) && (!audio || expected.includes(family(audio)))
}

/** Stay within the simultaneous stream's small-picture budget. Prefer an exact frame rate at equal size. */
export const pictureLevels = <T extends Rendition>(levels: T[], primary?: string, rate?: number) =>
  levels.filter(level => level.width > 0 && level.width <= 640 && level.height > 0 && level.height <= 360 &&
    compatibleCodecs(primary, level.videoCodec, level.audioCodec))
    .sort((a, b) => b.height - a.height ||
      (rate ? Math.abs((a.frameRate ?? 0) - rate) - Math.abs((b.frameRate ?? 0) - rate) : 0) ||
      a.bitrate - b.bitrate)

/** Local clocks and sequence numbers are unrelated. Map a real broadcast time into one non-gap fragment. */
export const picturePosition = (time: number | undefined,
  fragments: readonly Pick<Fragment, 'programDateTime' | 'start' | 'duration' | 'title' | 'gap'>[]) => {
  if (time == null || !Number.isFinite(time)) return
  let result: number | undefined
  for (const fragment of fragments) {
    if (fragment.programDateTime == null || fragment.gap) continue
    const offset = time - fragment.programDateTime / 1000
    if (!(offset >= 0 && offset < fragment.duration)) continue
    // A discontinuity can assign the same broadcast time twice.
    if (result != null || fragment.title?.trim().toLowerCase() !== 'live') return
    result = fragment.start + offset
  }
  return result
}

/** Accept only a short startup delay that actually elapsed and fits a single continuous, already buffered range. */
export const bufferedSoundDelay = (
  age: number, delay: number, at: number, target: number | undefined, ranges: TimeRanges, initialOffset = 0,
) => {
  // An already aligned picture can start slightly behind (a negative offset).
  const addedDelay = delay + initialOffset
  if (delay <= 1.25 || delay > 2.5 || age > 3 || addedDelay > age + 0.2 ||
    !Number.isFinite(initialOffset) || Math.abs(initialOffset) > 1.25 ||
    target == null || Math.abs(target - at - delay) > 0.1) return false
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= at && target < ranges.end(i)) return true
  }
  return false
}

/** After alignment, compare the two playing frames. The next target can be just beyond the
 * last advertised fragment while the currently decoded picture is still in sync. */
export const pictureOffset = (time: number | undefined, position: number,
  fragments: readonly Pick<Fragment, 'programDateTime' | 'start' | 'duration' | 'title' | 'gap'>[]) => {
  if (time == null || !Number.isFinite(time)) return
  const current = fragments.find(f => position >= f.start && position < f.start + f.duration)
  if (!current || current.gap || current.programDateTime == null || !Number.isFinite(current.programDateTime) ||
    current.title?.trim().toLowerCase() !== 'live') return
  return current.programDateTime / 1000 + (position - current.start) - time
}
