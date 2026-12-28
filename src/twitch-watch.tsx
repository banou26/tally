import type { Party } from '@banou/watch-together'
import { useSyncExternalStore } from 'preact/compat'
import { Gift } from 'lucide-preact'
import { useLayoutEffect, useMemo, useState } from 'preact/hooks'
import type { Session } from './auth'
import { LiveDrop } from './drops-dialog'
import type { PlayerAudio } from './player/audio'
import { hasStreamAudio } from './player/breaks'
import type { StreamControls } from './player/engine'
import { clock } from './replay'
import { openFromButton } from './sheet'

const canCoordinate = () => {
  try { return typeof navigator.locks?.request === 'function' } catch { return false }
}

/** Consent belongs to this tab's current Twitch sign-in, never to a synced FKN setting. */
export const useTwitchWatch = (session: Session | undefined, anonymous: boolean, party: Party,
  { channel, video, stream, audio, suspended }: Playback) => {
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
  const counter = useMemo(watchClock, [enabled, session, channel])
  useLayoutEffect(() => {
    if (!enabled || !session || !channel || !video?.parentElement || !stream?.live || suspended || session.signal.aborted) return counter.update('paused')
    return track(session, video, stream, audio, counter)
  }, [enabled, session, channel, video, stream, audio, counter, suspended])
  return { enabled, reason, counter, toggle: () => setOwner(enabled || reason ? undefined : session) }
}

/** Count real play time only. A seek, a suspended clock or a jump to live cannot add minutes. */
export const watchedSeconds = (wall: number, media: number, rate: number) => {
  const played = media / rate
  return rate > 0 && wall > 0 && wall <= 2 && played > 0 && played <= wall + .35 ? Math.min(wall, played) : 0
}

type State = 'paused' | 'waiting' | 'playing' | 'listening' | 'unavailable'

// The badge leaves with the toolbar when browsing. The clock and its lock belong to playback.
const watchClock = () => {
  let elapsed = 0
  let snapshot = { state: 'paused' as State, seconds: 0 }
  const listeners = new Set<() => void>()
  return {
    read: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    update(state: State, delta = 0) {
      elapsed += delta
      const seconds = Math.floor(elapsed)
      if (snapshot.state === state && snapshot.seconds === seconds) return
      snapshot = { state, seconds }
      for (const listener of listeners) listener()
    },
  }
}
type Clock = ReturnType<typeof watchClock>

type Playback = {
  channel?: string
  video?: HTMLVideoElement
  stream?: StreamControls
  audio: PlayerAudio
  suspended: boolean
}

const track = (session: Session, video: HTMLVideoElement, stream: StreamControls, audio: PlayerAudio, counter: Clock) => {
  const stop = new AbortController()
  const signal = AbortSignal.any([session.signal, stop.signal])
  let lock: AbortController | undefined
  let acquired = false
  let away = false
  let sample: { media: HTMLVideoElement, time: number, wall: number } | undefined
  const pause = () => {
    lock?.abort()
    lock = undefined
    acquired = false
    sample = undefined
    counter.update('paused')
  }
  const source = () => {
    if (!document.hidden) return video
    // A temporary hold or a card preview returns only the viewer's saved preference.
    const out = audio.output(video)
    if (out instanceof HTMLVideoElement) return out
  }
  const playback = () => {
    if (away || !stream.live || video.paused || video.seeking || video.ended || !video.isConnected) return
    if (!document.hidden) return video.readyState >= 2 ? video : undefined
    // During a break the main video can be muted while the other one carries sound.
    const out = source()
    if (!out || out.muted || !out.volume || out.paused || out.seeking || out.ended || out.readyState < 3) return
    if (out !== video || hasStreamAudio(stream.metrics?.().codecs)) return out
  }
  const refresh = (event?: Event) => {
    if (signal.aborted) return
    const media = playback()
    if (!media) return pause()
    if (acquired) {
      const wall = performance.now()
      const time = media.currentTime
      const delta = sample?.media === media && event?.type === 'timeupdate'
        ? watchedSeconds((wall - sample.wall) / 1000, time - sample.time, media.playbackRate) : 0
      sample = { media, time, wall }
      counter.update(document.hidden ? 'listening' : 'playing', delta)
      return
    }
    if (lock) return
    lock = new AbortController()
    const active = AbortSignal.any([signal, lock.signal])
    counter.update('waiting')
    void navigator.locks.request('tally.twitch-watch', { signal: active }, async () => {
      if (active.aborted) return
      acquired = true
      refresh()
      if (!active.aborted) await new Promise<void>(resolve => active.addEventListener('abort', () => resolve(), { once: true }))
    }).catch(() => { if (!active.aborted) counter.update('unavailable') })
  }
  const events = ['playing', 'canplay', 'seeked', 'volumechange', 'pause', 'ended', 'waiting', 'seeking', 'emptied', 'error', 'timeupdate']
  const observe = (event: Event) => {
    if (event.type === 'timeupdate') {
      if (acquired && event.target === sample?.media) refresh(event)
      return
    }
    const current = source()
    if (event.target !== video && event.target !== current) return
    if (event.target === current && ['waiting', 'emptied', 'error', 'seeking', 'ended', 'pause'].includes(event.type)) return pause()
    refresh()
  }
  // The videos share a parent. A handoff forwards the new volume to the main video.
  for (const type of events) video.parentElement!.addEventListener(type, observe, { signal, capture: true })
  document.addEventListener('visibilitychange', refresh, { signal })
  // A late media event must not reclaim the lock for a page in the back-forward cache.
  window.addEventListener('pagehide', () => { away = true; pause() }, { signal })
  window.addEventListener('pageshow', () => { away = false; refresh() }, { signal })
  refresh()
  return () => stop.abort()
}

/** The local clock never supplies Twitch progress. Only a visible, playing tab reads Drops. */
export const TwitchWatch = ({ session, counter, game, open, showing }: {
  session: Session, counter: Clock, game?: string, open: () => void, showing: boolean,
}) => {
  const { state, seconds } = useSyncExternalStore(counter.subscribe, counter.read)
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
