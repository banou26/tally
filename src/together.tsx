import type { Presence, Social } from '@banou/social'
import type { OverlayOptions } from './chat/overlay-options'
import type { Target } from './routes'

import { Check, Copy, MessageCircle, Radio, RefreshCw, UserMinus, UsersRound, X } from 'lucide-preact'
import type { Party, PartyState } from '@banou/watch-together'
import { createPortal } from 'preact/compat'
import { defaultName } from '@banou/social/names'
import { DEFAULT_PARTY_PATH, inviteFromHash } from '@banou/watch-together/invite'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'

import { activityController, buildActivity, type ActivityInfo, type watchParty } from './party'
import { Avatar } from './ui'
import { PartyChat } from './party-chat'
import { clock } from './replay'
import './party.css'
import { route, site } from './routes'

const playbackOf = (target: Target, video?: HTMLVideoElement): ActivityInfo['playback'] => {
  if (target.kind === 'live' || !video || !Number.isFinite(video.currentTime)) return
  return {
    position: Math.max(0, video.currentTime),
    duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined,
    rate: Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1,
    paused: video.paused,
  }
}

const Activity = ({ social, target, info, video, since, party, auto, sharing }: {
  social: Social
  party: Party
  auto: boolean
  sharing: (enabled: boolean) => void
  target: Target
  info?: Omit<ActivityInfo, 'playback'>
  video?: HTMLVideoElement
  since: number
}) => {
  const controller = useRef<ReturnType<typeof activityController> | undefined>(undefined)
  const [state, setState] = useState<'off' | 'asking' | 'active' | 'declined'>('off')
  const merged = (): ActivityInfo | undefined => {
    const playback = target.kind === 'live'
      ? { position: (Date.now() - since) / 1000, paused: !video || video.paused }
      : playbackOf(target, video)
    return info || playback ? { ...info, playback } : undefined
  }
  const clear = () => {
    controller.current?.stop()
    controller.current = undefined
    sharing(false)
    setState('off')
  }
  useLayoutEffect(() => {
    // The primary video can move into a different document during playback.
    video?.addEventListener('ended', clear)
    return () => video?.removeEventListener('ended', clear)
  }, [video])
  useLayoutEffect(() => {
    window.addEventListener('pagehide', clear)
    return () => {
      window.removeEventListener('pagehide', clear)
      controller.current?.stop()
      sharing(false)
    }
  }, [])
  useEffect(() => {
    if (state !== 'asking' && state !== 'active') return
    controller.current?.update(merged(), auto)
    if (state !== 'active') return
    let expiry: number | undefined
    // Social takes a paused activity down after two minutes. Outside a party that also ends the sharing.
    const expirePause = () => {
      clearInterval(expiry)
      if (!video || video.paused) expiry = window.setInterval(() => {
        if (party.getState().status !== 'active') clear()
      }, 120_000)
    }
    expirePause()
    const push = (event: Event) => {
      if (!video || video.ended) return
      if (event.type === 'seeked' && Number.isFinite(video.duration) && video.duration - video.currentTime < 1) return
      expirePause()
      controller.current?.update(merged())
    }
    // A stream that fails is unloaded, which pauses it without a pause event.
    const events = ['play', 'pause', 'emptied', 'seeked', 'ratechange'] as const
    for (const name of events) video?.addEventListener(name, push)
    return () => {
      clearInterval(expiry)
      for (const name of events) video?.removeEventListener(name, push)
    }
  }, [state, info?.title, info?.name, info?.game, info?.image, info?.avatar, target.kind, target.id, video, auto])
  return <>
    <button type="button" onClick={() => {
      if (state === 'active' || state === 'asking') return clear()
      setState('asking')
      controller.current = activityController(
        social,
        target,
        active => {
          sharing(active)
          setState(active ? 'active' : 'declined')
        },
        merged(), party, auto,
      )
    }}>{state === 'active' ? 'Stop sharing activity' : state === 'asking' ? 'Cancel sharing' : 'Show this on Social'}</button>
    {state === 'declined' && <p role="status">Activity sharing is off.</p>}
  </>
}

type Watch = ReturnType<typeof watchParty>
type Active = Extract<PartyState, { status: 'active' }>

const dialogs = new WeakMap<Party, () => void>()

