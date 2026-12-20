import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks'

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
    // A wheel or keyboard scroll may already have moved the viewport before its event arrives.
    if (height === previous.height && width === previous.width && Math.abs(top - Math.min(previous.top, limit)) > 1) return
    if (!held) {
      anchors.current = []
      list.scrollTop = reverse ? 0 : limit
    } else {
      const anchor = anchors.current.find(item => item.row.parentElement === list)
      if (anchor) {
        const shift = anchor.row.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset
        if (Math.abs(shift) >= 0.5) list.scrollTop = top + shift
      }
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
    return () => observer.disconnect()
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
  return { feed, follow, jump, setHovering, onScroll }
}
