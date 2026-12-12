import type { Session } from './auth'
import { useEffect, useRef, useState } from 'preact/hooks'

type Page = { kind: 'chat' | 'clip', id: string }

/** Leave chat submission and clip controls inside a visible Twitch page on the selected FKN session. */
export const Attached = ({ session, page }: { session: Session, page: Page }) => {
  const host = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const { kind, id } = page
  useEffect(() => {
    let current = true
    const iframe = document.createElement('iframe')
    iframe.title = kind === 'chat' ? 'Twitch chat' : 'Twitch clip'
    iframe.referrerPolicy = 'no-referrer'
    iframe.allowFullscreen = true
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
      const url = kind === 'chat' ? 'https://www.twitch.tv/popout/' + encodeURIComponent(id) + '/chat?popout='
        : 'https://clips.twitch.tv/' + encodeURIComponent(id)
      await frame.goto(url, { waitUntil: 'commit', timeout: 30_000 })
      if (!current) return
      clearTimeout(timeout)
      setState('ready')
    }).catch(fail)
    return stop
  }, [session, kind, id, attempt])

  return <div class="attached">
    {state === 'loading' && <p role="status">Opening Twitch…</p>}
    {state === 'failed' && <p role="status">Couldn’t open Twitch. <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
    <div class="twitch-host" ref={host} />
  </div>
}
