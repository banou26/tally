import type { Channel } from './twitch'
import type { Target } from './routes'
import { useEffect, useState } from 'preact/hooks'
import { ArrowLeftFromLine, ArrowRightFromLine, Heart, Radio, Star } from 'lucide-preact'
import { route } from './routes'
import { compactCount } from './catalog'
import { Avatar } from './ui'
import './rail.css'

type Props = {
  connected: boolean
  current: Target | undefined
  lists: Partial<Record<'following' | 'live', Channel[]>>
  shortcuts: Channel[]
  reselect?: () => void
}

/** The rail stays mounted on channel changes so a manual width and its scroll position survive. */
export const Rail = ({ connected, current, lists, shortcuts, reselect }: Props) => {
  const [override, setOverride] = useState<Partial<Record<'browse' | 'watch', boolean>>>({})
  const [width, setWidth] = useState(window.innerWidth)
  const [more, setMore] = useState(false)
  const [moreFollows, setMoreFollows] = useState(false)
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
    if (!hint) return
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') setHint(undefined) }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [!!hint])
  const label = expanded ? 'Collapse sidebar' : 'Expand sidebar'
  const follows = lists.following ?? []
  const live = (lists.live ?? []).filter(row => !follows.some(f => row.login === f.login))
  const picks = shortcuts.filter(row => ![...live, ...follows].some(c => row.login === c.login))
  const preview = !expanded && hint && [...follows, ...live, ...picks].find(row => row.login === hint.login)
  const row = (item: Channel) => {
    const name = item.name || item.login
    const active = current?.kind === 'live' && current.id === item.login
    const detail = [name, item.game, item.viewers].filter(Boolean).join(' · ')
    const show = (link: HTMLAnchorElement) => {
      if (expanded) return
      const rect = link.getBoundingClientRect()
      setHint({ login: item.login, y: rect.top + rect.height / 2 })
    }
    return <a key={item.login} class="rail-row" href={route({ kind: 'live', id: item.login })}
      aria-current={active ? 'page' : undefined} aria-label={detail} title={expanded ? detail : undefined}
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
  const group = (title: string, url: string, entries: Channel[], Icon: typeof Heart, limit = 10) => {
    const following = Icon === Heart
    const extended = following ? moreFollows : more
    const toggle = following ? setMoreFollows : setMore
    return <section aria-label={title}>
      <h3><a href={url} aria-label={title} title={title}>{expanded ? title : <Icon size={18} />}</a></h3>
      {entries.slice(0, extended || !expanded ? entries.length : limit).map(row)}
      {entries.length > limit && expanded && <button class="rail-more" onClick={() => toggle(!extended)}>
        {extended ? 'Show less' : 'Show more'}
      </button>}
    </section>
  }
  const title = connected ? 'For You' : live.length ? 'Live Channels' : 'Channel shortcuts'
  const initial = connected ? [] : live.length ? live : picks
  return <nav class="channel-rail" aria-label="Channels" data-collapsed={!expanded || undefined} onScroll={() => setHint(undefined)}>
    <div class="rail-heading">
      {expanded && <h2>{title}</h2>}
      <button type="button" class="icon-button" aria-label={label} title={label} aria-expanded={expanded}
        onClick={() => setOverride(old => ({ ...old, [mode]: !expanded }))}>
        {expanded ? <ArrowLeftFromLine size={19} /> : <ArrowRightFromLine size={19} />}
      </button>
    </div>
    {connected ? <>
      {group('Followed Channels', '#/following', follows, Heart, 7)}
      {!!live.length && group('Live Channels', '#/directory/all', live, Radio)}
    </> : <>
      {initial.slice(0, more ? initial.length : 10).map(row)}
      {initial.length > 10 && expanded && <button class="rail-more" onClick={() => setMore(!more)}>{more ? 'Show less' : 'Show more'}</button>}
    </>}
    {(connected || !!live.length) && !!picks.length && group('Channel shortcuts', '#/', picks, Star)}
    {preview && <div id="channel-hint" role="tooltip" style={{ '--y': hint.y + 'px' }}>
      <div><strong>{preview.name}</strong>
        {preview.live && <span class="live-dot">{preview.viewers || 'Live'}</span>}</div>
      {preview.title && <p>{preview.title}</p>}
      {preview.game && <small>{preview.game}</small>}
    </div>}
  </nav>
}
