import { X } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Session } from './auth'
import { bounded } from './auth'
import { openPurchase, purchaseLink, purchaseTitle, type PurchaseIntent } from './purchase'
import { Panel } from './sheet'
import './purchase-dialog.css'

/** Render Twitch's own subscription or Bits page in an attached frame while playback continues. */
export const PurchaseDialog = ({ session, intent, onGuest, close }: {
  session: Session
  intent: PurchaseIntent
  onGuest: () => void
  close: (opened: boolean) => void
}) => {
  const host = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<'loading' | 'open' | 'guest' | 'unavailable'>('loading')
  const opened = useRef(false)
  const end = useRef(close)
  end.current = close
  const guestAction = useRef(onGuest)
  guestAction.current = onGuest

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
      controller.abort()
      iframe.remove()
    }
    const fail = (reason: 'guest' | 'unavailable') => {
      if (signal.aborted) return
      cleanup()
      setState(reason)
    }
    const ready = () => {
      if (signal.aborted) return
      opened.current = true
      iframe.inert = false
      setState('open')
    }
    void bounded(signal, 60_000, () => openPurchase(session, iframe, intent, signal, ready, () => {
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

  return <Panel label={heading} class="purchase-dialog" close={finish}>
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
  </Panel>
}
