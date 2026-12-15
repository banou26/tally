import type { DateRange, Fragment } from 'hls.js'

type Marker = Pick<DateRange, 'class' | 'startDate' | 'endDate' | 'plannedDuration'>
type Segment = Pick<Fragment, 'programDateTime' | 'duration' | 'title'>

/** A rolling playlist can contain completed and future breaks at once. Match the actual playing fragment. */
export const breakSegment = (segment: Segment, ranges: Record<string, Marker | undefined>) => {
  const time = segment.programDateTime
  if (time == null || !Number.isFinite(time) || !Number.isFinite(segment.duration) ||
    segment.duration <= 0 || segment.title?.trim().toLowerCase() === 'live') return false
  // Compare the midpoint to allow small rounding differences between the programme and break clocks.
  const middle = time + segment.duration * 500
  return Object.values(ranges).some(range => {
    if (range?.class !== 'twitch-stitched-ad') return false
    const start = range.startDate.getTime()
    const end = range.endDate?.getTime() ?? start + (range.plannedDuration ?? 0) * 1000
    return middle >= start && middle < end
  })
}

/** A date range alone cannot start a decoder. Require a matching imminent media fragment. */
export const breakAhead = (position: number, fragments: readonly (Segment & Pick<Fragment, 'start' | 'gap'>)[],
  ranges: Record<string, Marker | undefined>) => {
  for (const part of fragments) {
    if (!part || part.start <= position) continue
    if (part.gap || part.start - position > 2.5) return false
    if (breakSegment(part, ranges)) return true
  }
  return false
}

export type BreakReport = {
  state: 'ad_detected' | 'alternate_playing' | 'original_fallback' | 'original_restored'
  switchMs?: number
  offset?: number
  audio?: boolean
  reason?: string
}

type Rendition = { width: number, height: number, frameRate?: number, bitrate: number, audioCodec?: string, videoCodec?: string }
const family = (codec: string) => codec.trim().split('.')[0]?.toLowerCase()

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
