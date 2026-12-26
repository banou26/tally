import { X } from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { TargetedPointerEvent } from 'preact'
import type { Chapter } from '../catalog'
import { clock } from '../replay'
import { onPress, useBack } from '../ui'
import type { StreamControls } from './engine'
import { filmstripWindow, useSeekImages } from './seek-images'
import type { StoryboardFrame, VodStoryboard } from './storyboard'
import './seek-bar.css'

/** Freeze the current time bounds during a gesture even if the live window advances. */
export type Scrub = { start: number, end: number, time: number }

type Props = {
  video: HTMLVideoElement, stream: StreamControls, recording: boolean, mini: boolean, blocked: boolean
  storyboard?: VodStoryboard, sections: Chapter[], markers: { name: string, position: number }[]
  start: number, end: number, pos: number, time: string, preview?: number
  update: (next?: Scrub) => void, seek: (time: number) => void
}

type Drag = {
  id: number, left: number, width: number, x: number, y: number, anchor: number
  fine: boolean, opened: boolean, strip: boolean, moved: boolean, tile?: number
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi))

// The last sprite sheet can contain fewer rows. Scale from its width and
// crop in pixels so the vertical offset never depends on the last sheet's height.
const Sprite = ({ frame, width, fail }: { frame: StoryboardFrame, width: number, fail: () => void }) =>
  <img alt="" referrerPolicy="no-referrer" src={frame.url} style={{
    width: frame.cols * width + 'px',
    transform: 'translate(' + -(frame.col * width) + 'px, ' + -(frame.row * width * frame.height / frame.width) + 'px)',
  }} onError={fail} />

