import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { StreamControls } from '../player/engine'
import { followsLive, replayTargets, seekWindow, type SeekWindow } from '../replay'
import { chatRows, waitingRows, type Row } from './history'

type Frame = {
  range: SeekWindow
  position: number
  lag: number
  paused: boolean
  live?: number
  stamp?: number
}

/** Allow one microsecond of MediaSource seek rounding before cutting off later chat. */
export const chatTimestamp = (seconds?: number) =>
  seconds != null && Number.isFinite(seconds) ? Math.floor(seconds * 1000 + 0.001) : undefined

const frameAt = (video: HTMLVideoElement, stream: StreamControls, following = true, event?: Event): Frame | undefined => {
  if (!stream.live || video.ended || !Number.isFinite(video.currentTime)) return
  const window = stream.window()
  const range = seekWindow(video, true, window)
  if (!range || video.readyState < 2 && !video.seeking && video.currentTime >= range.start) return
  const position = video.currentTime
  const lag = range.end - position
  const broadcast = stream.program?.broadcast(position)
  return {
    range, position, paused: video.paused, lag: followsLive(video, lag, following, event) ? 0 : lag,
    live: replayTargets(video, window)?.live,
    stamp: chatTimestamp(broadcast),
  }
}

/** ProgramClock.local can clamp to the live edge for party sync. A reaction requires the actual instant. */
export const reactionPosition = (stream: StreamControls, range: SeekWindow, sentAt?: number) => {
  if (sentAt == null || !Number.isFinite(sentAt) || !stream.live || !stream.program) return
  const position = stream.program.local(sentAt / 1000)
  if (position == null || !Number.isFinite(position) || position < range.start || position > range.end) return
  const check = stream.program.broadcast(position)
  if (check != null && Math.abs(check * 1000 - sentAt) < 1) return position
}

/** A hold records IDs only. Later removals and origin corrections still apply. */
export const rowsAt = (rows: Row[], stamp?: number, held?: ReadonlySet<string>) =>
  rows.filter(row => (!held || held.has(row.id)) && (stamp == null || row.sentAt != null && row.sentAt <= stamp))

/** Prefer the busiest five-second intervals, with at most one jump per interval. */
export const reactions = (rows: Row[], position: (sentAt: number) => number | undefined) => {
  const groups = new Map<number, { sentAt: number, position: number, count: number }>()
  for (const row of rows) {
    if (row.sentAt == null || row.removed || row.notice) continue
    const time = position(row.sentAt)
    if (time == null) continue
    const key = Math.floor(time / 5)
    const group = groups.get(key)
    if (!group || time < group.position) groups.set(key, { position: time, sentAt: row.sentAt, count: (group?.count ?? 0) + 1 })
    else group.count++
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || b.position - a.position)
    .slice(0, 3).sort((a, b) => a.position - b.position)
}

/** Only the publisher's clock can date the picture. Losing that clock freezes the last visible IDs. */
export const useChatTiming = (video: HTMLVideoElement | undefined, stream: StreamControls | undefined, sync: boolean, rows: Row[]) => {
  const [frame, setFrame] = useState<Frame>()
  const [choice, setChoice] = useState<boolean>()
  const [hold, setHold] = useState<Set<string>>()
  const last = useRef(new Set<string>())
  const [away, setAway] = useState(false)
  const positions = useMemo(() => new Map<number, number | undefined>(), [stream, frame?.range.start, frame?.range.end])
  const cache = useRef(positions)
  cache.current = positions
  useLayoutEffect(() => {
    if (!stream) return setFrame(undefined)
    // A collapsed room temporarily loses access to the video. Keep its last clock and held rows.
    if (!video) return
    setFrame(undefined)
    const check = (event?: Event) => setFrame(previous => {
      const next = frameAt(video, stream, !previous?.lag, event)
      if (previous && !next && stream.live && !video.error && !video.ended) {
        return previous.lag ? { ...previous, stamp: undefined, live: undefined } : previous
      }
      if (previous && next && previous.paused === next.paused && previous.range.start === next.range.start &&
        previous.range.end === next.range.end && !previous.lag && !next.lag && !!previous.stamp === !!next.stamp) return previous
      return next
    })
    check()
    const unsubscribe = stream.onChange?.(() => {
      cache.current.clear()
      check()
    })
    const events = ['timeupdate', 'progress', 'play', 'pause', 'seeking', 'seeked', 'loadeddata', 'ended', 'error']
    for (const event of events) video.addEventListener(event, check)
    return () => {
      unsubscribe?.()
      for (const event of events) video.removeEventListener(event, check)
    }
  }, [video, stream])

  const behind = !!frame?.lag
  useLayoutEffect(() => setChoice(undefined), [sync, behind, stream])
  useLayoutEffect(() => {
    setAway(false)
    if (!frame?.paused || !behind) return
    const timer = setTimeout(() => setAway(true), 30_000)
    return () => clearTimeout(timer)
  }, [frame?.paused, behind, stream])

  const delayed = behind && (choice ?? sync)
  const missing = delayed && frame?.stamp == null
  const stamp = delayed ? frame?.stamp : undefined
  const shown = rowsAt(rows, stamp, missing ? last.current : hold)
  useLayoutEffect(() => {
    if (!missing) last.current = new Set(shown.map(row => row.id))
  }, [rows, stamp, missing, hold])

  // Mapping every retained row reads the media ranges on every message. Reuse results only within this playlist.
  const position = (sentAt?: number) => {
    if (!stream?.program || !frame || sentAt == null) return
    if (!positions.has(sentAt)) {
      if (positions.size >= chatRows + waitingRows) positions.delete(positions.keys().next().value!)
      positions.set(sentAt, reactionPosition(stream, frame.range, sentAt))
    }
    return positions.get(sentAt)
  }
  const seek = useCallback((sentAt: number, resume = false) => {
    if (!video || !stream) return
    const current = frameAt(video, stream)
    const target = current && reactionPosition(stream, current.range, sentAt)
    if (target == null) return
    video.currentTime = target
    if (resume && video.paused) void video.play().catch(() => {})
  }, [video, stream])
  const goLive = () => {
    if (!video || !stream?.live) return
    const live = replayTargets(video, stream.window())?.live
    if (live == null) return
    video.currentTime = live
    if (video.paused) void video.play().catch(() => {})
    setHold(undefined)
  }

  return {
    frame, behind, delayed, missing, away, choice: setChoice, shown, position, seek, goLive,
    held: !!hold,
    /** Chat stands here, and later lines wait. Nothing while it follows the room. */
    moment: hold || missing ? shown.at(-1)?.sentAt : stamp,
    pause: () => setHold(new Set(shown.map(row => row.id))),
    resume: () => setHold(undefined),
  }
}