/** A second way into the same room when the player is in theater or the top bar is out of view. */
export const PartyBadge = ({ watch, sharing }: { watch: Watch, sharing: boolean }) => {
  const { party } = watch
  const [state, setState] = useState(party.getState)
  useLayoutEffect(() => party.subscribe(setState), [party])
  const active = state.status === 'active'
  if (!active && !sharing) return null
  return <button type="button" class="party-badge" aria-label={active ? 'Open party' : 'Manage shared activity'}
    title={sharing ? 'Sharing activity via Social' : 'Watch together'} aria-haspopup="dialog"
    onClick={() => dialogs.get(party)?.()}>
    {sharing && <Radio size={18} role="img" aria-label="Sharing activity" />}
    {active && <><UsersRound size={17} /><span class="party-title">Together ·</span>{state.members.length}</>}
  </button>
}

const Preview = ({ target, info, video }: { target: Target, info?: ActivityInfo, video?: HTMLVideoElement }) => {
  const { title, detail, image, icon } = buildActivity(target, info)
  const [seconds, setSeconds] = useState(() => playbackOf(target, video)?.position)
  useEffect(() => {
    if (!video || target.kind === 'live') return
    const tick = () => setSeconds(Math.floor(video.currentTime))
    tick()
    video.addEventListener('timeupdate', tick)
    return () => video.removeEventListener('timeupdate', tick)
  }, [video])
  return <div class="party-preview">
    {image ? <img alt="" src={image} referrerPolicy="no-referrer" /> : <Avatar name={info?.name || title} src={icon} size={44} />}
    <div><strong>{title}</strong><small>{detail}{seconds != null ? ' · ' + clock(seconds) : ''}</small></div>
  </div>
}

const displayName = (party: Party, id: string, presence?: Presence) => {
  const person = presence?.of(id).person
  return person?.displayName || person?.name || party.nameOf(id) || defaultName(id)
}

const Roster = ({ watch, state, presence, announce, toggle, error }: {
  watch: Watch, state: Active, presence?: Presence, announce: boolean, toggle: () => void, error: (text: string) => void,
}) => {
  const { party } = watch
  const [changing, setChanging] = useState(false)
  const [removing, setRemoving] = useState<string>()
  const [notice, setNotice] = useState('')
  const [, refresh] = useState(0)
  useLayoutEffect(() => party.onPresence(() => refresh(value => value + 1)), [party])
  useEffect(() => {
    if (removing && !state.members.includes(removing)) setRemoving(undefined)
  }, [state.members, removing])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 2500)
    return () => clearTimeout(timer)
  }, [notice])

  const change = async (id: string, action: 'pass' | 'reclaim' | 'remove') => {
    const current = party.getState()
    if (changing || current.status !== 'active' || current.invite !== state.invite || !current.members.includes(id)) return
    if (!current.isOwner && (action !== 'pass' || !current.isLeader)) return
    setChanging(true)
    setRemoving(undefined)
    error('')
    try {
      if (action === 'remove') await party.kick(id)
      else if (action === 'pass') await party.transferLeader(id)
      else await party.reclaimLeader()
    } catch {
      if (party.invite() === state.invite) {
        error(action === 'remove' ? 'Couldn’t remove this member.' : 'Couldn’t change the leader. Try again.')
      }
    } finally { setChanging(false) }
  }

  return <>
    <p class="party-summary">{state.isLeader ? 'You lead' : 'Following ' + displayName(party, state.leader, presence)} · {state.members.length} in party</p>
    <ul class="party-roster" aria-label="Who controls playback?">
      {party.roster().map(member => {
        const person = presence?.of(member.id).person
        const name = displayName(party, member.id, presence)
        return <li key={member.id}>
          <div class="party-member">
            <Avatar name={name} size={36} src={person?.picture?.startsWith('blob:') ? person.picture : undefined} />
            <bdi>{name}{member.self ? ' (you)' : ''}{person && <small>@{person.name}{person.friend ? ' · Friend' : ''}</small>}</bdi>
            {member.leader ? <strong><Check size={15} />Leading</strong> :
              member.self && state.isOwner ?
                <button type="button" disabled={changing} onClick={() => void change(member.id, 'reclaim')}>Take back control</button>
              : !member.self && (state.isOwner || state.isLeader) &&
                <button type="button" disabled={changing} title={'Pass control to ' + name}
                  aria-label={state.members.length > 2 ? 'Pass control to ' + name : undefined}
                  onClick={() => void change(member.id, 'pass')}>Pass control</button>}
            {state.isOwner && !member.self && <button type="button" class="icon-button" title={'Remove ' + name}
              aria-label={'Remove ' + name} aria-expanded={removing === member.id} disabled={changing}
              onClick={() => setRemoving(removing === member.id ? undefined : member.id)}><UserMinus size={16} /></button>}
          </div>
          {removing === member.id && state.isOwner && <div class="party-remove">
            <span>Remove {name} from the party?</span>
            <button type="button" onClick={() => setRemoving(undefined)}>Cancel</button>
            <button type="button" disabled={changing} onClick={() => void change(member.id, 'remove')}>Remove member</button>
          </div>}
        </li>
      })}
    </ul>
    <label class="party-announce">Announce joins<input type="checkbox" checked={announce} onChange={toggle} /></label>
    <div class="party-actions">
      <button type="button" onClick={() => void party.leave()}>Leave party</button>
      {state.members.length > 1 && <button type="button" class="primary" onClick={() => {
        error('')
        setNotice(watch.sync() ? state.isLeader ? 'Playback update sent' : 'Sync requested' : 'Playback sync unavailable.')
      }}><RefreshCw size={16} />Sync playback</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
  </>
}