/** One range control for ordinary seeking, a pull-up filmstrip and keyboard fine scrubbing. */
export const SeekBar = ({ video, stream, recording, mini, blocked, storyboard, sections, markers, start, end,
  pos, time, preview, update, seek }: Props) => {
  const input = useRef<HTMLInputElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | undefined>(undefined)
  const [hover, setHover] = useState<number>()
  const [keyboard, setKeyboard] = useState(false)
  const [fine, setFine] = useState(false)
  const [broken, setBroken] = useState(() => new Set<string>())
  const [width, setWidth] = useState(0)
  const images = useSeekImages(video, stream, storyboard, mini)
  const origin = stream.live ? Math.min(start, 0) : start
  const interval = images.interval ?? 1
  const ratio = storyboard ? storyboard.height / storyboard.width : 9 / 16
  const tileWidth = clamp(Math.round(Math.min(clamp(width / 7, 78, 138), 78 / ratio)), 32, 138)
  const tileHeight = Math.min(78, Math.round(tileWidth * ratio))
  const label = (at: number) => stream.live ? end - at < 1 ? 'Live' : '-' + clock(end - at) : clock(at - start)
  const propose = (value: number) => update({ start, end, time: clamp(value, start, end) })
  const finish = (value?: number) => {
    drag.current = undefined
    setHover(undefined)
    setFine(false)
    update()
    if (value !== undefined) seek(value)
  }
  useLayoutEffect(() => {
    const node = input.current!
    const measure = () => setWidth(node.clientWidth)
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    measure()
    return () => observer.disconnect()
  }, [])
  const fail = (url: string) => setBroken(old => old.has(url) ? old : new Set([...old, url]))
  useEffect(() => setBroken(new Set()), [storyboard, stream])
  useLayoutEffect(() => {
    if (mini || blocked || end <= start) finish()
  }, [mini, blocked, end <= start])
  useEffect(() => {
    if (!fine) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      finish()
      input.current?.focus({ preventScroll: true })
    }
    const events = new AbortController()
    onPress(({ target }) => { if (target !== input.current && !strip.current?.contains(target as Node)) finish() }, events.signal)
    window.addEventListener('keydown', escape, { capture: true, signal: events.signal })
    window.addEventListener('blur', () => finish(), { signal: events.signal })
    return () => events.abort()
  }, [fine])
  useBack(fine, finish)

  const markerAt = (position: number, span: number) => {
    const x = span * (position - start) / (end - start)
    let nearest
    let limit = 5
    for (const point of sections) {
      const distance = Math.abs(x - span * (point.time - start) / (end - start))
      if (distance <= limit) {
        nearest = { name: point.label, position: point.time }
        limit = distance
      }
    }
    for (const mark of markers) {
      const left = clamp(span * (mark.position - start) / (end - start), 10, span - 10)
      const distance = Math.abs(x - left)
      if (distance <= limit) {
        nearest = mark
        limit = distance
      }
    }
    return nearest
  }
  const pointerTime = (x: number) => {
    const held = drag.current!
    const at = start + clamp((x - held.left) / held.width, 0, 1) * (end - start)
    if (at === start || at === end) return at
    return markerAt(at, held.width)?.position ?? at
  }
  const begin = (event: TargetedPointerEvent<HTMLElement>, onStrip: boolean) => {
    if (!event.isPrimary || event.button !== 0 || drag.current || !input.current) return
    const { left, width } = input.current.getBoundingClientRect()
    if (!width) return
    event.preventDefault()
    // Android's Back can be a swipe from the edge, over this bar. The focus would close what Back is meant for.
    if (event.pointerType !== 'touch') input.current.focus({ preventScroll: true })
    const tile = onStrip && (event.target as Element).closest<HTMLElement>('[data-time]')
    const held: Drag = {
      id: event.pointerId, left, width, x: event.clientX, y: event.clientY, anchor: pos, fine, opened: fine,
      strip: onStrip, moved: false, tile: tile ? Number(tile.dataset.time) : undefined,
    }
    drag.current = held
    event.currentTarget.setPointerCapture(event.pointerId)
    setKeyboard(false)
    setHover(undefined)
    if (!fine) held.anchor = pointerTime(event.clientX)
    propose(held.anchor)
  }
  const move = (event: TargetedPointerEvent<HTMLElement>) => {
    const held = drag.current
    if (!held || held.id !== event.pointerId) return
    if (!held.fine && images.available && held.y - event.clientY >= 28) {
      held.anchor = pointerTime(event.clientX)
      held.x = event.clientX
      held.fine = true
      setFine(true)
    }
    if (!held.strip && held.fine && event.clientY - held.y >= 24) {
      held.fine = false
      setFine(false)
    }
    if (!held.fine) return propose(pointerTime(event.clientX))
    const delta = (event.clientX - held.x) * (held.strip ? -1 : 1)
    if (Math.abs(delta) > 3) held.moved = true
    propose(held.anchor + delta / tileWidth * interval)
  }
  const release = (event: TargetedPointerEvent<HTMLElement>) => {
    const held = drag.current
    if (!held || held.id !== event.pointerId) return
    if (!held.fine) return finish(pointerTime(event.clientX))
    drag.current = undefined
    if (document.elementFromPoint(event.clientX, event.clientY)?.closest('.filmstrip-close')) return finish()
    const delta = (event.clientX - held.x) * (held.strip ? -1 : 1)
    if (held.moved || Math.abs(delta) > 3) finish(held.anchor + delta / tileWidth * interval)
    else if (held.tile !== undefined) finish(held.tile)
    // A straight pull only opens the strip. The viewer can pick a frame or drag it next.
  }
  const cancel = (event: PointerEvent) => {
    const held = drag.current
    if (held?.id !== event.pointerId) return
    if (!held.opened || !held.fine) return finish()
    drag.current = undefined
    propose(held.anchor)
  }
  const tip = preview === undefined ? hover : (pos - start) / (end - start)
  const proposed = preview ?? start + (tip ?? 0) * (end - start)
  const marker = !fine && tip !== undefined && markers.length ? markerAt(proposed, width) : undefined
  const instant = marker?.position ?? proposed
  const name = marker?.name ?? sections.findLast(point => point.time <= instant)?.label
  const frame = tip !== undefined && !fine && images.frame(stream.live ? instant : instant - origin)
  const thumbWidth = frame ? Math.min(frame.width, 240, width * .4, 124 * frame.width / frame.height) : 0
  const edge = Math.min(width / 2, Math.max(thumbWidth / 2 + 8, name ? 108 : 60))
  const left = clamp((tip ?? 0) * width, edge, width - edge)
  const caption = <>{label(instant)}{name && <b>{name}</b>}</>
  return <>
    {tip !== undefined && !blocked && end > start && (fine ? <div class="seek-filmstrip" ref={strip} role="group" aria-label="Fine scrubbing filmstrip">
      <span class="seek-preview-time">{caption}</span>
      <button class="filmstrip-close" type="button" aria-label="Close filmstrip" onClick={() => {
        finish()
        input.current?.focus({ preventScroll: true })
      }}><X size={17} /></button>
      <div class="filmstrip-track" style={{ height: tileHeight + 'px' }}
        onPointerDown={event => begin(event, true)} onPointerMove={move} onPointerUp={release}
        onPointerCancel={cancel} onLostPointerCapture={cancel}>
        {filmstripWindow(pos, start, end, interval, width, tileWidth, origin, storyboard?.count).map(tile => {
          const image = images.frame(stream.live ? tile.position : tile.position - origin)
          return <button key={tile.position} type="button" class="filmstrip-tile"
            aria-label={'Seek to ' + label(tile.position)} data-time={tile.position}
            tabIndex={tile.x < 0 || tile.x + tileWidth > width ? -1 : 0}
            style={{ width: tileWidth + 'px', left: tile.x + 'px' }}
            onClick={event => { if (!event.detail) finish(tile.position) }}>
            {image && !broken.has(image.url) ? <Sprite frame={image} width={tileWidth} fail={() => fail(image.url)} /> : label(tile.position)}
          </button>
        })}
        <span class="filmstrip-playhead" aria-hidden="true" />
      </div>
    </div> : frame && !broken.has(frame.url) ? <div aria-hidden="true" class="seek-preview" style={{ left: left + 'px' }}>
      <div class="seek-thumb" style={{ width: thumbWidth + 'px', height: thumbWidth * frame.height / frame.width + 'px' }}>
        <Sprite frame={frame} width={thumbWidth} fail={() => fail(frame.url)} />
      </div>
      <span class="seek-preview-time">{caption}</span>
    </div> : <span aria-hidden="true" class="hover-time" style={{ left: left + 'px' }}>{caption}</span>)}
    <input ref={input} type="range" aria-label="Playback position" aria-valuetext={time} min={start} max={end} step="0.1"
      disabled={end <= start} value={pos}
      data-seeking={preview !== undefined ? 'drag' : keyboard ? 'keyboard' : undefined}
      onPointerDown={event => begin(event, false)}
      onPointerMove={event => {
        if (drag.current) move(event)
        else if (event.pointerType === 'mouse' && !fine) {
          const box = event.currentTarget.getBoundingClientRect()
          if (box.width) setHover(clamp((event.clientX - box.left) / box.width, 0, 1))
        }
      }}
      onPointerLeave={() => setHover(undefined)}
      onPointerUp={release}
      onInput={event => { if (!drag.current && !fine) seek(event.currentTarget.valueAsNumber) }}
      onBlur={() => setKeyboard(false)}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        if (drag.current) {
          if (event.key === 'Escape') { event.preventDefault(); finish() }
          return
        }
        if (event.key.startsWith('Arrow') || ['Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) setKeyboard(true)
        if (event.key === 'ArrowUp' && images.available) {
          event.preventDefault()
          setFine(true)
          propose(pos)
        } else if (fine) {
          if (event.key === 'Tab') return
          event.preventDefault()
          if (event.key === 'Enter' || event.key === ' ') finish(pos)
          else if (event.key === 'ArrowDown') finish()
          else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') propose(pos + (event.key === 'ArrowRight' ? 1 : -1))
          else if (event.key === 'Home' || event.key === 'End') propose(event.key === 'Home' ? start : end)
        } else if (recording && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault()
          seek(video.currentTime + (event.key === 'ArrowRight' ? 15 : -15))
        }
      }}
      onPointerCancel={cancel} onLostPointerCapture={cancel} />
  </>
}
