import { createPortal } from 'preact/compat'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { BadgeIcon, type ChatBadges } from './messages'
import type { EmoteMap } from './emotes'
import { renderEmotes } from './emote-images'
import type { Row } from './history'
import { projectMessage, type ScreenMessage } from './overlay-message'
import type { OverlayOptions } from './overlay-options'
import { nameColor } from './preferences'
import './over-screen.css'

/** The room owns its identity badges. The player supplies playback and overlay settings. */
export type Projection = {
  video: HTMLVideoElement
  settings: OverlayOptions
  broadcaster?: string
}

type Item = ScreenMessage & { ends: number }
type StageProps = {
  items: Item[]
  party?: boolean
  settings: OverlayOptions
  badges?: ChatBadges
  discard?: (rejected: Set<string>) => void
}

/** Measure untransformed lines once per change. Every moving line owns its
 * full horizontal path. A busy room cannot push older text off the picture. */
export const MessageStage = ({ items, settings, badges, discard, party }: StageProps) => {
  const lanes = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = lanes.current!
    const place = () => {
      const height = root.clientHeight
      const width = root.clientWidth
      const animate = !document.documentElement.hasAttribute('data-reduce') && matchMedia('(prefers-reduced-motion: no-preference)').matches
      const lines = Array.from(root.children) as HTMLElement[]
      const sizes = lines.map(node => ({ height: node.offsetHeight, width: node.offsetWidth }))
      const rejected = new Set<string>()
      const taken: { start: number, end: number }[] = []
      for (const [i, node] of lines.entries()) {
        const size = sizes[i]!.height
        const burst = animate && node.dataset.effect === 'burst'
        // Keep earlier placements when a line expires or is deleted. New
        // messages can then use the first gap large enough for their text.
        const previous = parseFloat(node.style.getPropertyValue('--lane'))
        let offset = previous
        if (!Number.isFinite(previous) || previous + size > height ||
          taken.some(slot => previous < slot.end && slot.start < previous + size + 6)) {
          const gaps = [0, ...taken.map(slot => slot.end)].flatMap((start, j) => {
            const end = (taken[j] ? taken[j]!.start - 6 : height) - size
            return end >= start ? [{ start, end }] : []
          })
          const gap = burst ? gaps[Math.floor(Math.random() * gaps.length)] : gaps[0]
          offset = gap ? gap.start + (burst ? Math.floor(Math.random() * (gap.end - gap.start + 1)) : 0) : height
        }
        const fits = size > 0 && offset + size <= height
        if (fits) {
          node.style.setProperty('--lane', offset + 'px')
          if (burst) {
            const span = Math.max(0, width - sizes[i]!.width)
            const old = parseFloat(node.style.getPropertyValue('--burst-x'))
            node.style.setProperty('--burst-x', (Number.isFinite(old) ? Math.min(old, span) : Math.floor(Math.random() * span)) + 'px')
          }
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
    data-party={party || undefined}
    style={{ '--message-area': settings.heightPercent }}
    data-transparent={settings.transparentBackground || undefined}
    data-align={settings.horizontalAlign} data-font={settings.fontFamily} data-clear={settings.keepClearOfSubtitles || undefined}>
    <div class="screen-lanes" ref={lanes}>
      {items.map(item => {
        const size = Math.round(settings.fontSizePx * (item.emojiOnly && settings.emojiOnlyEnlarged ? 1.5 : 1))
        return <div class="screen-message" key={item.id} data-effect={item.effect} data-emoji={item.emojiOnly || undefined}
          style={{ '--size': size + 'px', '--scaled': size / 5 + 'cqw', '--duration': item.duration + 'ms', opacity: settings.opacity }}>
          {settings.showBadges && !!item.badges?.length && <span class="screen-badges">
            {item.badges.map(badge => <BadgeIcon key={badge.set} badge={badge} badges={badges} cors />)}
          </span>}
          {settings.showAuthor && <bdi class="screen-author" style={{ color: nameColor(item.color, true) }}>{item.name}</bdi>}
          <bdi class="screen-body">{renderEmotes(item.tokens)}</bdi>
        </div>
      })}
    </div>
  </div>
}

type Props = {
  projection: Projection
  party?: boolean
  timeline: readonly Row[]
  visible: readonly Row[]
  held: boolean
  emotes: EmoteMap
  hideEmotes: boolean
  badges?: ChatBadges
}

/** The room already owns moderation, filtering and the broadcast clock. Observe arrivals
 * on that timeline even with the sidebar closed, without another socket or history read. */
export const OverScreen = ({ projection, timeline, visible, held, emotes, hideEmotes, badges, party }: Props) => {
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
    const compositedPip = () => {
      const mode = video.parentElement?.getAttribute('data-pip')
      return mode === 'window' || mode === 'burn-in'
    }
    document.addEventListener('visibilitychange', () => {
      if (video.ownerDocument === document && !compositedPip()) clear()
    }, options)
    return () => stop.abort()
  }, [video, settings, held, hideEmotes])

  useLayoutEffect(() => {
    const previous = seen.current
    seen.current = new Set(timeline.map(row => row.id))
    const pipMode = video.parentElement?.getAttribute('data-pip')
    const compositedPip = pipMode === 'window' || pipMode === 'burn-in'
    if (!previous || held || video.paused || video.seeking || video.ended ||
      (video.ownerDocument.hidden && !compositedPip)) return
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
      next.push({ ...message, ends: now + message.duration })
      last.current = now
    }
    if (next.length !== items.length || next.some((item, i) => items[i] !== item)) setItems(next)
  }, [timeline, visible, held, settings, video, emotes, hideEmotes])

  useLayoutEffect(() => {
    if (!items.length) return
    const view = video.ownerDocument.defaultView ?? window
    const end = Math.min(...items.map(item => item.ends))
    const timer = view.setTimeout(() => {
      const now = performance.now()
      setItems(old => old.filter(item => item.ends > now))
    }, Math.ceil(end - performance.now()))
    return () => view.clearTimeout(timer)
  }, [items, video.ownerDocument])

  return video.parentElement && createPortal(<MessageStage items={items} settings={settings} badges={badges} party={party}
    discard={rejected => {
      const kept = items.filter(item => !rejected.has(item.id))
      if (kept.length !== items.length) {
        last.current = kept.reduce((latest, item) => Math.max(latest, item.ends - item.duration), -Infinity)
        setItems(kept)
      }
    }} />, video.parentElement)
}
