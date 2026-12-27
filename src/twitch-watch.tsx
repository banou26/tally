import type { Party } from '@banou/watch-together'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { bounded, type Session } from './auth'
import { desktopTwitch, twitchLink } from './routes'

const canCoordinate = () => {
  try { return typeof navigator.locks?.request === 'function' } catch { return false }
}

/** Consent belongs to this tab's current Twitch sign-in, never to a synced FKN setting. */
export const useTwitchWatch = (session: Session | undefined, anonymous: boolean, party: Party) => {
  const [owner, setOwner] = useState<Session>()
  const [inParty, setInParty] = useState(false)
  useLayoutEffect(() => {
    const update = () => {
      const { status } = party.getState()
      setInParty(status === 'active' || status === 'joining')
    }
    update()
    return party.subscribe(update)
  }, [party])
  const reason = !session ? 'Sign in to Twitch first.' : anonymous ? 'Turn off Anonymous chat first.'
    : inParty ? 'Leave Watch Together first.' : !canCoordinate() ? 'Unavailable in this browser.' : undefined
  const enabled = !reason && !!owner && owner === session
  useLayoutEffect(() => { if (!enabled) setOwner(undefined) }, [enabled])
  return { enabled, reason, toggle: () => setOwner(enabled || reason ? undefined : session) }
}

type State = 'opening' | 'open' | 'busy' | 'paused' | 'failed'

/** Twitch's visible channel page owns playback, chat and watch time. Tally sends no viewing events. */
export const TwitchWatch = ({ session, login, suspended, leave }: {
  session: Session, login: string, suspended: boolean, leave: () => void,
}) => {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<State>('opening')
  const active = state === 'opening' || state === 'open'

  useLayoutEffect(() => {
    if (!active || session.signal.aborted) return
    if (suspended) return setState('paused')
    const stop = new AbortController()
    const signal = AbortSignal.any([stop.signal, session.signal])
    const end = (next: State) => {
      if (signal.aborted) return
      stop.abort()
      setState(next)
    }
    const pause = () => end('paused')
    window.addEventListener('pagehide', pause, { signal })
    document.addEventListener('visibilitychange', () => { if (document.hidden) pause() }, { signal })

    const open = async () => {
      if (document.hidden) return pause()
      // Closing or switching channels can leave the old tab's lock held briefly.
      // Do not queue a new player that could start much later without another press.
      const wait = AbortSignal.timeout(500)
      let acquired = false
      try {
        await navigator.locks.request('tally.twitch-watch', { signal: AbortSignal.any([signal, wait]) }, async () => {
          if (signal.aborted) return
          if (document.hidden) return pause()
          acquired = true
          const iframe = document.createElement('iframe')
          iframe.title = 'Twitch live channel'
          iframe.allowFullscreen = true
          iframe.referrerPolicy = 'no-referrer'
          const closed = new Promise<void>(resolve => signal.addEventListener('abort', () => {
            iframe.remove()
            resolve()
          }, { once: true }))
          host.current!.append(iframe)
          try {
            await bounded(signal, 30_000, async active => {
              const frame = await session.attach(iframe, pause, { automatic: true })
              active.throwIfAborted()
              const url = desktopTwitch(twitchLink({ kind: 'live', id: login }))
              await frame.goto(url, { waitUntil: 'commit', timeout: 20_000 })
            })
            signal.throwIfAborted()
            setState('open')
            await closed
          } finally { iframe.remove() }
        })
      } catch { end(!acquired && wait.aborted ? 'busy' : 'failed') }
    }
    void open()
    return () => stop.abort()
  }, [session, login, active, suspended])

  return <main class="watch twitch-watch">
    <div class="twitch-watch-frame" ref={host} />
    {state !== 'open' && <div class="twitch-watch-state">
      <p role="status">{{ opening: 'Opening Twitch…', busy: 'Watching in another tab.', paused: 'Playback paused.', failed: 'Couldn’t open Twitch.' }[state]}</p>
      {state !== 'opening' && <button type="button" class="primary" disabled={suspended} onClick={() => setState('opening')}>
        {state === 'paused' ? 'Resume watching' : 'Retry'}</button>}
      <button type="button" onClick={leave}>Use Tally player</button>
    </div>}
  </main>
}
