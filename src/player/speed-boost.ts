import { seekWindow } from '../replay'

export const LONG_PRESS_DELAY_MS = 350
export const LONG_PRESS_MOVE_SLOP_PX = 10
export const LONG_PRESS_SPEED = 2
export const LIVE_EDGE_MARGIN_SEC = 5
export const LIVE_EDGE_STOP_SEC = 1.5
export const CLICK_SUPPRESS_MS = 400

type SpeedVideo = Parameters<typeof seekWindow>[0] & Pick<HTMLVideoElement, 'paused' | 'ended' | 'playbackRate'>

/** Remaining seconds behind the live seek edge, or undefined when unavailable or non-live. */
export const liveMargin = (video: SpeedVideo, live: boolean, liveWindow: ReturnType<typeof seekWindow>) => {
  if (!live) return
  const range = seekWindow(video, true, liveWindow)
  if (!range || !Number.isFinite(video.currentTime)) return
  return range.end - video.currentTime
}

/** Allow hold-to-2x speed boost on non-live playback or live streams at least 5 seconds behind edge. */
export const canStartSpeedBoost = (video: SpeedVideo, live: boolean, liveWindow: ReturnType<typeof seekWindow>) => {
  if (video.paused || video.ended) return false
  if (!live) return true
  const margin = liveMargin(video, true, liveWindow)
  return margin !== undefined && margin >= LIVE_EDGE_MARGIN_SEC
}

/** Stop an active hold-to-2x boost when playback pauses, ends, or catches up near the live edge. */
export const shouldStopSpeedBoost = (video: SpeedVideo, live: boolean, liveWindow: ReturnType<typeof seekWindow>) => {
  if (video.paused || video.ended) return true
  if (!live) return false
  const margin = liveMargin(video, true, liveWindow)
  return margin === undefined || margin <= LIVE_EDGE_STOP_SEC
}

type SpeedBoostOptions = {
  video: SpeedVideo
  live: () => boolean
  window: () => ReturnType<typeof seekWindow>
  onChange: (active: boolean) => void
  now?: () => number
}

/** Manage pointer hold-to-2x speed boost, movement cancellation, live-edge guard, and click suppression. */
export const createSpeedBoostController = ({
  video,
  live,
  window: liveWindow,
  onChange,
  now = () => performance.now(),
}: SpeedBoostOptions) => {
  let pending: { id: number, x: number, y: number, timer: ReturnType<typeof setTimeout> } | undefined
  let activeId: number | undefined
  let savedRate: number | undefined
  let suppressUntil = -Infinity
  let disposed = false

  const clearPending = () => {
    if (!pending) return
    clearTimeout(pending.timer)
    pending = undefined
  }

  const endBoost = (suppress: boolean) => {
    clearPending()
    if (activeId === undefined) return
    activeId = undefined
    const restore = savedRate ?? 1
    savedRate = undefined
    if (video.playbackRate === LONG_PRESS_SPEED) video.playbackRate = restore
    if (suppress) suppressUntil = now() + CLICK_SUPPRESS_MS
    onChange(false)
  }

  const pointerDown = (event: { isPrimary: boolean, button: number, pointerId: number, clientX: number, clientY: number }) => {
    if (disposed || !event.isPrimary || event.button !== 0 || pending || activeId !== undefined) return
    if (!canStartSpeedBoost(video, live(), liveWindow())) return
    const id = event.pointerId
    const x = event.clientX
    const y = event.clientY
    const timer = setTimeout(() => {
      if (disposed || pending?.id !== id) return
      pending = undefined
      if (!canStartSpeedBoost(video, live(), liveWindow())) return
      savedRate = Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1
      activeId = id
      video.playbackRate = LONG_PRESS_SPEED
      onChange(true)
    }, LONG_PRESS_DELAY_MS)
    pending = { id, x, y, timer }
  }

  const pointerMove = (event: { pointerId: number, clientX: number, clientY: number }) => {
    if (!pending || pending.id !== event.pointerId) return
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > LONG_PRESS_MOVE_SLOP_PX) clearPending()
  }

  const pointerEnd = (pointerId?: number) => {
    if (pending && (pointerId === undefined || pending.id === pointerId)) clearPending()
    if (activeId !== undefined && (pointerId === undefined || activeId === pointerId)) endBoost(true)
  }

  const onTimeUpdate = () => {
    if (activeId !== undefined && shouldStopSpeedBoost(video, live(), liveWindow())) endBoost(false)
  }

  const shouldSuppressClick = () => now() <= suppressUntil

  const active = () => activeId !== undefined

  const dispose = () => {
    disposed = true
    endBoost(false)
  }

  return { pointerDown, pointerMove, pointerEnd, onTimeUpdate, shouldSuppressClick, active, dispose }
}
