import Hls, { type BufferCodecsData } from 'hls.js'
import { recordingPosition } from './breaks'
import type { StreamControls } from './engine'

/** hls.js reports a single audio,video pair for multiplexed fMP4 and separate tracks for TS. */
export const bufferCodecs = (data: BufferCodecsData) => {
  const [audio, video] = data.audiovideo?.codec?.split(',') ?? []
  return { audio: data.audio?.codec ?? audio?.trim(), video: data.video?.codec ?? video?.trim() }
}

/** Choose the fallback latency before hls.js selects the first fragment, which precedes LEVEL_UPDATED. */
export class LiveHls extends Hls {
  syncDistance() {
    // TARGETDURATION can be 6s for an entire playlist of 2s segments. Updating the fallback
    // count at runtime still gives the publisher's explicit PART-HOLD-BACK or HOLD-BACK priority.
    const details = this.latestLevelDetails
    const max = details?.targetduration
    const typical = details?.averagetargetduration
    const ratio = details?.live && max && max > 0 && typical && Number.isFinite(typical) && typical > 0 &&
      details.fragments.length >= 3 && !details.partTarget ? Math.min(1, typical / max) : 1
    // The live point is always at least one advertised segment from the edge.
    this.config.liveSyncDurationCount = Math.max(1, 3 * ratio) + (this.lowLatencyMode ? 0 : 2 * ratio)
  }

  override get liveSyncPosition() {
    this.syncDistance()
    return super.liveSyncPosition
  }
}

/** A running recording grows in long steps. The broadcast's own clock tells where to start in it, not its end. */
export class RecordingHls extends Hls {
  stream?: Pick<StreamControls, 'elapsed'>

  override get liveSyncPosition() {
    const end = this.latestLevelDetails?.edge
    // Once it plays, hls.js has no reason to move it.
    if (end == null || this.media?.played.length) return null
    const broadcast = this.stream?.elapsed
    return recordingPosition(end, broadcast?.end, broadcast && broadcast.end - broadcast.now)
  }
}
