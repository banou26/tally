import { useLayoutEffect, useRef } from 'preact/hooks'
import { collection, entryKey, type LibraryEntry, type SavedMoment } from './collection'
import { clock, seekWindow, type SeekWindow } from './replay'
import type { StreamControls } from './player/engine'
import { viewpointPosition } from './player/viewpoint'

/** Store recording positions on the canonical public destination only. Never attach a time to a live link. */
export const atPosition = (entry: LibraryEntry, time: number, duration: number, ended: boolean) => {
  const target = entry.target
  if (target.kind !== 'video' || !Number.isFinite(time) || time < 0) return entry
  const length = Number.isFinite(duration) && duration > 0 ? duration : undefined
  const finished = ended || (length && time >= length)
  return {
    ...entry, target: { ...target, seconds: finished ? 0 : Math.floor(time) },
    duration: length ? clock(length) : entry.duration,
    progress: finished ? 100 : length ? Math.min(99, Math.floor(time * 100 / length)) : undefined,
  }
}

/** The player survives minimization. Flush the last position before it releases its MediaSource. */
export const useWatchHistory = (entry: LibraryEntry | undefined, video?: HTMLVideoElement) => {
  const latest = useRef(entry)
  const key = entry && entryKey(entry.target)
  useLayoutEffect(() => { latest.current = entry }, [entry])
  useLayoutEffect(() => {
    if (!key || !video) return
    const events = new AbortController()
    const { signal } = events
    let started = false
    let last = -1
    const record = (force: boolean) => {
      const current = latest.current
      if (!current || entryKey(current.target) !== key || video.error || !video.readyState) return
      if (!started && video.paused && !video.played.length) return
      if (started && !force && (current.target.kind !== 'video' || Math.abs(video.currentTime - last) < 10)) return
      collection.remember(atPosition(current, video.currentTime, video.duration, video.ended), !started)
      last = video.currentTime
      started = true
    }
    const flush = () => record(true)
    video.addEventListener('timeupdate', () => record(false), { signal })
    for (const event of ['playing', 'pause', 'seeked', 'ended']) video.addEventListener(event, flush, { signal })
    record(false)
    return () => { events.abort(); if (started) flush() }
  }, [key, video])
}

/** A live time only has meaning within its own stream timeline or a positively matched broadcast clock. */
export const resolveMoment = (mark: SavedMoment, source: symbol, video: HTMLVideoElement, stream: StreamControls) => {
  if (!stream.live) return mark.entry.target.kind === 'video' ? mark : undefined
  const range = seekWindow(video, true, stream.window())
  if (!range || mark.entry.target.kind !== 'live') return
  const time = mark.broadcast != null ? viewpointPosition(video, stream, mark.broadcast) :
    mark.source === source ? mark.time : undefined
  if (time == null || time < range.start || time > range.end) return
  const end = mark.end == null ? undefined : time + mark.end - mark.time
  if (end != null && end > range.end) return
  return { ...mark, time, end }
}

/** A preview ends when the selected interval does, or when the viewer takes over the playhead. */
export const previewSelection = (video: HTMLVideoElement, range: SeekWindow, stopped: () => void) => {
  const controller = new AbortController()
  const { signal } = controller
  const stop = () => {
    if (signal.aborted) return
    controller.abort()
    stopped()
  }
  const check = () => {
    if (video.seeking) return
    if (video.currentTime >= range.end) {
      stop()
      video.pause()
    } else if (video.currentTime < range.start - .1) stop()
  }
  video.currentTime = range.start
  video.addEventListener('timeupdate', check, { signal })
  video.addEventListener('seeking', () => {
    if (Math.abs(video.currentTime - range.start) > .1) stop()
  }, { signal })
  for (const event of ['pause', 'ended', 'emptied', 'error']) video.addEventListener(event, stop, { signal })
  void video.play().catch(stop)
  return () => controller.abort()
}
