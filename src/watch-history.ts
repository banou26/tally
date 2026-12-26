import { useLayoutEffect, useRef } from 'preact/hooks'
import { DEFAULT_PARTY_PATH, inviteFromHash } from '@banou/watch-together/invite'
import { collection, entryKey, type LibraryEntry, type SavedMoment } from './collection'
import { clock, seekWindow, type SeekWindow } from './replay'
import type { StreamControls } from './player/engine'
import { viewpointPosition } from './player/viewpoint'
import { browserRoute, fromRoute } from './routes'

const place = 'tally.place'

/** Where this visit left the recording counts more than the time in its link: after a reload, on the way back from another site and
 * in a tab that the browser had dropped. Fresh links, the mini player and history navigation inside Tally go where they say. */
export const initialRoute = (): { hash: string, seconds?: number, invite?: string | null } => {
  // /party without a fragment is a channel. Even an empty # is an attempted invitation.
  if (location.pathname === DEFAULT_PARTY_PATH && location.href.includes('#') && !location.hash.startsWith('#/')) {
    const invite = inviteFromHash(location.hash, location.origin) ?? null
    history.replaceState(null, '', '/')
    return { hash: invite ? '' : '#/unavailable', invite }
  }
  const hash = browserRoute()
  let seconds = history.state?.tallySeconds
  try {
    const [page, kept] = JSON.parse(sessionStorage.getItem(place) ?? '[]')
    if (page === hash) seconds = kept
  } catch { /* Browser storage is optional. */ }
  if (Number.isSafeInteger(seconds) && seconds >= 0 && seconds < 1e8) return { hash, seconds }
  return { hash }
}

/** The page already identifies the recording. Keep just a whole number of
 * seconds on that history entry, without changing the URL or adding a visit. */
export const useRecordingProgress = (hash: string, video?: HTMLVideoElement) => {
  useLayoutEffect(() => {
    if (!video || fromRoute(hash)?.kind !== 'video') return
    const events = new AbortController()
    const { signal } = events
    let last = -1
    const save = () => {
      if (location.hash !== hash || video.error || video.seeking || video.readyState < 2 || !Number.isFinite(video.currentTime)) return
      const seconds = video.ended ? 0 : Math.floor(video.currentTime)
      if (seconds === last || seconds < 0) return
      last = seconds
      try {
        const state = history.state
        if (state != null && (typeof state !== 'object' || Array.isArray(state))) return
        history.replaceState({ ...state, tallySeconds: seconds }, '')
        // A reload of FKN gives the app a new frame, and that one an empty history.
        if (window.top !== window) sessionStorage.setItem(place, JSON.stringify([hash, seconds]))
      } catch { /* A host can restrict history writes. Playback still works. */ }
    }
    video.addEventListener('timeupdate', () => {
      if (Math.abs(video.currentTime - last) >= 5) save()
    }, { signal })
    for (const name of ['pause', 'seeked', 'ended']) video.addEventListener(name, save, { signal })
    window.addEventListener('pagehide', save, { signal })
    document.addEventListener('visibilitychange', save, { signal })
    return () => events.abort()
  }, [hash, video])
}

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
    let saved: LibraryEntry | undefined
    let last = -1
    const record = (force: boolean) => {
      const current = latest.current
      if (!current || entryKey(current.target) !== key || video.error || !video.readyState) return
      if (!saved && video.paused && !video.played.length) return
      // The viewer can remove this entry or clear the history while it plays. Nothing brings it back until they open it again.
      if (saved && !collection.read().history.some(row => entryKey(row.target) === key)) return
      // A stream's title and picture can arrive after playback has started, and the streamer can change them.
      const same = current.title === saved?.title && current.avatar === saved?.avatar
      // Without a new frame there is nothing to note, and another device can be further along by now.
      if (saved && same && video.currentTime === last) return
      if (saved && !force && same && (current.target.kind !== 'video' || Math.abs(video.currentTime - last) < 10)) return
      collection.remember(atPosition(current, video.currentTime, video.duration, video.ended), !saved)
      last = video.currentTime
      saved = current
    }
    const flush = () => record(true)
    video.addEventListener('timeupdate', () => record(false), { signal })
    for (const event of ['playing', 'pause', 'seeked', 'ended']) video.addEventListener(event, flush, { signal })
    // Also when the tab closes. In the capture phase, so that the place is there before the library is saved.
    document.addEventListener('visibilitychange', flush, { signal, capture: true })
    record(false)
    return () => { events.abort(); if (saved) flush() }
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

/** A preview ends when the selected interval does, or when the viewer goes somewhere else. */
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
    // Not every jump is the viewer's: where the film stalls, hls.js moves it on by up to 0.3 s.
    if (video.currentTime > range.end + .5) stop()
  }, { signal })
  for (const event of ['pause', 'ended', 'emptied', 'error']) video.addEventListener(event, stop, { signal })
  void video.play().catch(stop)
  return () => controller.abort()
}
