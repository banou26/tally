import { createPortal } from 'preact/compat'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Avatar } from '../ui'
import type { Emote, EmoteMap } from './emotes'
import type { Row } from './history'
import { projectMessage, type ScreenMessage } from './overlay-message'
import type { OverlayOptions } from './overlay-options'
import { nameColor } from './preferences'
import './over-screen.css'

/** Display only images already known to the room. IRC doesn't include profile pictures. */
export type Projection = {
  video: HTMLVideoElement
  settings: OverlayOptions
  broadcaster?: string
  avatar?: string
}

const ImageToken = ({ emote }: { emote: Emote }) => {
  const [missing, setMissing] = useState(false)
  return missing ? <>{emote.code}</> : <img alt={emote.code} src={emote.url} referrerPolicy="no-referrer"
    onError={() => setMissing(true)} />
}

type Item = ScreenMessage & { ends: number, avatar?: string }
type StageProps = {
  items: Item[]
  settings: OverlayOptions
  discard?: (rejected: Set<string>) => void
}

/** Measure untransformed lines once per change. Every moving line owns its
 * full horizontal path. A busy room cannot push older text off the picture. */
export const MessageStage = ({ items, settings, discard }: StageProps) => {
  const lanes = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = lanes.current!
    const place = () => {
      const height = root.clientHeight
      const lines = Array.from(root.children) as HTMLElement[]
      const sizes = lines.map(node => node.offsetHeight)
      const rejected = new Set<string>()
      const taken: { start: number, end: number }[] = []
      for (const [i, node] of lines.entries()) {
        const size = sizes[i]!
        // Keep earlier placements when a line expires or is deleted. New
        // messages can then use the first gap large enough for their text.
        const previous = parseFloat(node.style.getPropertyValue('--lane'))
        let offset = previous
        if (!Number.isFinite(previous) || previous + size > height ||
          taken.some(slot => previous < slot.end && slot.start < previous + size + 6)) {
          offset = 0
          for (const slot of taken) {
            if (offset + size + 6 <= slot.start) break
            offset = slot.end
          }
        }
        const fits = size > 0 && offset + size <= height
        if (fits) {
          node.style.setProperty('--lane', offset + 'px')
          taken.push({ start: offset, end: offset + size + 6 })
          taken.sort((a, b) => a.start - b.start)
        } else if (!Number.isFinite(previous)) rejected.add(items[i]!.id)
        node.style.visibility = fits ? 'visible' : 'hidden'
      }
      if (rejected.size) discard?.(rejected)
    }
    if (!items.length) return
    place()
    const observer = new ResizeObserver(place)
    observer.observe(root)
    for (const line of root.children) observer.observe(line)
    return () => observer.disconnect()
  }, [items, settings])
  return <div class="over-screen" aria-hidden="true" data-position={settings.verticalPosition}
    data-transparent={settings.transparentBackground || undefined}
    data-align={settings.horizontalAlign} data-font={settings.fontFamily} data-clear={settings.keepClearOfSubtitles || undefined}>
    <div class="screen-lanes" ref={lanes}>
      {items.map(item => {
        const size = Math.round(settings.fontSizePx * (item.emojiOnly && settings.emojiOnlyEnlarged ? 1.5 : 1))
        return <div class="screen-message" key={item.id} data-effect={item.effect} data-emoji={item.emojiOnly || undefined}
          style={{ '--size': size + 'px', '--scaled': size / 5 + 'cqw', '--duration': item.duration + 'ms', opacity: settings.opacity }}>
          {settings.showAvatar && <Avatar name={item.name} src={item.avatar} size={Math.round(settings.fontSizePx * 1.1)} />}
          {settings.showAuthor && <bdi class="screen-author" style={{ color: nameColor(item.color, true) }}>{item.name}</bdi>}
          <bdi class="screen-body">{item.tokens.map((token, i) => typeof token === 'string' ? token
            : <ImageToken key={i} emote={token} />)}</bdi>
        </div>
      })}
    </div>
  </div>
}

type Props = {
  projection: Projection
  timeline: readonly Row[]
  visible: readonly Row[]
  held: boolean
  emotes: EmoteMap
  hideEmotes: boolean
  viewer?: string
  avatar?: string
}

/** The room already owns moderation, filtering and the broadcast clock. Observe arrivals
 * on that timeline even with the sidebar closed, without another socket or history read. */
export const OverScreen = ({ projection, timeline, visible, held, emotes, hideEmotes, viewer, avatar }: Props) => {
  const { video, settings, broadcaster } = projection
  const [items, setItems] = useState<Item[]>([])
  const seen = useRef<Set<string> | undefined>(undefined)
  const last = useRef(-Infinity)
  const command = useRef(-Infinity)
  const clear = () => {
    setItems(old => old.length ? [] : old)
    last.current = command.current = -Infinity
  }
  useLayoutEffect(() => {
    seen.current = undefined
    clear()
    const stop = new AbortController()
    const options = { signal: stop.signal }
    for (const type of ['pause', 'seeking', 'ended', 'emptied']) video.addEventListener(type, clear, options)
    document.addEventListener('visibilitychange', clear, options)
    return () => stop.abort()
  }, [video, settings, held, hideEmotes])

  useLayoutEffect(() => {
    const previous = seen.current
    seen.current = new Set(timeline.map(row => row.id))
    if (!previous || held || video.paused || video.seeking || video.ended || document.hidden) return
    const allowed = new Set(visible.filter(row => !row.removed).map(row => row.id))
    const next = items.filter(item => allowed.has(item.id))
    const now = performance.now()
    for (const row of timeline) {
      if (previous.has(row.id) || row.earlier || row.removed) continue
      // Seeking a replay can expose hundreds of older messages in one render.
      if ('offsetSeconds' in row && typeof row.offsetSeconds === 'number' &&
        Math.abs(row.offsetSeconds - video.currentTime) > 1.25) continue
      if (/^![\w-]+/.test(row.text.trimStart())) command.current = now
      if (!allowed.has(row.id) || next.length >= 12 || now - last.current < settings.slowModeMs) continue
      const message = projectMessage(row, emotes, settings, broadcaster, now - command.current <= 8000, hideEmotes)
      if (!message) continue
      next.push({ ...message, ends: now + message.duration,
        avatar: row.login === broadcaster ? projection.avatar : viewer === row.login ? avatar : undefined })
      last.current = now
    }
    if (next.length !== items.length || next.some((item, i) => items[i] !== item)) setItems(next)
  }, [timeline, visible, held, settings, video, emotes, hideEmotes])

  useLayoutEffect(() => {
    if (!items.length) return
    const end = Math.min(...items.map(item => item.ends))
    const timer = window.setTimeout(() => {
      const now = performance.now()
      setItems(old => old.filter(item => item.ends > now))
    }, Math.ceil(end - performance.now()))
    return () => clearTimeout(timer)
  }, [items])

  return video.parentElement && createPortal(<MessageStage items={items} settings={settings}
    discard={rejected => {
      const kept = items.filter(item => !rejected.has(item.id))
      if (kept.length !== items.length) {
        last.current = kept.reduce((latest, item) => Math.max(latest, item.ends - item.duration), -Infinity)
        setItems(kept)
      }
    }} />, video.parentElement)
}
