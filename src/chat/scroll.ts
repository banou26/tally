import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Row } from './history'

type Anchor = { row: Element, offset: number }

// The room keeps only 300 rows. Either end can move independently, so a change in
// scrollHeight cannot tell us how far the line being read has moved.
const readingPosition = (list: HTMLElement): Anchor[] => {
  const rows = list.children
  const { top, height } = list.getBoundingClientRect()
  let start = 0
  let end = rows.length
  while (start < end) {
    const middle = (start + end) >> 1
    if (rows[middle]!.getBoundingClientRect().bottom <= top + height / 2) start = middle + 1
    else end = middle
  }
  const row = rows[start] ?? list.lastElementChild
  if (!row) return []
  const nearby = row.nextElementSibling ?? row.previousElementSibling
  return (nearby ? [row, nearby] : [row]).map(row => ({ row, offset: row.getBoundingClientRect().top - top }))
}

/** Follow the live end or preserve a visible row while edits, moderation and new messages continue. */
export const useChatScroll = (reverse: boolean, pauseHover: boolean, paused = false) => {
  const feed = useRef<HTMLDivElement>(null)
  const [follow, setFollow] = useState(true)
  const [hovering, setHovering] = useState(false)
  const held = paused || !follow || (pauseHover && hovering)
  const anchors = useRef<Anchor[]>([])
  const position = useRef({ top: 0, width: 0, height: 0 })
  const jump = () => {
    setHovering(false)
    setFollow(true)
  }

  const sync = useCallback(() => {
    const list = feed.current
    if (!list?.clientHeight) return
    const { clientHeight: height, clientWidth: width, scrollTop: top } = list
    const previous = position.current
    const limit = list.scrollHeight - height
    const anchor = held && anchors.current.find(item => item.row.parentElement === list)
    const shift = anchor ? anchor.row.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset : 0
    // A pending wheel or key scroll moves the row too. Native anchoring during
    // rollover can instead change scrollTop while leaving the row in place.
    if (height === previous.height && width === previous.width && Math.abs(top - Math.min(previous.top, limit)) > 1 &&
      (!anchor || Math.abs(shift) > 1)) return
    if (!held) {
      anchors.current = []
      list.scrollTop = reverse ? 0 : limit
    } else {
      if (Math.abs(shift) >= 0.5) list.scrollTop = top + shift
      if (!anchor || anchor !== anchors.current[0]) anchors.current = readingPosition(list)
    }
    position.current = { top: list.scrollTop, width, height }
  }, [held, reverse])

  useLayoutEffect(jump, [reverse])
  useLayoutEffect(sync)
  useLayoutEffect(() => {
    const list = feed.current!
    const observer = new ResizeObserver(sync)
    observer.observe(list)
    // A GIF gets its height only once it has loaded, after its message.
    list.addEventListener('load', sync, true)
    return () => {
      observer.disconnect()
      list.removeEventListener('load', sync, true)
    }
  }, [sync])

  const onScroll = () => {
    const list = feed.current!
    const last = position.current
    // Ignore our own anchor adjustment and layout events that precede the resize observer.
    if (list.scrollTop === last.top || list.clientWidth !== last.width || list.clientHeight !== last.height) return
    last.top = list.scrollTop
    const atEnd = reverse ? list.scrollTop < 30 : list.scrollHeight - list.scrollTop - list.clientHeight < 30
    anchors.current = paused || !atEnd || (pauseHover && hovering) ? readingPosition(list) : []
    setFollow(atEnd)
  }
  return { feed, follow, held, jump, setHovering, onScroll }
}

/**
 * The lines of a chat stay as they are drawn from a press anywhere on the page until its click has come, a second at most. Otherwise a line
 * moves away between pressing and releasing, and in a busy room most clicks on a name hit nothing. Safari on an iPhone goes further: a tap
 * anywhere on the page brings no click when something that can be pressed appears meanwhile, such as a new line with its name, or a time
 * that becomes a button. In a busy room that took 18 of 50 taps on the player (iOS 26.5).
 */
export const useStill = <T>(lines: T) => {
  const [pressed, setPressed] = useState(false)
  const drawn = useRef(lines)
  if (!pressed) drawn.current = lines
  useLayoutEffect(() => {
    const stop = new AbortController()
    let timer: number | undefined
    const release = (milliseconds: number) => {
      clearTimeout(timer)
      timer = window.setTimeout(setPressed, milliseconds, false)
    }
    const press = () => {
      setPressed(true)
      // Safari waits for a timer of up to 400 ms that a touch sets, and for what it draws. So this one is longer.
      release(1000)
    }
    window.addEventListener('pointerdown', press, { capture: true, signal: stop.signal })
    window.addEventListener('click', () => release(0), { capture: true, signal: stop.signal })
    return () => {
      stop.abort()
      clearTimeout(timer)
    }
  }, [])
  return drawn.current
}

/** Record only the IDs at the picture when reading stops. Filtered or deleted
 * messages must not hide the boundary, and late history is never unread. */
export const useUnreadBreak = (timeline: readonly Row[], visible: readonly Row[], paused: boolean) => {
  const [hidden, setHidden] = useState(document.hidden)
  const [seen, setSeen] = useState<Set<string>>()
  const away = hidden || paused
  useLayoutEffect(() => {
    const change = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])
  const first = seen ? visible.findIndex(row => !row.earlier && !row.removed && !seen.has(row.id)) : -1
  useLayoutEffect(() => {
    if (away) return setSeen(new Set(timeline.map(row => row.id)))
    if (first < 0) return setSeen(undefined)
    const timer = setTimeout(() => setSeen(undefined), 30_000)
    return () => clearTimeout(timer)
  }, [away])
  return first > 0 ? visible[first - 1]!.id : undefined
}
