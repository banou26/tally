import type { Session } from './auth'
import { frameTask } from './auth'
import { delay } from './delay'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'

import { identityButton, sameRoom, submitChat, type ChatIntent } from './chat/submit'

/** A visible native editor stays available when the user needs to confirm a rule or handle a rejection. */
export const AttachedChat = ({ session, login, intent, close }: {
  session: Session, login: string, intent: ChatIntent, close: () => void,
}) => {
  const host = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [outcome, setOutcome] = useState<'saved' | 'check'>()
  const [copied, setCopied] = useState(false)
  useLayoutEffect(() => {
    const closed = new AbortController()
    const { signal } = closed
    const iframe = document.createElement('iframe')
    iframe.title = 'Twitch chat'
    iframe.referrerPolicy = 'no-referrer'
    const stop = () => {
      closed.abort()
      clearTimeout(timeout)
      iframe.remove()
      session.signal.removeEventListener('abort', stop)
    }
    const fail = () => {
      if (signal.aborted) return
      stop()
      setState('failed')
    }
    const timeout = setTimeout(fail, 45_000)
    session.signal.addEventListener('abort', stop, { once: true })
    setState('loading')
    setOutcome(undefined)
    host.current!.append(iframe)
    void frameTask(signal, async () => {
      const frame = await session.attach(iframe, fail)
      signal.throwIfAborted()
      const url = 'https://www.twitch.tv/popout/' + encodeURIComponent(login) + '/chat?popout='
      await frame.goto(url, { waitUntil: 'commit', timeout: 30_000 })
      // Twitch mounts the editor after navigation. A read-only room may have only the feed.
      const editor = frame.locator('[data-a-target="chat-input"], [data-a-target="passport-login-button"]')
      const feed = frame.locator('[role="log"]')
      for (let i = 0; ; i++) {
        signal.throwIfAborted()
        if (await editor.count({ timeout: 1500 }) || (i >= 8 && await feed.count({ timeout: 1500 }))) break
        await delay(250, signal)
      }
      signal.throwIfAborted()
      clearTimeout(timeout)
      setState('ready')
      // Give the editor its own focus before it places the caret in a formatted text node.
      iframe.focus({ preventScroll: true })
      const visible = () => iframe.isConnected && iframe.getClientRects().length > 0 && !document.hidden
      if (intent.kind === 'send') {
        // Retrying a failed attachment restores the editor only. It is never a second send.
        const result = attempt ? 'saved' : await submitChat(frame, login, intent, signal, visible)
        if (signal.aborted) return
        if (result === 'cleared' && intent.current()) {
          intent.clear()
          close()
        } else setOutcome(result === 'saved' ? 'saved' : 'check')
        return
      }
      if (intent.kind !== 'identity') return
      // Twitch can mount the badge carousel after the input. Wait for a single button, never retry a click.
      try {
        const picker = frame.locator(identityButton)
        for (let i = 0; i < 15; i++) {
          if (i) await delay(180, signal)
          if (signal.aborted || !visible()) return
          const count = await picker.count({ timeout: 1000 })
          if (count > 1 || await frame.locator('[role="dialog"], [role="menu"]').count({ timeout: 1000 })) return
          if (!count || !await picker.first().isVisible({ timeout: 1000 })) continue
          if (await sameRoom(frame, login) && !signal.aborted && visible()) {
            await picker.first().click({ timeout: 2500, reason: 'Open the Twitch chat identity picker' })
          }
          return
        }
      } catch { /* The viewer can still use the controls in the visible chat. */ }
    }).catch(fail)
    return stop
  }, [session, login, attempt, intent])

  return <div class="attached">
    {state === 'loading' && <p role="status">Opening chat…</p>}
    {state === 'failed' && <p role="status">Couldn’t open chat. <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
    <div class="twitch-host" ref={host} />
    {intent.kind === 'send' && outcome && <div class="saved-draft">
      <span role="status">{outcome === 'saved' ? 'Draft saved' : 'Check your message'}</span>
      <input readOnly aria-label="Your draft" value={intent.draft} onFocus={event => event.currentTarget.select()} />
      <button type="button" onClick={async event => {
        const field = event.currentTarget.previousElementSibling as HTMLInputElement
        try {
          await navigator.clipboard.writeText(intent.draft)
          setCopied(true)
        } catch {
          field.focus()
          field.select()
        }
      }}>{copied ? 'Copied' : 'Copy draft'}</button>
    </div>}
  </div>
}
