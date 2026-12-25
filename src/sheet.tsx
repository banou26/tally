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

/** The open panels, the last one on top. */
const panels: HTMLElement[] = []
/** What is inert because of them. */
const held: HTMLElement[] = []
/** Leave presses and keys to the panel on top and to FKN's questions. The sign-in form stays free as a modal dialog of the browser.
 * In full screen its neighbors are enough: browsers themselves shut off all that lies outside the full screen element. */
const hold = () => {
  for (const node of held.splice(0)) node.inert = false
  const top = panels.at(-1)
  for (const node of top?.parentElement?.children ?? []) {
    // A hidden page of Twitch is inert by itself, and has to stay so.
    if (node === top || !(node instanceof HTMLElement) || node.inert || node.matches('iframe[title="FKN"]')) continue
    node.inert = true
    held.push(node)
  }
}

/** A panel over the page and below FKN's questions. A modal dialog of the browser would lie above those, whatever their z-index.
 * Without `close`, neither Escape nor a press beside it closes the panel. */
export const Panel = ({ label, class: name, close, children }: {
  label: string, class: string, close?: () => void, children: ComponentChildren
}) => {
  const root = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const end = useRef(close)
  end.current = close
  useLayoutEffect(() => {
    const panel = root.current!
    const trigger = document.activeElement
    const events = new AbortController()
    const { signal } = events
    // In full screen a browser shows only that element and what is in it.
    const place = () => {
      const focused = document.activeElement
      const stage = document.fullscreenElement ?? document.body
      // Appending moves it in any case, and a page of Twitch in it would load again.
      if (panel.parentElement !== stage) stage.append(panel)
      hold()
      if (focused instanceof HTMLElement && panel.contains(focused)) focused.focus({ preventScroll: true })
    }
    panels.push(panel)
    place()
    dialog.current!.show()
    document.addEventListener('fullscreenchange', place, { signal })
    document.addEventListener('keydown', event => {
      // The sign-in form is a modal dialog of the browser and can lie over the panel.
      if (event.key !== 'Escape' || event.isComposing || panels.at(-1) !== panel || document.querySelector('dialog:modal')) return
      event.preventDefault()
      end.current?.()
    }, { signal })
    return () => {
      events.abort()
      panels.splice(panels.indexOf(panel), 1)
      hold()
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true })
    }
  }, [])
  // In Firefox, Tab stops at everything that scrolls, unless it has a tabIndex.
  return createPortal(<div class="panel" ref={root} tabIndex={-1}>
    {/* A press that begins in the panel and ends out here is a click on neither. */}
    <div class="scrim" onClick={close} />
    {/* Android's Back gesture closes a dialog. One that is not modal has to ask for it, and a busy one opens again. */}
    <dialog ref={dialog} class={name} aria-label={label} aria-modal="true" closedby="closerequest"
      onClose={close ?? (event => event.currentTarget.show())}>
      {children}
    </dialog>
  </div>, document.body)
}

/** Center a single app sheet, or use the lower edge on phones. Its opener regains focus on dismissal. While busy, only Close closes it. */
export const Sheet = ({ title, label = title, close, children, wide, busy, belowHeader }: {
  title: string, label?: string, close: () => void, children: ComponentChildren, wide?: boolean, busy?: boolean, belowHeader?: boolean
}) => <Panel label={label} class={'app-sheet' + (wide ? ' wide' : '') + (belowHeader ? ' below-header' : '')} close={busy ? undefined : close}>
  <div class="sheet-heading"><h2>{title}</h2>
    <button type="button" class="icon-button" aria-label="Close" onClick={close}><X size={20} /></button>
  </div>
  <div class="sheet-body">{children}</div>
</Panel>
