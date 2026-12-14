import type { Social } from '@banou/social'
import type { Target } from './routes'

import { Users } from 'lucide-preact'
import { defaultName } from '@banou/social/names'
import { inviteFromHash } from '@banou/watch-together/invite'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { activityController, type ActivityInfo, type watchParty } from './party'
import { route } from './routes'

const playbackOf = (target: Target, video?: HTMLVideoElement): ActivityInfo['playback'] => {
  if (target.kind === 'live' || !video || !Number.isFinite(video.currentTime)) return
  return {
    position: Math.max(0, video.currentTime),
    duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined,
    rate: Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1,
    paused: video.paused,
  }
}

const Activity = ({ social, target, info, video }: {
  social: Social
  target: Target
  info?: Omit<ActivityInfo, 'playback'>
  video?: HTMLVideoElement
}) => {
  const controller = useRef<ReturnType<typeof activityController> | undefined>(undefined)
  const [state, setState] = useState<'off' | 'asking' | 'active' | 'declined'>('off')
  const merged = (): ActivityInfo | undefined => {
    const playback = playbackOf(target, video)
    return info || playback ? { ...info, playback } : undefined
  }
  const clear = () => {
    controller.current?.stop()
    controller.current = undefined
    setState('off')
  }
  useLayoutEffect(() => {
    const ended = (event: Event) => {
      if (event.target instanceof HTMLVideoElement && event.target.matches('.player > .main-video')) clear()
    }
    document.addEventListener('ended', ended, true)
    window.addEventListener('pagehide', clear)
    return () => {
      document.removeEventListener('ended', ended, true)
      window.removeEventListener('pagehide', clear)
      controller.current?.stop()
    }
  }, [])
  useEffect(() => {
    if (state !== 'asking' && state !== 'active') return
    controller.current?.update(merged())
    if (state !== 'active' || target.kind === 'live' || !video) return
    const push = (event: Event) => {
      if (video.ended) return
      if (event.type === 'seeked' && Number.isFinite(video.duration) && video.duration - video.currentTime < 1) return
      controller.current?.update(merged())
    }
    const events = ['play', 'pause', 'seeked', 'ratechange'] as const
    for (const name of events) video.addEventListener(name, push)
    return () => {
      for (const name of events) video.removeEventListener(name, push)
    }
  }, [state, info?.title, info?.name, info?.game, info?.image, info?.avatar, target.kind, target.id, video])
  return <>
    <button type="button" onClick={() => {
      if (state === 'active' || state === 'asking') return clear()
      setState('asking')
      controller.current = activityController(
        social,
        target,
        active => setState(active ? 'active' : 'declined'),
        merged(),
      )
    }}>{state === 'active' ? 'Stop sharing activity' : state === 'asking' ? 'Cancel sharing' : 'Show this on Social'}</button>
    {state === 'declined' && <p role="status">Activity sharing is off.</p>}
  </>
}

/** Keeps one party across navigation. Social sharing is requested separately for each selection. */
export const Together = ({ target, watch, activityInfo, video }: {
  target: Target | undefined
  watch: ReturnType<typeof watchParty>
  activityInfo?: Omit<ActivityInfo, 'playback'>
  video?: HTMLVideoElement
}) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const next = useRef<HTMLSelectElement>(null)
  const { party } = watch
  const [state, setState] = useState(party.getState)
  const [error, setError] = useState('')
  const [social, setSocial] = useState<Social>()
  const [copied, setCopied] = useState(false)
  const [changing, setChanging] = useState(false)
  const hash = target && route(target)

  useLayoutEffect(() => { watch.select(hash) }, [hash])
  useEffect(() => {
    const leave = () => { void party.leave() }
    const off = party.subscribe(setState)
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      off()
      leave()
    }
  }, [])

  const open = () => {
    setCopied(false)
    setError('')
    dialog.current?.showModal()
    if (!social) void import('@banou/social').then(module => setSocial(module.social), () => setError('Social unavailable.'))
  }
  const join = (form: HTMLFormElement) => {
    const code = String(new FormData(form).get('invite') ?? '').trim()
    const invite = inviteFromHash(code, location.origin)
    if (!invite) return setError('Check the invite code.')
    setError('')
    void party.join(invite)
  }
  const handoff = async (id?: string) => {
    if (changing || state.status !== 'active') return
    setChanging(true)
    setError('')
    try {
      if (id) await party.transferLeader(id)
      else await party.reclaimLeader()
    } catch {
      if (party.invite() === state.invite) setError('Couldn’t change the leader. Try again.')
    } finally { setChanging(false) }
  }
  return <>
    <button type="button" class="party" title="Watch together" aria-label="Watch together" onClick={open}>
      <Users size={20} />{state.status === 'active' && <span>{state.members.length}</span>}
    </button>
    <dialog ref={dialog} aria-labelledby="party-title">
      <form onSubmit={event => {
        event.preventDefault()
        if (state.status !== 'active' && state.status !== 'joining') join(event.currentTarget)
      }}>
        <h2 id="party-title">Watch together</h2>
        {state.status === 'active' ? <>
          <p>{state.isLeader ? 'You lead' : 'Following ' + defaultName(state.leader)} · {state.members.length} in party</p>
          <label>Invite code<input readOnly value={state.invite} onFocus={event => event.currentTarget.select()} /></label>
          <button type="button" onClick={async () => {
            try {
              await navigator.clipboard.writeText(state.invite)
              setCopied(true)
            } catch {
              setError('Select and copy the code.')
            }
          }}>{copied ? 'Copied' : 'Copy invite'}</button>
          {state.isLeader && state.members.length > 1 && <div class="party-lead">
            <select aria-label="New leader" ref={next} disabled={changing}>
              {state.members.filter(id => id !== state.self).map(id =>
                <option value={id} key={id}>{defaultName(id)}</option>)}
            </select>
            <button type="button" disabled={changing} onClick={() => void handoff(next.current!.value)}>Pass control</button>
          </div>}
          {state.isOwner && !state.isLeader && <button type="button" disabled={changing}
            onClick={() => void handoff()}>Take back control</button>}
          <button type="button" onClick={() => void party.leave()}>Leave party</button>
        </> : state.status === 'joining' ?
          <button type="button" onClick={() => void party.leave()}>Cancel connection</button> :
          <>
            <button type="button" class="primary" onClick={() => {
              setError('')
              setCopied(false)
              void party.create()
            }}>Start a party</button>
            <label>Invite code<input name="invite" autoComplete="off" spellcheck={false} required /></label>
            <button>Join party</button>
            {state.status === 'failed' && <p role="alert">Could not connect. Try again.</p>}
            {state.status === 'ended' && state.reason !== 'left' && <p role="status">Party ended.</p>}
          </>}
        {target && social && <Activity key={hash} social={social} target={target} info={activityInfo} video={video} />}
        {error && <p role="alert">{error}</p>}
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </form>
    </dialog>
  </>
}
