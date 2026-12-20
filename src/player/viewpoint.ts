import { seekWindow } from '../replay'
import type { StreamControls } from './engine'

/** Only a shared instant within today's playable span may move a new feed away from live. */
export const viewpointPosition = (video: Parameters<typeof seekWindow>[0], stream: StreamControls, broadcast: number) => {
  if (!stream.live || !stream.program || !Number.isFinite(broadcast)) return
  const position = stream.program.local(broadcast)
  const range = seekWindow(video, true, stream.window())
  if (!range || position === undefined || position < range.start || position > range.end) return
  // ProgramClock.local can clamp to the local sync point. Don't substitute a different frame.
  const mapped = stream.program.broadcast(position)
  if (mapped !== undefined && Math.abs(mapped - broadcast) < .001) return position
}
