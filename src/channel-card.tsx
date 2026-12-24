import type { TargetedEvent } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { CalendarDays, Clapperboard, EllipsisVertical, Play, Video } from 'lucide-preact'
import { catalog, compactCount } from './catalog'
import { atLastPlace, useCollection } from './collection'
import { delay } from './delay'
import { dateLabel } from './discovery-video'
import { publicRecordingsPage } from './library'
import { channelHref, route, shareLink, type Target } from './routes'
import { Avatar, CopyLink, Menu, Verified } from './ui'
import './channel-card.css'

const readCard = async (login: string, signal: AbortSignal) => {
  const [{ profile, watchStream }, recordings] = await Promise.all([
    catalog({ kind: 'channel', login, badges: false, rail: false }, signal),
    publicRecordingsPage({ kind: 'videos', login }, { limit: 4 }, signal).then(({ items }) => items, () => []),
  ])
  // Twitch also lists the broadcast on air as the newest recording.
  return profile && { profile, recordings: recordings.filter(item => item.target.id !== watchStream?.recording?.id) }
}

type Shown = { anchor: HTMLElement } & NonNullable<Awaited<ReturnType<typeof readCard>>>

/** Beside the name where there is room, otherwise below or above it, and always whole and clear of FKN's bar. */
const place = (card: HTMLElement, anchor: HTMLElement) => {
  const name = anchor.getBoundingClientRect()
  const { clientWidth, clientHeight } = document.documentElement
  const { width, height } = card.getBoundingClientRect()
  const edge = 8
  const gap = 12
  const roof = edge + (parseFloat(getComputedStyle(card).getPropertyValue('--fkn-inset-top')) || 0)
  const right = name.right + gap
  const left = name.left - gap - width
  const beside = right + width + edge <= clientWidth ? right : left >= edge ? left : undefined
  const below = name.bottom + gap
  const above = name.top - gap - height
  const x = beside ?? Math.max(edge, Math.min(name.left, clientWidth - width - edge))
  const y = beside !== undefined ? name.top - gap : below + height + edge > clientHeight && above >= roof ? above : below
  card.style.left = scrollX + x + 'px'
  card.style.top = scrollY + Math.max(roof, Math.min(y, clientHeight - height - edge)) + 'px'
}

const hide = (event: TargetedEvent<HTMLImageElement>) => { event.currentTarget.hidden = true }

const Card = ({ anchor, profile, recordings, playing }: Shown & { playing?: Target }) => {
  const state = useCollection()
  const { settings } = state
  const card = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    card.current!.showPopover()
    place(card.current!, anchor)
  }, [])
  const { login, name, live, followers, joined } = profile
  const page = '#/channel/' + login
  const other = (target: Target) => target.kind !== playing?.kind || target.id !== playing.id
  const watch = live && other({ kind: 'live', id: login }) ? channelHref(login) : undefined
  const latest = [
    ...watch ? [{ href: watch, title: profile.title, thumbnail: profile.thumbnail, game: [profile.game, profile.mature && 'Mature'].filter(Boolean).join(' · '), duration: 'LIVE' }] : [],
    ...recordings.filter(item => other(item.target)).map(item => ({ ...item, href: route(atLastPlace(item, state).target) })),
  ].slice(0, 3)
  return <div ref={card} popover="manual" role="dialog" aria-label={name} class="channel-card">
    {profile.banner && <img alt="" src={profile.banner} referrerPolicy="no-referrer" onError={hide} />}
    <div class="head">
      <Avatar name={name} src={profile.avatar} size={52} color={profile.color} />
      <div>
        <strong><span title={name}>{name}</span>{profile.verified && <Verified />}</strong>
        {name.toLowerCase() !== login && <small>@{login}</small>}
        {live && <small class="live-dot">{profile.viewers && !settings.hideCounts ? compactCount(profile.viewers) + ' watching' : 'Live'}</small>}
        {followers !== undefined && <small>{compactCount(String(followers))}{followers === 1 ? ' follower' : ' followers'}</small>}
        {joined && <small>Joined {dateLabel(joined)}</small>}
      </div>
    </div>
    <div class="links">
      {watch && <a class="primary" href={watch}><Play size={15} fill="currentColor" />Watch live</a>}
      <a href={page}>View channel</a>
      <Menu name="Channel options" icon={<EllipsisVertical size={18} />}>
        <a href={page + '/videos'}><Video size={16} />Videos</a>
        <a href={page + '/clips'}><Clapperboard size={16} />Clips</a>
        <a href={page + '/schedule'}><CalendarDays size={16} />Schedule</a>
        <CopyLink href={shareLink({ kind: 'live', id: login })} label="Copy Tally link" />
      </Menu>
    </div>
    {profile.description && <p>{profile.description}</p>}
    {!!latest.length && <div class="latest">{latest.map(item => <a key={item.href} href={item.href} title={item.title}>
      <span>
        <Video size={20} aria-hidden="true" />
        {item.thumbnail && <img alt="" src={item.thumbnail} referrerPolicy="no-referrer" onError={hide} />}
        {item.duration && <b data-live={item.href === watch || undefined}>{item.duration}</b>}
      </span>
      <strong>{item.title}</strong>
      {item.game && <small>{item.game}</small>}
    </a>)}</div>}
  </div>
}

/** The mouse at rest on a channel's name brings up who that is. Every element with data-channel is such a name, except on that channel's own page. */
export const ChannelCards = ({ own, playing }: { own?: string, playing?: Target }) => {
  const [shown, setShown] = useState<Shown>()
  const current = useRef(shown)
  current.current = shown
  useEffect(() => {
    const events = new AbortController()
    const { signal } = events
    let under: HTMLElement | null = null
    let stay = new AbortController()
    const rest = (next: HTMLElement | null) => {
      if (next === under) return
      under = next
      stay.abort()
      stay = new AbortController()
      const { signal } = stay
      if (next && (next === current.current?.anchor || next.matches('.channel-card'))) return
      // The mouse needs a moment to cross the gap to the card.
      void delay(220, signal).then(() => setShown(undefined), () => {})
      const login = next?.dataset.channel
      // The browser takes no clicks beside a picture in fullscreen.
      if (login && login !== own && !document.fullscreenElement) void delay(250, signal).then(() => readCard(login, signal)).then(card => {
        if (card && next.isConnected && !signal.aborted) setShown({ ...card, anchor: next })
      }, () => {})
    }
    const close = () => {
      stay.abort()
      setShown(undefined)
    }
    const at = (event: PointerEvent) => (event.target as Element).closest<HTMLElement>('[data-channel], .channel-card')
    document.addEventListener('pointermove', event => {
      if (event.pointerType === 'mouse' && !event.buttons) rest(at(event))
    }, { signal })
    // Scrolling can bring a name under a mouse that is not moving. That may close a card, never open one.
    document.addEventListener('pointerover', event => {
      const next = at(event)
      if (next !== under && !next?.matches('.channel-card')) rest(null)
    }, { signal })
    // A finger leaves the page with every tap, also with one on the card.
    document.documentElement.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') rest(null) }, { signal })
    document.addEventListener('pointerdown', event => { if (!at(event)?.matches('.channel-card')) close() }, { signal })
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return
      // The mini player and theater close on the same key.
      if (current.current) event.stopPropagation()
      close()
    }, { signal })
    return () => {
      stay.abort()
      events.abort()
    }
  }, [own])
  return shown ? <Card {...shown} playing={playing} /> : null
}
