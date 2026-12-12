import type { Session } from './auth'
import { useEffect, useRef, useState } from 'preact/hooks'

/** The viewer composes and sends inside Twitch chat on the selected FKN session. */
export const AttachedChat = ({ session, login }: { session: Session, login: string }) => {
  const host = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    let current = true
    const iframe = document.createElement('iframe')
    iframe.title = 'Twitch chat'
    iframe.referrerPolicy = 'no-referrer'
    const stop = () => {
      current = false
      clearTimeout(timeout)
      iframe.remove()
      session.signal.removeEventListener('abort', stop)
    }
    const fail = () => {
      if (!current) return
      stop()
      setState('failed')
    }
    const timeout = setTimeout(fail, 45_000)
    session.signal.addEventListener('abort', stop, { once: true })
    setState('loading')
    host.current!.append(iframe)
    void session.attach(iframe, fail).then(async frame => {
      if (!current) return
      const url = 'https://www.twitch.tv/popout/' + encodeURIComponent(login) + '/chat?popout='
      await frame.goto(url, { waitUntil: 'commit', timeout: 30_000 })
      if (!current) return
      clearTimeout(timeout)
      setState('ready')
    }).catch(fail)
    return stop
  }, [session, login, attempt])

  return <div class="attached">
    {state === 'loading' && <p role="status">Opening Twitch…</p>}
    {state === 'failed' && <p role="status">Couldn’t open Twitch. <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
    <div class="twitch-host" ref={host} />
  </div>
}
