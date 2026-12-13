import type { Session } from './auth'
import { frameTask } from './auth'
import { delay } from './delay'
import { useEffect, useRef, useState } from 'preact/hooks'

const identityButton = 'button:is([data-a-target="chat-identity-button"], [data-test-selector="chat-identity-button"], ' +
  '[aria-label="Chat Identity" i], [aria-label="Identité de discussion" i]):not([aria-expanded="true"])'

/** The viewer composes and sends inside Twitch chat on the selected FKN session. */
export const AttachedChat = ({ session, login, identity }: { session: Session, login: string, identity: boolean }) => {
  const host = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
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
      if (!identity) return
      // Opening the picker is optional. On a missing control or a denied click, keep Twitch usable.
      try {
        const picker = frame.locator(identityButton)
        if (await picker.count({ timeout: 1500 }) !== 1 || signal.aborted) return
        const button = picker.first()
        if (await button.isVisible({ timeout: 1500 }) && !signal.aborted) {
          await button.click({ timeout: 2500, reason: 'Open the Twitch chat identity picker' })
        }
      } catch { /* The viewer can still use the controls in the visible chat. */ }
    }).catch(fail)
    return stop
  }, [session, login, attempt, identity])

  return <div class="attached">
    {state === 'loading' && <p role="status">Opening Twitch…</p>}
    {state === 'failed' && <p role="status">Couldn’t open Twitch. <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
    <div class="twitch-host" ref={host} />
  </div>
}
