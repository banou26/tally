import type { ComponentChildren } from 'preact'
import { createPortal } from 'preact/compat'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { X } from 'lucide-preact'
import './sheet.css'

/** Set a stable return target before opening, including for pointer presses that do not transfer focus. */
export const openFromButton = (open: () => void) => (event: { currentTarget: HTMLButtonElement }) => {
  const trigger = event.currentTarget.closest('.flyout')?.previousElementSibling ?? event.currentTarget
  if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true })
  open()
}

/** Center a single app sheet, or use the lower edge on phones. Its opener regains focus on dismissal. */
export const Sheet = ({ title, label = title, close, children, wide = false, busy = false, belowHeader = false }: {
  title: string, label?: string, close: () => void, children: ComponentChildren, wide?: boolean, busy?: boolean, belowHeader?: boolean
}) => {
  const root = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const panel = root.current!
    const trigger = document.activeElement
    panel.showModal()
    return () => {
      panel.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])
  return createPortal(<dialog ref={root} class={'app-sheet' + (wide ? ' wide' : '')} data-below-header={belowHeader || undefined} aria-label={label}
    onCancel={event => { event.preventDefault(); close() }}
    onClick={event => {
      if (busy || event.target !== event.currentTarget) return
      const b = event.currentTarget.getBoundingClientRect()
      if (event.clientX < b.left || event.clientX > b.right || event.clientY < b.top || event.clientY > b.bottom) close()
    }}>
    <div class="sheet-heading"><h2>{title}</h2>
      <button type="button" class="icon-button" aria-label="Close" onClick={close}><X size={20} /></button>
    </div>
    <div class="sheet-body">{children}</div>
  </dialog>, document.fullscreenElement ?? document.body)
}
