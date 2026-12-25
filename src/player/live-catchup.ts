import type { Party } from '@banou/watch-together'
import { LIVE_EDGE_MARGIN_SEC } from '../replay'
import type { StreamControls } from './engine'

/** Temporary speed for a delay in either live feed. Never save it as the viewer's choice. */
export const liveCatchUpRate = 1.05

/** In seconds. The way back takes twenty times as long. */
const longestHiccup = 30

/** Keep the selected latency and a continuous buffer. Avoid toggling speed on small timing fluctuations.
 * A longer delay is made up for only when it came by itself. */
export const shouldCatchUp = (delay: number, ahead: number, active: boolean, chosen: boolean) =>
  delay < (chosen ? LIVE_EDGE_MARGIN_SEC : longestHiccup) && delay > (active ? 0.15 : 0.5) && ahead >= (active ? 1 : 1.5)

/** Only the continuous range containing the playhead can sustain faster playback. */
export const bufferedAhead = (video: HTMLVideoElement) => {
  const ranges = video.buffered
  const time = video.currentTime
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= time && ranges.end(i) > time) return ranges.end(i) - time
  }
  return 0
}

/** Own only the temporary live rate. A manual speed change or a shared playback clock takes priority. */
export const attachLiveCatchUp = (video: HTMLVideoElement, stream: StreamControls, party: Pick<Party, 'getState' | 'subscribe'>) => {
  const stop = new AbortController()
  let active = false
  // Whether the viewer paused or went back to get here. A player that starts far behind was put there.
  let chosen = true
  let last = 0
  // Some engines round the rate to a single-precision float.
  const ours = () => active && Math.abs(video.playbackRate - liveCatchUpRate) < 0.00001
  const reset = () => {
    if (ours()) video.playbackRate = 1
    active = false
  }
  const shared = () => {
    const { status } = party.getState()
    return status === 'active' || status === 'joining'
  }
  const update = () => {
    last = video.currentTime
    if (!stream.live || stream.previewLow || video.paused || video.seeking || video.ended || video.error || video.readyState < 3 ||
      shared() || (video.playbackRate !== 1 && !ours())) return reset()
    const { latency, targetLatency } = stream.metrics?.() ?? {}
    if (latency == null || targetLatency == null || targetLatency <= 0) return reset()
    const delay = latency - targetLatency
    if (delay < LIVE_EDGE_MARGIN_SEC) chosen = false
    if (!shouldCatchUp(delay, bufferedAhead(video), active, chosen)) return reset()
    if (!active) {
      video.playbackRate = liveCatchUpRate
      active = true
    }
  }

  // hls.js updates its estimate of the moving edge on timeupdate, between playlist reloads.
  video.addEventListener('timeupdate', update, { signal: stop.signal })
  for (const name of ['waiting', 'pause', 'seeking', 'ended', 'error', 'emptied']) {
    video.addEventListener(name, reset, { signal: stop.signal })
  }
  video.addEventListener('pause', () => { chosen = true }, { signal: stop.signal })
  // The player itself only ever jumps forward, over a hole.
  video.addEventListener('seeking', () => { chosen ||= video.currentTime < last }, { signal: stop.signal })
  const offParty = party.subscribe(() => { if (shared()) reset() })
  const offStream = stream.onChange?.(() => { if (!stream.live) reset() })
  return () => {
    stop.abort()
    offParty()
    offStream?.()
    reset()
  }
}
