import { clock, seekWindow, type SeekWindow } from '../replay'
import type { StreamControls } from './engine'
import { parseTimestamp } from './download'

/** Keep partially typed timestamps separate from bounds that can actually be previewed or saved. */
export type RangeDraft = { start: string, end: string }

/** Whole-second handles include a recording's fractional last segment, but never pass a live edge. */
export const recordingBounds = (duration: number): SeekWindow => ({ start: 0, end: Math.ceil(duration) })

/** A private live clip may only use contiguous media already kept around this playhead. */
export const bufferedWindow = (video: Parameters<typeof seekWindow>[0], stream: StreamControls): SeekWindow | undefined => {
  if (!stream.live) return
  const range = seekWindow(video, true, stream.window())
  if (!range) return
  for (let i = 0; i < video.buffered.length; i++) {
    const left = video.buffered.start(i)
    const right = video.buffered.end(i)
    if (video.currentTime < left || video.currentTime > right) continue
    const start = Math.ceil(Math.max(left, range.start))
    const end = Math.floor(Math.min(right, range.end))
    if (end > start) return { start, end }
  }
}

/** Place a new cut just before the playhead. At the start of a stream take the first seconds. */
export const rangeAt = (bounds: SeekWindow, playhead?: number, duration = 30): SeekWindow => {
  if (playhead === undefined || !Number.isFinite(playhead)) return bounds
  const end = Math.min(bounds.end, Math.max(bounds.start + duration, Math.floor(playhead)))
  return { start: Math.max(bounds.start, end - duration), end }
}

/** Preserve the left handle when applying a preset unless the end of the recording gets in the way. */
export const resizeRange = (bounds: SeekWindow, start: number, duration: number) =>
  rangeAt(bounds, start + duration, duration)

/** Center shorter recording selections in a stable editing window with space on each side. */
export const zoomRange = (bounds: SeekWindow, cut: SeekWindow, minimum = 110) => {
  const span = Math.min(bounds.end - bounds.start, Math.max(minimum, Math.ceil((cut.end - cut.start) * 2.5)))
  const start = Math.max(bounds.start, Math.min(bounds.end - span, Math.round((cut.start + cut.end - span) / 2)))
  return { start, end: start + span }
}

/** Display whole seconds in the same notation as the player. */
export const rangeDraft = ({ start, end }: SeekWindow): RangeDraft => ({ start: clock(start), end: clock(end) })

/** An invalid draft never silently expands to the full recording or skips an expired live point. */
export const readRange = (draft: RangeDraft, bounds: SeekWindow): { cut?: SeekWindow, error?: string } => {
  const start = parseTimestamp(draft.start)
  const end = parseTimestamp(draft.end)
  if (start === undefined || end === undefined) return { error: 'Use HH:MM:SS or MM:SS timestamps.' }
  if (start >= end) return { error: 'Start time must be before end time.' }
  if (start < bounds.start || end > bounds.end) return { error: 'Choose times between ' + clock(bounds.start) + ' and ' + clock(bounds.end) + '.' }
  return { cut: { start, end } }
}

/** Estimate bytes from the selected segments' duration and the advertised bitrate, if known. */
export const rangeBytes = (seconds: number, bitrate?: number) => {
  if (!bitrate || bitrate <= 0 || !Number.isFinite(bitrate) || seconds <= 0 || !Number.isFinite(seconds)) return
  const bytes = seconds * bitrate / 8
  return Number.isFinite(bytes) ? bytes : undefined
}
