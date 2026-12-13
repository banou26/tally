import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { ChevronDown, ExternalLink, Gift, Heart, Star, Upload, UserRound } from 'lucide-preact'
import { clock } from './replay'
import type { WatchDetails } from './player/details'
import type { Target } from './routes'
import { route, twitchLink } from './routes'
import { Avatar, CopyLink, Menu, Verified } from './ui'
import { GameLink, Tags } from './featured'
import './channel.css'

const Uptime = ({ startedAt }: { startedAt: string }) => {
  const start = Date.parse(startedAt)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!Number.isFinite(start)) return
    const id = setInterval(() => { if (!document.hidden) setNow(Date.now()) }, 1000)
    return () => clearInterval(id)
  }, [start])
  if (!Number.isFinite(start) || start > now) return null
  return <time title="Stream uptime" dateTime={startedAt}>{clock((now - start) / 1000)}</time>
}

const Actions = ({ login, following, overlay }: { login: string, following: boolean, overlay: boolean }) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const [action, setAction] = useState('')
  const follow = following ? 'Unfollow' : 'Follow'
  const address = action === follow ? 'https://www.twitch.tv/' + login : 'https://subs.twitch.tv/' + login
  const handoff = (label: string) => { setAction(label); dialog.current?.showModal() }
  return <div class="channel-actions">
    <button type="button" class={'follow ' + (following || overlay ? '' : 'primary')} title={follow + ' on Twitch'} aria-label={follow}
      onClick={() => handoff(follow)}>
      <Heart size={18} fill={following || overlay ? 'currentColor' : 'none'} />
      {!following && !overlay && <span>Follow</span>}
    </button>
    <button type="button" class="gift" aria-label="Gift a Sub" onClick={() => handoff('Gift a Sub')}>
      <Gift size={18} /><span>Gift a Sub</span><ChevronDown size={15} />
    </button>
    <button type="button" class="primary subscribe" aria-label="Subscribe" onClick={() => handoff('Subscribe')}>
      <Star size={18} /><span>Subscribe</span><ChevronDown size={15} />
    </button>
    <dialog ref={dialog} aria-label={action + ' on Twitch'} class="action-dialog">
      <form method="dialog">
        <h2>{action} on Twitch</h2>
        <p>{login}</p>
        {window === window.top ? <a class="primary" target="_blank" rel="noreferrer" href={address}>
          Open Twitch <ExternalLink size={16} /></a> : <>
          <input aria-label="Twitch address" readOnly value={address} onFocus={event => event.currentTarget.select()} />
          <CopyLink href={address} />
        </>}
        <button>Cancel</button>
      </form>
    </dialog>
  </div>
}

type Props = {
  target?: Target
  details: WatchDetails & { gameSlug?: string, color?: string }
  label: string
  live: boolean
  overlay?: boolean
  following: boolean
  watchLink: ComponentChildren
  children?: ComponentChildren
}

/** Both player layouts use the same selection. Never infer live status from a directory thumbnail. */
export const ChannelInfo = ({ target, details, label, live, overlay, following, watchLink, children }: Props) => {
  const login = target?.kind === 'live' ? target.id : details.login
  const name = details.name || label
  const heading = target?.kind === 'live' ? name : details.title || label
  const info = details.viewers?.split(' ')[0]
  return <div class={overlay ? 'channel-info stream-overlay' : 'channel-info toolbar'} style={{ '--channel': details.color }}>
    <div class="identity">
      <div class="profile-image" data-live={live || undefined}>
        <Avatar name={name} src={details.avatar} size={64} color={details.color} />
        {live && !overlay && <span class="live-label">LIVE</span>}
      </div>
      <div class="channel-copy">
        <h1 aria-label={label} title={heading}>{heading}{target?.kind === 'live' && details.verified && <Verified />}</h1>
        {target?.kind === 'live' && details.title && <p class="stream-title">{details.title}</p>}
        {login && target?.kind !== 'live' && <a href={route({kind: 'live', id: login})}>{name}</a>}
        <div class="stream-tags">
          <GameLink row={{ game: details.game ?? '', gameSlug: details.gameSlug }} />
          {overlay ? live && info && <span>{info} viewers</span> : <Tags tags={details.tags} />}
        </div>
      </div>
    </div>
    <div class="channel-tools">
      {login && <Actions login={login} following={following} overlay={!!overlay} />}
      {children}
      {overlay && live && <span class="live-label">LIVE</span>}
      {!overlay && <div class="statistics">
        {live && info && <span title="Viewers" class="viewers"><UserRound size={17} />{info}</span>}
        {live && details.startedAt && <Uptime startedAt={details.startedAt} />}
        {target && <Menu name="Share" icon={<Upload size={19} />}>
          <CopyLink href={'https://tally.fkn.app/' + route(target)} label="Copy Tally link" />
          <CopyLink href={twitchLink(target)} label="Copy Twitch link" />
        </Menu>}
        {watchLink && <div class="external">{watchLink}</div>}
      </div>}
    </div>
  </div>
}
