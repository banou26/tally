import type { Social } from '@banou/social'
import type { Target } from './routes'

import { Users } from 'lucide-preact'
import { defaultName } from '@banou/social/names'
import { inviteFromHash } from '@banou/watch-together/invite'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { showActivity } from './party'
import type { watchParty } from './party'
import { route } from './routes'

const Activity = ({ social, target }: { social: Social, target: Target }) => {
  const stop = useRef<(() => void) | undefined>(undefined)
  const [state, setState] = useState<'off' | 'asking' | 'active' | 'declined'>('off')
  const clear = () => {
    stop.current?.()
    stop.current = undefined
    setState('off')
  }
  useLayoutEffect(() => {
    const ended = (event: Event) => {
      if (event.target instanceof HTMLVideoElement && event.target.closest('.player')) clear()
    }
    document.addEventListener('ended', ended, true)
    window.addEventListener('pagehide', clear)
    return () => {
      document.removeEventListener('ended', ended, true)
      window.removeEventListener('pagehide', clear)
      stop.current?.()
    }
  }, [])
  return <>
    <button type="button" onClick={() => {
      if (state === 'active' || state === 'asking') return clear()
      setState('asking')
      stop.current = showActivity(social, target, active => setState(active ? 'active' : 'declined'))
    }}>{state === 'active' ? 'Stop sharing activity' : state === 'asking' ? 'Cancel sharing' : 'Show this on Social'}</button>
    {state === 'declined' && <p role="status">Activity sharing is off.</p>}
  </>
}

/** Keeps one party across navigation. Social sharing is requested separately for each selection. */
export const Together = ({ target, watch }: { target: Target | undefined, watch: ReturnType<typeof watchParty> }) => {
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
      <Users size={19} />{state.status === 'active' ? 'Party · ' + state.members.length : <span>Watch together</span>}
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
        {target && social && <Activity key={hash} social={social} target={target} />}
        {error && <p role="alert">{error}</p>}
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </form>
    </dialog>
  </>
}
