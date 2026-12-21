import { useLayoutEffect, useRef } from 'preact/hooks'

/** Resize the current host, including the fullscreen player. Limit the width
 * to the available space without overwriting the preferred desktop width. */
export const ChatResize = ({ left, fullscreen, width, change, controls }: {
  left: boolean, fullscreen?: Element | null, width: number, change: (value: number) => void, controls: string,
}) => {
  const ref = useRef<HTMLDivElement>(null)
  const save = useRef(change)
  save.current = change
  useLayoutEffect(() => {
    const handle = ref.current!
    const chat = handle.parentElement!
    const controller = new AbortController()
    const options = { signal: controller.signal }
    const sign = left ? 1 : -1
    let parent: HTMLElement | null = null
    let maximum = 720
    let drag: { pointer: number, x: number, start: number, value?: number } | undefined
    const current = () => Math.round(chat.getBoundingClientRect().width)
    const clamp = (value: number) => Math.round(Math.min(maximum, Math.max(280, value)))
    const apply = (value: number) => {
      if (!parent) return
      if (value) parent.style.setProperty('--custom-chat-width', clamp(value) + 'px')
      else parent.style.removeProperty('--custom-chat-width')
      const size = value ? clamp(value) : current()
      if (!size) return
      handle.setAttribute('aria-valuenow', String(size))
      handle.setAttribute('aria-valuetext', size + ' pixels')
    }
    const measure = () => {
      if (!parent?.clientWidth) return
      maximum = Math.max(280, Math.min(720, Math.floor(parent.clientWidth * .55)))
      handle.setAttribute('aria-valuemax', String(maximum))
      apply(drag?.value ?? width)
    }
    const observer = new ResizeObserver(measure)
    // The portal is moved into its new parent in the same layout pass.
    queueMicrotask(() => {
      if (controller.signal.aborted) return
      parent = chat.parentElement
      if (parent) observer.observe(parent)
      observer.observe(handle)
      measure()
    })
    const finish = (commit: boolean) => {
      if (!drag) return
      const { pointer, value } = drag
      drag = undefined
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer)
      delete handle.dataset.resizing
      if (commit && value != null) save.current(value)
      else apply(width)
    }
    handle.addEventListener('pointerdown', event => {
      if (drag || !event.isPrimary || event.button !== 0) return
      event.preventDefault()
      handle.focus({ preventScroll: true })
      handle.setPointerCapture(event.pointerId)
      drag = { pointer: event.pointerId, start: current(), x: event.clientX }
      handle.dataset.resizing = ''
    }, options)
    handle.addEventListener('pointermove', event => {
      if (drag?.pointer !== event.pointerId) return
      if (event.pointerType === 'mouse' && !(event.buttons & 1)) return finish(true)
      drag.value = clamp(drag.start + sign * (event.clientX - drag.x))
      apply(drag.value)
    }, options)
    handle.addEventListener('pointerup', e => { if (drag?.pointer === e.pointerId) finish(true) }, options)
    for (const type of ['lostpointercapture', 'pointercancel']) handle.addEventListener(type, () => finish(false), options)
    window.addEventListener('blur', () => finish(false), options)
    handle.addEventListener('dblclick', () => save.current(0), options)
    handle.addEventListener('keydown', event => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return
      const step = sign * (event.shiftKey ? 40 : 10)
      const next = event.key === 'ArrowLeft' ? clamp(current() - step) : event.key === 'ArrowRight' ? clamp(current() + step)
        : event.key === 'Home' ? 280 : event.key === 'End' ? maximum : event.key === 'Enter' ? 0 : undefined
      if (next == null && !(event.key === 'Escape' && drag)) return
      event.preventDefault()
      event.stopPropagation()
      if (drag) finish(false)
      if (next != null) save.current(next)
    }, options)
    return () => {
      controller.abort()
      observer.disconnect()
      finish(false)
      parent?.style.removeProperty('--custom-chat-width')
    }
  }, [left, fullscreen, width])
  return <div class="chat-resize" ref={ref} role="separator" tabIndex={0} aria-label="Resize chat"
    aria-orientation="vertical" aria-controls={controls} aria-valuemin={280} title="Resize chat · Double-click to reset" />
}
