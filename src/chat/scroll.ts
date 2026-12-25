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
  // Safari scrolls in a process of its own. When lines come close together, it first goes back to a place that Tally has left already. These
  // are the places of the last second. The viewer can go to the same ones, so a wheel, a finger or a key on the list clears them.
  const left = useRef<{ top: number, at: number }[]>([])
  const handedBack = (top: number) => !held && left.current.some(place => Math.abs(place.top - top) < 1 && performance.now() - place.at < 1000)
  // The viewer can have scrolled before the event for it has come. That is only seen before the lines change: inside a CSS container Safari
  // lays the list out in between, still without the new line, and so moves it up by the height of the one that left.
  const top = feed.current?.scrollTop
  const scrolled = top != null && Math.abs(top - position.current.top) > 1 && !handedBack(top)
  const jump = () => {
    setHovering(false)
    setFollow(true)
  }

  const sync = useCallback((scrolled?: boolean) => {
    const list = feed.current
    if (!list?.clientHeight) return
    const { clientHeight: height, clientWidth: width, scrollTop: top } = list
    const previous = position.current
    const limit = list.scrollHeight - height
    if (height === previous.height && width === previous.width && (scrolled ?? Math.abs(top - Math.min(previous.top, limit)) > 1)) return
    const anchor = held && anchors.current.find(item => item.row.parentElement === list)
    const shift = anchor ? anchor.row.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset : 0
    if (!held) {
      anchors.current = []
      list.scrollTop = reverse ? 0 : limit
    } else {
      if (Math.abs(shift) >= 0.5) list.scrollTop = top + shift
      if (!anchor || anchor !== anchors.current[0]) anchors.current = readingPosition(list)
    }
    position.current = { top: list.scrollTop, width, height }
    const now = performance.now()
    if (list.scrollTop !== previous.top) left.current = [...left.current.filter(place => now - place.at < 1000), { top: previous.top, at: now }]
  }, [held, reverse])

  useLayoutEffect(jump, [reverse])
  useLayoutEffect(() => sync(scrolled))
  useLayoutEffect(() => {
    const list = feed.current!
    const settle = () => sync()
    const observer = new ResizeObserver(settle)
    observer.observe(list)
    const stop = new AbortController()
    // A GIF gets its height only once it has loaded, after its message.
    list.addEventListener('load', settle, { capture: true, signal: stop.signal })
    for (const type of ['wheel', 'pointerdown', 'keydown']) {
      list.addEventListener(type, () => { left.current = [] }, { passive: true, signal: stop.signal })
    }
    return () => {
      observer.disconnect()
      stop.abort()
    }
  }, [sync])

  const onScroll = () => {
    const list = feed.current!
    const last = position.current
    // Ignore our own anchor adjustment and layout events that precede the resize observer.
    if (list.scrollTop === last.top || list.clientWidth !== last.width || list.clientHeight !== last.height) return
    if (handedBack(list.scrollTop)) return sync(false)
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
