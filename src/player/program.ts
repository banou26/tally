import type { SeekWindow } from '../replay'

type Segment = { start: number, end: number, programDateTime: number | null, gap?: boolean }

/** Map between local media seconds and the publisher's UTC seconds using the current playlist. `live` is where the live point is by now:
 * the end of the window can stand still for two seconds and then move on by two, and a guest who is kept there jumps with it. */
export const programClock = (segments: () => readonly Segment[], window: () => SeekWindow | undefined, live = () => 0) => ({
  broadcast: (position: number) => {
    const range = window()
    if (!range || position < range.start) return
    const part = segments().find(item => item && !item.gap && position >= item.start && position < item.end)
    if (part?.programDateTime == null || !Number.isFinite(part.programDateTime)) return
    return part.programDateTime / 1000 + (position - part.start)
  },
  local: (broadcast: number) => {
    const range = window()
    if (!range || !Number.isFinite(broadcast)) return
    // The timestamps on either side of a discontinuity can be unrelated. Never extrapolate.
    for (const part of segments()) {
      if (!part || part.gap || part.programDateTime == null) continue
      const offset = broadcast - part.programDateTime / 1000
      const position = part.start + offset
      // Two playlists can contain the same frame but recommend slightly different live positions.
      if (offset >= 0 && position < part.end && position >= range.start) return Math.min(Math.max(range.end, live()), position)
    }
  },
})

/** Available only when HLS declares real program timestamps for the live broadcast. */
export type ProgramClock = ReturnType<typeof programClock>
