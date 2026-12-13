import type { DateRange, Fragment } from 'hls.js'

type Marker = Pick<DateRange, 'class' | 'startDate' | 'endDate' | 'plannedDuration'>
type Segment = Pick<Fragment, 'programDateTime' | 'duration' | 'title'>

/** A rolling playlist can contain completed and future breaks at once. Match the actual playing fragment. */
export const breakSegment = (segment: Segment, ranges: Record<string, Marker | undefined>) => {
  const time = segment.programDateTime
  if (time == null || segment.title?.trim().toLowerCase() === 'live') return false
  // Compare the midpoint to allow small rounding differences between the programme and break clocks.
  const middle = time + segment.duration * 500
  return Object.values(ranges).some(range => {
    if (range?.class !== 'twitch-stitched-ad') return false
    const start = range.startDate.getTime()
    const end = range.endDate?.getTime() ?? start + (range.plannedDuration ?? 0) * 1000
    return middle >= start && middle < end
  })
}
