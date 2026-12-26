import Hls, { type BufferCodecsData, type HlsConfig, type LevelDetails } from 'hls.js'
import { breakRange, recordingPosition } from './breaks'
import type { StreamControls } from './engine'

/** hls.js reports a single audio,video pair for multiplexed fMP4 and separate tracks for TS. */
export const bufferCodecs = (data: BufferCodecsData) => {
  const [audio, video] = data.audiovideo?.codec?.split(',') ?? []
  return { audio: data.audio?.codec ?? audio?.trim(), video: data.video?.codec ?? video?.trim() }
}

/** Choose the fallback latency before hls.js selects the first fragment, which precedes LEVEL_UPDATED. */
export class LiveHls extends Hls {
  /** The last playlist that ended with the broadcast itself. */
  private broadcast?: LevelDetails

  constructor(config?: Partial<HlsConfig>) {
    super(config)
    this.on(Hls.Events.LEVEL_UPDATED, (_, { details }) => {
      const last = details.fragments.at(-1)
      if (!last || !breakRange(last, details.dateRanges)) this.broadcast = details
    })
    // hls.js would place a quality it returns to by the number of pieces since its old playlist, seconds off once a commercial with pieces
    // of another length lay between. Without that playlist it goes by the cuts and dates of the one that just played.
    this.on(Hls.Events.LEVEL_SWITCHING, (_, { level }) => {
      const next = this.levels[level]
      if (next?.details?.live && next.details !== this.latestLevelDetails) next.details = undefined
    })
  }

  /** Where the broadcast is by now. Twitch lists a commercial four seconds or more before its time. Whoever followed the end of the
   * playlist would be called late during a break, and stand too close to that end once the broadcast is listed again. */
  private get broadcastEdge() {
    const { broadcast, latestLevelDetails: list } = this
    if (!list) return Infinity
    const edge = list.edge + list.age
    // After hours of sleep hls.js can place the playlist far from where the old one would be by now.
    return broadcast ? Math.min(edge, Math.max(broadcast.edge + broadcast.age, list.edge - 2 * list.targetduration)) : edge
  }

  /** Where the live point is by now. With low latency on, `liveSyncPosition` stands still from one playlist to the next. */
  get livePoint() { return this.broadcastEdge - (this.targetLatency ?? 0) }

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
    const position = super.liveSyncPosition
    return position && Math.min(position, this.livePoint)
  }

  override get latency() { return Math.min(super.latency, this.broadcastEdge - (this.media?.currentTime ?? 0)) }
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
