import type { RefObject, TargetedKeyboardEvent } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ArrowLeftRight, Expand, GripVertical, X } from 'lucide-preact'
import { defaultDock, dockBounds, dockRect, dragDock, edges, type DockLayout, type DockEdge } from './mini-layout'
import './mini-dock.css'

type Props = {
  root: RefObject<HTMLDivElement | null>
  layout?: DockLayout
  change: (layout: DockLayout) => void
  restore: () => void
  close: () => void
  live: boolean
  title: string
  byline: string
}

const measure = () => dockBounds({
  width: document.documentElement.clientWidth,
  height: window.innerHeight,
  header: document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0,
})

/** Position the existing watch element. A drag never reparents the video, restarts
 * playback or writes intermediate frames to the viewer's preferences. */
export const MiniDock = ({ root, layout = defaultDock, change, restore, close, live, title, byline }: Props) => {
  const [bounds, setBounds] = useState(measure)
  const [preview, setPreview] = useState<DockLayout>()
  const rect = dockRect(preview ?? layout, bounds)
  const latest = useRef({ change, close })
  latest.current = { change, close }
  useLayoutEffect(() => {
    const node = root.current!
    const update = () => {
      const next = measure()
      setBounds(old => old.right === next.right && old.bottom === next.bottom && old.top === next.top ? old : next)
    }
    // FKN can move the header without resizing the window.
    const inset = new MutationObserver(update)
    inset.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    const sizes = new ResizeObserver(update)
    sizes.observe(document.documentElement)
    const header = document.querySelector('.topbar')
    if (header) sizes.observe(header)
    window.addEventListener('resize', update)
    update()
    return () => {
      window.removeEventListener('resize', update)
      sizes.disconnect()
      inset.disconnect()
      for (const key of ['left', 'top', 'width', 'height']) node.style.removeProperty('--dock-' + key)
    }
  }, [root])

  useLayoutEffect(() => {
    const node = root.current!
    node.style.setProperty('--dock-left', rect.left + 'px')
    node.style.setProperty('--dock-top', rect.top + 'px')
    node.style.setProperty('--dock-width', rect.width + 'px')
    node.style.setProperty('--dock-height', rect.height + 'px')
  }, [root, rect.left, rect.top, rect.width, rect.height])

  useLayoutEffect(() => {
    const node = root.current!
    let drag: { id: number, action: DockEdge | 'move', x: number, y: number, last?: DockLayout } | undefined
    const finish = (event?: PointerEvent) => {
      const active = drag
      if (!active || event && active.id !== event.pointerId) return
      drag = undefined
      if (node.hasPointerCapture(active.id)) node.releasePointerCapture(active.id)
      delete node.dataset.dragging
      setPreview(undefined)
      if (event?.type === 'pointerup' && active.last) {
        latest.current.change(dragDock(layout, bounds, active.action, event.clientX - active.x, event.clientY - active.y))
      }
    }
    const start = (event: PointerEvent) => {
      if (drag || event.button !== 0 || !event.isPrimary || !(event.target instanceof Element) ||
        !node.querySelector<HTMLElement>('.dock-move')?.offsetWidth) return
      const edge = event.target.closest<HTMLElement>('[data-resize]')?.dataset.resize as DockEdge | undefined
      if (!edge && !event.target.closest('.dock-move, .dock-meta, video, .player')) return
      if (!edge && event.target.closest('button:not(.dock-move,.dock-text), input, .volume-control, a')) return
      // Once the dock moves away, the browser can start dragging a directory
      // link at the original press point and cancel our pointer sequence.
      event.preventDefault()
      drag = { id: event.pointerId, action: edge ?? 'move', x: event.clientX, y: event.clientY }
    }
    const move = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return
      // The pointer can return after a release outside the browser. Finish at
      // the last held point, not the unrelated position where it reappeared.
      if (event.pointerType === 'mouse' && !(event.buttons & 1)) {
        const held = drag.last
        finish()
        if (held) latest.current.change(held)
        return
      }
      const dx = event.clientX - drag.x
      const dy = event.clientY - drag.y
      if (!drag.last) {
        if (Math.hypot(dx, dy) < 5) return
        // Only take capture once this is a drag. A click still reaches its
        // button, while releasing a drag cannot activate the picture or title.
        node.setPointerCapture(event.pointerId)
        node.dataset.dragging = drag.action
      }
      drag.last = dragDock(layout, bounds, drag.action, dx, dy)
      setPreview(drag.last)
    }
    const cancel = () => finish()
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing ||
        event.altKey || event.metaKey || event.ctrlKey || document.fullscreenElement) return
      if (drag) {
        event.preventDefault()
        return cancel()
      }
      const focused = event.target instanceof Element ? event.target : null
      if (document.querySelector('dialog[open], .flyout, .suggestions, [role=menu]') ||
        focused?.closest('input, textarea, select, [contenteditable=true]') && !node.contains(focused)) return
      event.preventDefault()
      latest.current.close()
    }
    const controller = new AbortController()
    const options = { signal: controller.signal }
    node.addEventListener('pointerdown', start, options)
    window.addEventListener('pointermove', move, options)
    window.addEventListener('pointerup', finish, options)
    window.addEventListener('pointercancel', finish, options)
    node.addEventListener('lostpointercapture', event => { if (event.target === node) finish(event) }, options)
    window.addEventListener('blur', cancel, options)
    window.addEventListener('keydown', escape, options)
    return () => {
      controller.abort()
      cancel()
    }
  }, [root, bounds, layout])

  const resetPosition = () => change({ ...layout, x: 1, y: 1 })
  const resetSize = () => change({ ...layout, width: defaultDock.width })
  const adjust = (moving: boolean) => (event: TargetedKeyboardEvent<HTMLElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return
    const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
    if (!dx && !dy && event.key !== 'Home' && event.key !== '0') return
    event.preventDefault()
    event.stopPropagation()
    if (!dx && !dy) return moving ? resetPosition() : resetSize()
    if (moving) {
      const step = event.shiftKey ? 64 : 24
      change(dragDock(layout, bounds, 'move', dx * step, dy * step))
    } else {
      const width = rect.width - (dx + dy) * (event.shiftKey ? 80 : 40)
      change({ ...layout, width: Math.min(bounds.max, Math.max(bounds.min, width)) })
    }
  }

  return <>
    <div class="mini-heading">
      <button type="button" class="icon-button" onClick={restore} aria-keyshortcuts="i"
        aria-label={live ? 'Return to channel' : 'Return to video'} title="Expand player (I)"><Expand size={20} /></button>
      <button type="button" class="icon-button" onClick={close} aria-keyshortcuts="Escape"
        aria-label="Close mini player" title="Close (Esc)"><X size={22} /></button>
    </div>
    <div class="dock-meta">
      <button type="button" class="icon-button dock-move" aria-label="Move mini player"
        title="Drag or use arrow keys to move. Double-click to reset." onKeyDown={adjust(true)}
        onDblClick={resetPosition} onClick={event => { if (!event.detail) resetPosition() }}>
        <GripVertical size={18} />
      </button>
      <button type="button" class="dock-text" onClick={restore}>
        <strong class="dock-title">{title}</strong>
        <span class="dock-byline">{byline}</span>
      </button>
      <button type="button" class="icon-button swap-dock" onClick={() => change({ ...layout, x: layout.x < .5 ? 1 : 0 })}
        aria-label="Swap sides" title="Swap sides"><ArrowLeftRight size={18} /></button>
    </div>
    {edges.map(edge => <span key={edge} class="dock-resize" data-resize={edge} onDblClick={resetSize}
      title="Drag to resize. Double-click to reset size."
      {...(edge === 'top-left' ? {
        role: 'slider', tabIndex: 0, 'aria-label': 'Resize mini player', 'aria-valuenow': rect.width,
        'aria-valuemin': bounds.min, 'aria-valuemax': bounds.max, 'aria-valuetext': rect.width + ' pixels wide',
        onKeyDown: adjust(false),
      } : {})} />)}
  </>
}
