import type { Presence, Want } from '@banou/social'
import type { OverlayOptions } from './chat/overlay-options'
import type { Target } from './routes'

import { Check, Copy, MessageCircle, Radio, RefreshCw, UserMinus, UsersRound } from 'lucide-preact'
import type { Party, PartyState } from '@banou/watch-together'
import { createPortal } from 'preact/compat'
import { defaultName } from '@banou/social/names'
import { DEFAULT_PARTY_PATH, inviteFromHash, partyLink } from '@banou/watch-together/invite'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'

import { ActivityChoices, useSocial, type ActivityOptions } from './activity-choices'
import { buildActivity, pageOf, shareActivity, type ActivityInfo, type Shared, type watchParty } from './party'
import { Avatar } from './ui'
import { PartyChat } from './party-chat'
import { clock } from './replay'
import { openFromButton, Sheet } from './sheet'
import './party.css'
import { route, site } from './routes'

const playbackOf = (target: Target, opened: number, video?: HTMLVideoElement): ActivityInfo['playback'] => {
  const paused = !video || video.paused
  // A live stream has no position of its own, so its activity shows the time since the player opened it.
  if (target.kind === 'live') return { position: (Date.now() - opened) / 1000, paused }
  // To catch up, Watch Together plays up to 5 percent faster or slower for a while. The times shown leave that out.
  const rate = video && Math.round(video.playbackRate * 4) / 4
  return { position: video?.currentTime ?? 0, duration: video?.duration, rate, paused }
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
    onClick={openFromButton(() => dialogs.get(party)?.())}>
    {sharing && <Radio size={18} role="img" aria-label="Sharing activity" />}
    {active && <><UsersRound size={17} /><span class="party-title">Together ·</span>{state.members.length}</>}
  </button>
}

const Preview = ({ target, info, video }: { target: Target, info?: ActivityInfo, video?: HTMLVideoElement }) => {
  const { title, detail, image, icon } = buildActivity(target, info)
  const [seconds, setSeconds] = useState<number>()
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

/** Social marks the viewer's friends in the room once they allow it there. Its window also leads to a sign-in and a name. */
const Friends = () => {
  const { social, access } = useSocial()
  if (!access || (access.ready ? access.friends : access.reason === 'unavailable')) return null
  // Social 0.1.4 takes this one without a type for it.
  return <button type="button" class="text-button" onClick={() => void social!.ask({ friends: true } as Want)}>Show friends from Social</button>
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
    <div class="party-summary">
      {watch.deserted ? <p role="status">Nobody else is here.</p> :
        <p>{state.isLeader ? 'You lead' : 'Following ' + displayName(party, state.leader, presence)} · {state.members.length} in party</p>}
      <Friends />
    </div>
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
  const link = partyLink(site, invite)
  const field = useRef<HTMLInputElement>(null)
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const copy = async () => {
    if (party.invite() !== invite) return
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      setFailed(false)
    } catch {
      field.current?.select()
      setFailed(true)
    }
  }
  return <div class="party-invite">
    <label>Invite link<input ref={field} autoComplete="off" readOnly value={link}
      onFocus={event => event.currentTarget.select()} /></label>
    <button type="button" onClick={() => void copy()}>
      {copied ? <><Check size={16} />Copied</> : <><Copy size={16} />Copy invite</>}
    </button>
    {failed && <p role="status">Select and copy the link.</p>}
  </div>
}

/** Keep the party across navigation, and share what plays for as long as the viewer's switch is on.
 * A rewound live stream leads the party into its recording, the `target`, and is shared as its channel, the `page`.
 * Until the account's settings are read (`settled`), the switch may be an old copy, and nothing is shared. */
