import type { Channel } from './twitch'
import type { Target } from './routes'
import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { ArrowDownWideNarrow, ArrowLeftFromLine, ArrowRightFromLine, Check, Heart, Radio, Star } from 'lucide-preact'
import { route } from './routes'
import { compactCount, viewerCount } from './catalog'
import { Avatar, Menu } from './ui'
import './rail.css'

type Props = {
  connected: boolean
  current: Target | undefined
  lists: Partial<Record<'following' | 'live', Channel[]>>
  shortcuts: Channel[]
  reselect?: () => void
}

const audience = (channel: Channel) => channel.live ? viewerCount(channel.viewers) : -1
const orders = {
  'Twitch order': undefined,
  'Viewers (high to low)': (a: Channel, b: Channel) => audience(b) - audience(a),
  'Name (A to Z)': (a: Channel, b: Channel) => a.name.localeCompare(b.name),
}
type Order = keyof typeof orders

/** The rail stays mounted on channel changes so a manual width and its scroll position survive. */
export const Rail = ({ connected, current, lists, shortcuts, reselect }: Props) => {
  const [override, setOverride] = useState<Partial<Record<'browse' | 'watch', boolean>>>({})
  const [width, setWidth] = useState(window.innerWidth)
  const [more, setMore] = useState<Record<string, boolean>>({})
  const [order, setOrder] = useState<Order>('Twitch order')
  const [hint, setHint] = useState<{ login: string, y: number }>()
  const mode = current ? 'watch' : 'browse'
  const expanded = override[mode] ?? width >= (current ? 1340 : 1061)
  useEffect(() => {
    const resize = () => { setWidth(window.innerWidth); setHint(undefined) }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useEffect(() => { setHint(undefined) }, [current?.id, expanded])
  useEffect(() => {
    setOrder('Twitch order')
    setMore({})
    setHint(undefined)
  }, [connected])
  useEffect(() => {
    if (!hint) return
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') setHint(undefined) }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [!!hint])
  const label = expanded ? 'Collapse sidebar' : 'Expand sidebar'
  const followed = connected ? lists.following ?? [] : []
  const follows = orders[order] ? followed.toSorted(orders[order]) : followed
  const live = (lists.live ?? []).filter(row => !follows.some(f => row.login === f.login))
  const picks = shortcuts.filter(row => ![...live, ...follows].some(c => row.login === c.login))
  const preview = !expanded && hint && [...follows, ...live, ...picks].find(row => row.login === hint.login)
  const selected = (item: Channel) => current?.kind === 'live' && current.id === item.login
  const row = (item: Channel) => {
    const name = item.name || item.login
    const active = selected(item)
    const detail = [name, item.game, item.live && item.viewers].filter(Boolean).join(' · ')
    const show = (link: HTMLAnchorElement) => {
      if (expanded) return
      const rect = link.getBoundingClientRect()
      setHint({ login: item.login, y: rect.top + rect.height / 2 })
    }
    return <a key={item.login} class="rail-row" href={route({ kind: 'live', id: item.login })}
      aria-current={active ? 'page' : undefined} aria-label={detail} title={expanded ? detail : undefined}
      data-live={item.live || undefined}
      aria-describedby={preview && preview.login === item.login ? 'channel-hint' : undefined}
      onPointerEnter={event => { if (event.pointerType === 'mouse') show(event.currentTarget) }}
      onFocus={event => show(event.currentTarget)} onPointerLeave={() => setHint(undefined)} onBlur={() => setHint(undefined)}
      onClick={active && reselect ? e => {
        if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.defaultPrevented) return
        reselect()
      } : undefined}>
      <Avatar name={name} src={item.avatar} size={30} />
      {expanded && <>
        <span class="rail-info"><strong>{name}</strong>{item.game && <small>{item.game}</small>}</span>
        {item.live && <span class="rail-count live-dot">{item.viewers && compactCount(item.viewers)}</span>}
      </>}
    </a>
  }
  const list = (title: string, entries: Channel[], limit = 10) => {
    const extended = !!more[title]
    const shown = entries.slice(0, extended || !expanded ? entries.length : limit)
    const active = entries.find(selected)
    if (active && !shown.includes(active)) shown[limit - 1] = active
    return <>
      {shown.map(row)}
      {entries.length > limit && expanded && <button type="button" class="rail-more" aria-expanded={extended}
        onClick={() => setMore(old => ({ ...old, [title]: !extended }))}>
        {extended ? 'Show less' : 'Show more'}
      </button>}
    </>
  }
  const sort = expanded && follows.length > 1 && <Menu name="Sort followed channels" className="rail-sort"
    icon={<ArrowDownWideNarrow size={17} />}>
    {(Object.keys(orders) as Order[]).map(value => <button key={value} type="button"
      aria-pressed={value === order} onClick={() => setOrder(value)}>
      {value}{value === order && <Check size={16} />}
    </button>)}
  </Menu>
  const group = (title: string, url: string, entries: Channel[], Icon: typeof Heart, limit?: number, tools?: ComponentChildren) =>
    <section aria-label={title}>
      <div class="rail-section-head">
        <h3><a href={url} aria-label={title} title={title}>{expanded ? title : <Icon size={18} />}</a></h3>
        {tools}
      </div>
      {list(title, entries, limit)}
    </section>
  const title = connected ? 'For You' : live.length ? 'Live Channels' : 'Channel shortcuts'
  return <nav class="channel-rail" aria-label="Channels" data-collapsed={!expanded || undefined}
    data-connected={connected || undefined} onScroll={() => setHint(undefined)}>
    <div class="rail-heading">
      {expanded && <h2>{title}</h2>}
      <button type="button" class="icon-button" aria-label={label} title={label} aria-expanded={expanded}
        onClick={() => setOverride(old => ({ ...old, [mode]: !expanded }))}>
        {expanded ? <ArrowLeftFromLine size={19} /> : <ArrowRightFromLine size={19} />}
      </button>
    </div>
    {connected ? <>
      {group('Followed Channels', '#/following', follows, Heart, 12, sort)}
      {!!live.length && group('Live Channels', '#/directory/all', live, Radio, 6)}
    </> : list(title, live.length ? live : picks)}
    {(connected || !!live.length) && !!picks.length && group('Channel shortcuts', '#/', picks, Star)}
    {preview && <div id="channel-hint" role="tooltip" style={{ '--y': hint.y + 'px' }}>
      <div><strong>{preview.name}</strong>
        {preview.live && <span class="live-dot">{preview.viewers || 'Live'}</span>}</div>
      {preview.title && <p>{preview.title}</p>}
      {preview.game && <small>{preview.game}</small>}
    </div>}
  </nav>
}