const Invite = ({ party, invite }: { party: Party, invite: string }) => {
  const field = useRef<HTMLInputElement>(null)
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const copy = async () => {
    if (party.invite() !== invite) return
    try {
      await navigator.clipboard.writeText(invite)
      setCopied(true)
      setFailed(false)
    } catch {
      field.current?.select()
      setFailed(true)
    }
  }
  return <div class="party-invite">
    <label>Invite code<input ref={field} autoComplete="off" readOnly value={invite}
      onFocus={event => event.currentTarget.select()} /></label>
    <button type="button" onClick={() => void copy()}>
      {copied ? <><Check size={16} />Copied</> : <><Copy size={16} />Copy invite</>}
    </button>
    {failed && <p role="status">Select and copy the code.</p>}
  </div>
}

/** Keep the party across navigation. Activity sharing stays opt-in for each public selection. */
export const Together = ({ target, watch, activityInfo, video, invite, auto, toggleAuto, sharing, messages, allowOverlay }: {
  target: Target | undefined
  watch: Watch
  invite?: string
  auto: boolean
  toggleAuto: () => void
  sharing: (enabled: boolean) => void
  activityInfo?: Omit<ActivityInfo, 'playback'>
  video?: HTMLVideoElement
  messages: OverlayOptions
  allowOverlay: boolean
}) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const { party } = watch
  const [state, setState] = useState(party.getState)
  const [error, setError] = useState('')
  const [social, setSocial] = useState<Social>()
  const [presence, setPresence] = useState<Presence>()
  const [revision, refresh] = useState(0)
  const [chatOpen, setChatOpen] = useState(false)
  const room = state.status === 'active' ? watch.room : undefined
  useLayoutEffect(() => {
    setChatOpen(false)
    setPresence(undefined)
    if (!room) return
    let current = true
    let people: Presence | undefined
    let stop: (() => void) | undefined
    void import('@banou/social').then(({ social }) => {
      if (!current || room !== watch.room || !social.presence) return
      people = social.presence(room)
      stop = people.on(() => refresh(n => n + 1))
      setPresence(people)
    }).catch(() => {})
    return () => {
      current = false
      stop?.()
      people?.end()
    }
  }, [room])
  const [viewing, setViewing] = useState(false)
  const [announce, setAnnounce] = useState(false)
  const [arrival, setArrival] = useState('')
  const hash = target && route(target)
  // A live stream has no position of its own, so its activity shows the time since the player opened it.
  const since = useMemo(() => Date.now(), [hash, video])

  useLayoutEffect(() => { watch.select(hash) }, [hash])
  useEffect(() => {
    const leave = () => { void party.leave() }
    const off = party.subscribe(setState)
    if (invite) void party.join(invite).then(() => {
      if (party.getState().status === 'failed') dialogs.get(party)?.()
    })
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      off()
      leave()
    }
  }, [party])
  useEffect(() => {
    if (state.status !== 'active') setAnnounce(false)
    if (!announce || state.status !== 'active') {
      setArrival('')
      return
    }
    let members = state.members
    return party.subscribe(next => {
      if (next.status !== 'active') return
      const joined = next.members.filter(id => !members.includes(id) && id !== next.self)
      members = next.members
      if (joined.length) setArrival(joined.map(id => displayName(party, id, presence)).join(', ') + ' joined the party')
    })
  }, [party, announce, state.status, presence])
  useEffect(() => {
    if (!arrival) return
    const timer = setTimeout(() => setArrival(''), 4000)
    return () => clearTimeout(timer)
  }, [arrival])

  const open = () => {
    setChatOpen(false)
    setViewing(true)
    setError('')
    dialog.current?.showModal()
    if (!social) void import('@banou/social').then(module => setSocial(module.social), () => setError('Social unavailable.'))
  }
  useLayoutEffect(() => {
    dialogs.set(party, open)
    return () => { dialogs.delete(party) }
  }, [party, social])
  const join = (form: HTMLFormElement) => {
    const code = String(new FormData(form).get('invite') ?? '').trim()
    const link = URL.parse(code)
    const invite = link?.origin === site && link.pathname === DEFAULT_PARTY_PATH
      ? inviteFromHash(link.hash, site) : inviteFromHash(code, location.origin)
    if (!invite) return setError('Check the invite code.')
    setError('')
    void party.join(invite)
  }

  return <>
    <button type="button" class="party" title="Watch together" aria-label="Watch together" aria-haspopup="dialog"
      aria-expanded={viewing} onClick={open}>
      <UsersRound size={20} />{state.status === 'active' && <span>{state.members.length}</span>}
    </button>
    {createPortal(<>
      {!viewing && arrival && <div role="status" class="party-arrival">{arrival}</div>}
      <dialog class="party-sheet" ref={dialog} aria-labelledby="party-title"
        onClose={() => setViewing(false)} onClick={event => { if (event.target === event.currentTarget) dialog.current?.close() }}>
        <div class="dialog-heading">
          <h2 id="party-title">Watch together</h2>
          <button type="button" class="icon-button" aria-label="Close" onClick={() => dialog.current?.close()}>Close<X size={18} /></button>
        </div>
        <form onSubmit={event => {
          event.preventDefault()
          if (state.status !== 'active' && state.status !== 'joining') join(event.currentTarget)
        }}>
          {viewing && target && <Preview key={hash} target={target} info={activityInfo} video={video} />}
          {viewing && (state.status === 'active' ? <>
            <Roster key={state.roomId} watch={watch} state={state} presence={presence} announce={announce}
              toggle={() => setAnnounce(!announce)} error={setError} />
            <button type="button" onClick={() => {
              dialog.current?.close()
              setChatOpen(true)
            }}><MessageCircle size={17} />Party chat</button>
            {arrival && <p role="status">{arrival}</p>}
            <Invite key={state.roomId} party={party} invite={state.invite} />
          </> : state.status === 'joining' ?
            <button type="button" onClick={() => void party.leave()}>Cancel connection</button> :
            <>
              <button type="button" class="primary" onClick={() => {
                setError('')
                void party.create()
              }}><UsersRound size={17} />Start a party</button>
              <div class="party-invite">
                <label>Invite code<input name="invite" autoComplete="off" spellcheck={false} maxLength={384} required /></label>
                <button>Join party</button>
              </div>
              {state.status === 'failed' && <p role="alert">Could not connect. Try again.</p>}
              {state.status === 'ended' && state.reason !== 'left' && <p role="status">Party ended.</p>}
            </>)}
          {target && social && <div class="party-sharing" key={'share:' + hash}>
            <label class="party-announce">Start Watch Together when sharing your activity
              <input type="checkbox" checked={auto} onChange={toggleAuto} />
            </label>
            <Activity social={social} target={target} info={activityInfo} video={video} since={since}
              party={party} auto={auto} sharing={sharing} />
          </div>}
          {error && <p role="alert">{error}</p>}
        </form>
      </dialog>
    </>, document.body)}
    {state.status === 'active' && <PartyChat key={state.roomId} chat={watch.chat} open={chatOpen}
      toggle={setChatOpen} visible={!viewing} video={allowOverlay ? video : undefined}
      settings={messages} name={id => displayName(party, id, presence)} revision={revision} />}
  </>
}