export const Together = ({ target, page, here, surface, watch, activityInfo, video, invite, activity, settled, setActivity, sharing, messages, allowOverlay }: {
  target: Target | undefined
  page: Target | undefined
  here: string | number | undefined
  surface: Element | null
  watch: Watch
  invite?: string | null
  activity: ActivityOptions
  settled: boolean
  setActivity: (patch: Partial<ActivityOptions>) => void
  sharing: (shown: boolean) => void
  activityInfo?: Omit<ActivityInfo, 'playback'>
  video?: HTMLVideoElement
  messages: OverlayOptions
  allowOverlay: boolean
}) => {
  const { party } = watch
  const [state, setState] = useState(party.getState)
  const [error, setError] = useState('')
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
  const pageHash = page && route(page)
  const opened = useMemo(() => Date.now(), [pageHash, video])
  const left = useRef(false)
  const shared = useRef<() => Shared>(undefined)
  shared.current = () => ({
    target: left.current ? undefined : page,
    info: page && { ...activityInfo, playback: playbackOf(page, opened, video) },
    ended: video?.ended,
    invite: activity.autoWatchTogether,
  })
  const share = useRef<ReturnType<typeof shareActivity>>(undefined)
  const update = () => share.current?.refresh()

  const on = settled && activity.shareActivity
  const [, redraw] = useState(0)
  useLayoutEffect(() => watch.onFollowed(() => redraw(n => n + 1)), [watch])
  const away = !!watch.followed && pageOf(watch.followed) !== '#/' + here
  useLayoutEffect(() => { watch.select(hash) }, [hash])
  useEffect(() => {
    if (!on) return
    let current = true
    void import('@banou/social').then(({ social }) => {
      if (current) share.current = shareActivity(social, watch, () => shared.current!(), sharing)
    }).catch(() => {})
    return () => {
      current = false
      share.current?.stop()
      share.current = undefined
    }
  }, [party, on])
  useEffect(update, [pageHash, video, activity.autoWatchTogether, JSON.stringify(activityInfo)])
  useEffect(() => {
    // A video that ends pauses too. A stream that fails is unloaded, which pauses it without a pause event.
    const events = ['playing', 'pause', 'emptied', 'seeked', 'ratechange'] as const
    for (const name of events) video?.addEventListener(name, update)
    return () => { for (const name of events) video?.removeEventListener(name, update) }
  }, [video])
  useEffect(() => {
    // The browser can bring the page back as it was. The room holds the viewer's place for 20 seconds, also for a reload.
    const back = () => {
      left.current = false
      update()
    }
    const leave = () => {
      left.current = true
      update()
    }
    const off = party.subscribe(setState)
    // A broken link replaces the last party just as a new one would, even on the next reload.
    if (invite === null) watch.memory.removeItem('invite')
    else void (invite ? party.join(invite) : party.resume()).then(() => {
      if (party.getState().status === 'failed' || watch.deserted) dialogs.get(party)?.()
    })
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', back)
    return () => {
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', back)
      off()
      leave()
      void party.leave()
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
  }
  useLayoutEffect(() => {
    dialogs.set(party, open)
    return () => { dialogs.delete(party) }
  }, [party])
  const join = (form: HTMLFormElement) => {
    const code = String(new FormData(form).get('invite') ?? '').trim()
    const link = URL.parse(code)
    const invite = link?.origin === site && link.pathname === DEFAULT_PARTY_PATH
      ? inviteFromHash(link.hash, site) : inviteFromHash(code, location.origin)
    if (!invite) return setError('Check the invite.')
    setError('')
    void party.join(invite)
  }

  return <>
    <button type="button" class="party" title="Watch together" aria-label="Watch together" aria-haspopup="dialog"
      aria-expanded={viewing} onClick={openFromButton(open)}>
      <UsersRound size={20} />{state.status === 'active' && <span>{state.members.length}</span>}
    </button>
    {!viewing && arrival && createPortal(<div role="status" class="party-arrival">{arrival}</div>, document.body)}
    {viewing && <Sheet title="Watch together" close={() => setViewing(false)}>
      <form class="party-sheet" onSubmit={event => {
        event.preventDefault()
        if (state.status !== 'active' && state.status !== 'joining') join(event.currentTarget)
      }}>
        {target && <Preview key={hash} target={target} info={activityInfo} video={video} />}
        {state.status === 'active' ? <>
          <Roster key={state.roomId} watch={watch} state={state} presence={presence} announce={announce}
            toggle={() => setAnnounce(!announce)} error={setError} />
          <button type="button" onClick={() => {
            setViewing(false)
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
              <label>Invite link or code<input name="invite" autoComplete="off" spellcheck={false} maxLength={384} required /></label>
              <button>Join party</button>
            </div>
            {state.status === 'failed' && <p role="alert">Could not connect. Try again.</p>}
            {state.status === 'ended' && state.reason !== 'left' && <p role="status">Party ended.</p>}
          </>}
        <div class="party-sharing"><ActivityChoices options={activity} change={setActivity} /></div>
        {error && <p role="alert">{error}</p>}
      </form>
    </Sheet>}
    {state.status === 'active' && <PartyChat key={state.roomId} chat={watch.chat} open={chatOpen}
      toggle={setChatOpen} visible={!viewing} surface={surface} video={allowOverlay ? video : undefined}
      settings={messages} name={id => displayName(party, id, presence)} revision={revision} back={away ? watch.back : undefined} />}
  </>
}
