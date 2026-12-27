import type { Party } from '@banou/watch-together'
import { Gift } from 'lucide-preact'
import { useLayoutEffect, useMemo, useState } from 'preact/hooks'
import type { Session } from './auth'
import { LiveDrop } from './drops-dialog'
import { clock } from './replay'
import { openFromButton } from './sheet'

const canCoordinate = () => {
  try { return typeof navigator.locks?.request === 'function' } catch { return false }
}

/** Consent belongs to this tab's current Twitch sign-in, never to a synced FKN setting. */
export const useTwitchWatch = (session: Session | undefined, anonymous: boolean, party: Party, channel?: string) => {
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
  // Changing quality or restoring the same player can remount its controls.
  const counter = useMemo(() => ({ seconds: 0 }), [enabled, session, channel])
  return { enabled, reason, counter, toggle: () => setOwner(enabled || reason ? undefined : session) }
}

/** Count real play time only. A seek, a suspended clock or a jump to live cannot add minutes. */
export const watchedSeconds = (wall: number, media: number, rate: number) => {
  const played = media / rate
  return rate > 0 && wall > 0 && wall <= 2 && played > 0 && played <= wall + .35 ? Math.min(wall, played) : 0
}

type State = 'paused' | 'waiting' | 'playing' | 'unavailable'

/** The local clock never supplies Twitch progress. Only the tab playing under the lock reads Drops. */
export const TwitchWatch = ({ session, video, counter, game, suspended, open, showing }: {
  session: Session, video: HTMLVideoElement, counter: { seconds: number }, game?: string,
  suspended: boolean, open: () => void, showing: boolean,
}) => {
  const [state, setState] = useState<State>('paused')
  const [seconds, setSeconds] = useState(() => Math.floor(counter.seconds))
  useLayoutEffect(() => {
    if (suspended || session.signal.aborted) return setState('paused')
    const stop = new AbortController()
    const signal = AbortSignal.any([session.signal, stop.signal])
    let lock: AbortController | undefined
    const pause = () => {
      lock?.abort()
      lock = undefined
      setState('paused')
    }
    const resume = () => {
      if (document.hidden || video.paused || video.seeking || video.ended || video.readyState < 2) return pause()
      if (lock || signal.aborted) return
      lock = new AbortController()
      const active = AbortSignal.any([signal, lock.signal])
      setState('waiting')
      void navigator.locks.request('tally.twitch-watch', { signal: active }, async () => {
        if (active.aborted) return
        setState('playing')
        let time = video.currentTime
        let last = performance.now()
        video.addEventListener('timeupdate', () => {
          const now = performance.now()
          if (!document.hidden && !video.paused && !video.seeking && !video.ended && video.readyState >= 2) {
            counter.seconds += watchedSeconds((now - last) / 1000, video.currentTime - time, video.playbackRate)
            setSeconds(Math.floor(counter.seconds))
          }
          time = video.currentTime
          last = now
        }, { signal: active })
        await new Promise<void>(resolve => active.addEventListener('abort', () => resolve(), { once: true }))
      }).catch(() => { if (!active.aborted) setState('unavailable') })
    }
    for (const event of ['pause', 'ended', 'waiting', 'seeking', 'emptied', 'error']) video.addEventListener(event, pause, { signal })
    for (const event of ['playing', 'canplay', 'seeked']) video.addEventListener(event, resume, { signal })
    document.addEventListener('visibilitychange', resume, { signal })
    window.addEventListener('pagehide', pause, { signal })
    window.addEventListener('pageshow', resume, { signal })
    resume()
    return () => stop.abort()
  }, [session, video, counter, suspended])

  const label = state === 'waiting' ? 'Tracking in another tab' : state === 'unavailable' ? 'Tracking unavailable' :
    state === 'paused' ? 'Watch time paused' : 'Watched in Tally'
  return <button type="button" class="watch-clock" data-tracking={state} aria-label="Watch time and Drops"
    title={label + ' · ' + clock(seconds)} aria-haspopup="dialog" onClick={openFromButton(open)}>
    <Gift size={16} aria-hidden="true" />
    <span class="watch-values">
      <span><span class="watch-label">{label} </span><time dateTime={'PT' + seconds + 'S'}>{clock(seconds)}</time></span>
      {state === 'playing' && game && !showing && <LiveDrop session={session} game={game} />}
    </span>
  </button>
}
