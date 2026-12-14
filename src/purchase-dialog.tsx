import { X } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Session } from './auth'
import { frameTask } from './auth'
import { openPurchase, purchaseLink, purchaseTitle, type PurchaseIntent } from './purchase'
import './purchase-dialog.css'

/** Render Twitch's own subscription or Bits page in an attached frame while playback continues. */
export const PurchaseDialog = ({ session, intent, onGuest, close }: {
  session: Session
  intent: PurchaseIntent
  onGuest: () => void
  close: (opened: boolean) => void
}) => {
  const host = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<'loading' | 'open' | 'guest' | 'unavailable'>('loading')
  const opened = useRef(false)
  const end = useRef(close)
  end.current = close
  const guestAction = useRef(onGuest)
  guestAction.current = onGuest

  useLayoutEffect(() => {
    const panel = dialog.current!
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const root = document.querySelectorAll<HTMLElement>('#app > .topbar, #app > .layout')
    const hide = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        end.current(opened.current)
      }
    }
    // Keep FKN's extension overlay reachable outside the native top layer.
    panel.show()
    sheet.current?.focus({ preventScroll: true })
    root.forEach(node => { node.inert = true })
    document.addEventListener('keydown', hide)
    return () => {
      document.removeEventListener('keydown', hide)
      root.forEach(node => { node.inert = false })
      panel.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  useLayoutEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, session.signal])
    const iframe = document.createElement('iframe')
    iframe.title = intent.kind === 'bits' ? 'Purchase Bits' : 'Twitch subscriptions'
    iframe.referrerPolicy = 'no-referrer'
    iframe.allow = 'payment'
    iframe.inert = true
    opened.current = false
    setState('loading')
    host.current!.append(iframe)
    const cleanup = () => {
      clearTimeout(timer)
      controller.abort()
      iframe.remove()
    }
    const fail = (reason: 'guest' | 'unavailable') => {
      if (signal.aborted) return
      cleanup()
      setState(reason)
    }
    const timer = window.setTimeout(() => fail('unavailable'), 60_000)
    const ready = () => {
      if (signal.aborted) return
      clearTimeout(timer)
      opened.current = true
      iframe.inert = false
      setState('open')
      sheet.current?.focus({ preventScroll: true })
    }
    void frameTask(signal, () => openPurchase(session, iframe, intent, signal, ready, () => {
      if (!signal.aborted) end.current(opened.current)
    })).then(outcome => {
      if (outcome !== 'open' && !signal.aborted) fail(outcome)
    }, () => fail('unavailable'))
    return cleanup
  }, [session, intent, attempt])

  const finish = () => end.current(opened.current)
  const heading = purchaseTitle(intent)
  let external: string | undefined
  try { external = purchaseLink(intent) } catch {}

  return <dialog ref={dialog} class="purchase-dialog" aria-label={heading} aria-modal="true"
    onClick={event => { if (event.target === event.currentTarget) finish() }}>
    <div class="purchase-panel" ref={sheet} tabIndex={-1}>
      <div class="purchase-title">
        <strong>{heading}</strong>
        <button type="button" class="icon-button" aria-label="Close" onClick={finish}><X size={20} /></button>
      </div>
      <div class="purchase-frame" ref={host} data-ready={state === 'open' || undefined} />
      {state !== 'open' && <div class="purchase-state">
        {state === 'loading' ? <span role="status">Opening Twitch…</span> : <>
          <p role="status">{state === 'guest' ? 'Sign in to Twitch to continue.' : 'Couldn\u2019t open Twitch.'}</p>
          <div class="purchase-actions">
            {state === 'guest' && <button type="button" class="primary" onClick={() => guestAction.current()}>Sign in</button>}
            <button type="button" onClick={() => setAttempt(n => n + 1)}>Retry</button>
            {state === 'unavailable' && external && <a class="purchase-external" href={external} target="_blank" rel="noopener noreferrer">Open on Twitch</a>}
          </div>
        </>}
      </div>}
    </div>
  </dialog>
}
