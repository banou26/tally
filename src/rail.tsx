import type { Channel } from './twitch'
import type { Target } from './routes'
import { createPortal } from 'preact/compat'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import {
  ArrowDownAZ, ArrowDownWideNarrow, PanelLeftClose, PanelLeftOpen, Moon, Pin, SlidersHorizontal,
  ArrowUpDown, Check, History, Sparkles, Star, Video,
} from 'lucide-preact'
import { useCollection } from './collection'
import { channelHref } from './routes'
import { compactCount, previewURL, viewerCount } from './catalog'
import { SidebarPreview } from './player/preview'
import { Avatar, Menu } from './ui'
import type { StoryHint } from './stories'
import type { Together } from './stream-together'
import type { FollowOrder } from './preferences'
import { StoryButton } from './story-viewer'
import './rail.css'

const revision: string = import.meta.env.TALLY_REVISION

type Props = {
  connected: boolean
  loading: boolean
  stories?: StoryHint
  openStories: () => void
  current: Target | undefined
  currentProfile?: Channel
  surface: HTMLDivElement | null
  groups: ReadonlyMap<string, Together>
  lists: Partial<Record<'following' | 'live' | 'members', Channel[]>>
  shortcuts: Channel[]
  followOrder?: FollowOrder
  onFollowOrder?: (order: FollowOrder) => void
  reselect?: () => void
}

const audience = (channel: Channel) => channel.live ? viewerCount(channel.viewers) : -1
const recommended = 'Recommended for You'
const orders = {
  [recommended]: { icon: Sparkles, compare: undefined },
  'Viewers (descending)': { icon: ArrowDownWideNarrow, compare: (a: Channel, b: Channel) => audience(b) - audience(a) },
  'Name (A to Z)': { icon: ArrowDownAZ, compare: (a: Channel, b: Channel) => a.name.localeCompare(b.name) },
}
type Order = keyof typeof orders
type Row = Pick<Channel, 'login'> & Partial<Channel>

// Keep the entire avatar clear of the sticky sort control. Scroll only this
// list so arrow navigation never moves the video or chat on the page.
const revealRow = (rail: HTMLElement, row: HTMLElement) => {
  const top = row.offsetTop - parseFloat(getComputedStyle(row).scrollMarginTop)
  const bottom = row.offsetTop + row.offsetHeight
  if (top < rail.scrollTop) rail.scrollTop = top
  else if (bottom > rail.scrollTop + rail.clientHeight) rail.scrollTop = bottom - rail.clientHeight
}

// The compact picker sits outside the scrollport. Follow its button while the rail scrolls.
const alignSort = (heading: HTMLElement | null) => {
  if (!heading) return
  const panel = heading.parentElement!
  const button = panel.previousElementSibling!
  const rail = panel.closest('.channel-rail')!
  const place = () => {
    if (!rail.hasAttribute('data-collapsed')) return
    const top = Math.min(button.getBoundingClientRect().top, innerHeight - panel.offsetHeight - 6)
    panel.style.setProperty('--sort-top', top + 'px')
  }
  place()
  const observer = new ResizeObserver(place)
  observer.observe(rail)
  observer.observe(panel)
  rail.addEventListener('scroll', place)
  return () => {
    observer.disconnect()
    rail.removeEventListener('scroll', place)
  }
}

const FollowSort = ({ order, choose }: { order: Order, choose: (order: Order) => void }) => {
  const picker = useRef<HTMLDivElement>(null)
  return <div class="rail-sort" ref={picker} onKeyDown={event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'))
    if (!buttons.length) return
    const current = buttons.indexOf(event.target as HTMLButtonElement)
    const last = buttons.length - 1
    const next = event.key === 'ArrowDown' ? (current === last ? 0 : current + 1)
      : event.key === 'ArrowUp' ? (current <= 0 ? last : current - 1)
      : event.key === 'Home' ? 0 : event.key === 'End' ? last : undefined
    if (next === undefined) return
    event.preventDefault()
    buttons[next]?.focus()
  }}>
    <Menu name="Sort followed channels" icon={<ArrowUpDown size={19} strokeWidth={2.5} aria-hidden="true" />}>
      <strong ref={alignSort}>Sort by</strong>
      {(Object.keys(orders) as Order[]).map(value => {
        const Icon = orders[value].icon
        return <button key={value} type="button" aria-pressed={order === value} data-dismiss onClick={() => {
          choose(value)
          picker.current?.querySelector<HTMLButtonElement>('.icon-button')?.focus({ preventScroll: true })
        }}>
          <Icon size={18} aria-hidden="true" />
          <span>{value}</span>
          {order === value && <Check size={18} strokeWidth={2.75} aria-hidden="true" />}
        </button>
      })}
    </Menu>
  </div>
}

const orderKeys: Record<FollowOrder, Order> = {
  recommended,
  viewers: 'Viewers (descending)',
  name: 'Name (A to Z)',
}

/** The rail stays mounted on channel changes so a manual width and its scroll position survive. */
export const Rail = ({ connected, loading, stories, openStories, current, currentProfile, surface, groups, lists, shortcuts, followOrder, onFollowOrder, reselect }: Props) => {
  const { pins, hidden, settings } = useCollection()
  const bar = useRef<HTMLElement>(null)
  const [override, setOverride] = useState<Partial<Record<'browse' | 'watch', 'wide' | 'compact' | 'hidden'>>>({})
  const toggle = useRef<HTMLButtonElement>(null)
  const restoring = useRef(false)
  const [width, setWidth] = useState(window.innerWidth)
  const [more, setMore] = useState<Record<string, boolean>>({})
  const [localOrder, setLocalOrder] = useState<FollowOrder>('recommended')
  const order = orderKeys[followOrder ?? localOrder]
  const chooseOrder = (nextLabel: Order) => {
    const next = (Object.keys(orderKeys) as FollowOrder[]).find(key => orderKeys[key] === nextLabel) ?? 'recommended'
    setLocalOrder(next)
    onFollowOrder?.(next)
  }
  const [hint, setHint] = useState<{ login: string, y: number, hover: boolean }>()
  const closing = useRef<number | undefined>(undefined)
  const keepHint = () => clearTimeout(closing.current)
  useEffect(() => keepHint, [])
  // Near the top and bottom of the rail the card is clamped to the viewport.
  // A straight line to its speaker can cross a second row and the scrollbar.
  const afterCrossing = (next: () => void) => {
    keepHint()
    if (bar.current?.querySelector('.rail-preview .card-sound')) closing.current = window.setTimeout(next, 180)
    else next()
  }
  const mode = current ? 'watch' : 'browse'
  const size = override[mode] ?? (!current && width >= 1061 ? 'wide' : 'compact')
  const expanded = size === 'wide'
  const changeSize = (next: typeof size) => {
    restoring.current = true
    setOverride(old => ({ ...old, [mode]: next }))
  }
  useLayoutEffect(() => {
    if (restoring.current) toggle.current?.focus({ preventScroll: true })
    restoring.current = false
  }, [size])
  const alignHint = () => setHint(old => {
    const rail = bar.current
    if (!old || !rail) return
    const focus = rail.querySelector('.rail-row[aria-describedby]:focus-visible')
    if (!focus) return
    const bounds = rail.getBoundingClientRect()
    const row = focus.getBoundingClientRect()
    const y = row.top + row.height / 2
    if (y >= bounds.top && y <= bounds.bottom) return y === old.y ? old : { ...old, y }
  })
  useEffect(() => {
    const resize = () => { setWidth(window.innerWidth); alignHint() }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useLayoutEffect(() => { keepHint(); setHint(undefined) }, [current?.id, size])
  useEffect(() => {
    setMore({})
    setHint(undefined)
  }, [connected])
  useEffect(() => {
    if (!hint) return
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { keepHint(); setHint(undefined) }
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [!!hint])
  const label = expanded ? 'Collapse sidebar' : size === 'compact' ? 'Hide sidebar' : 'Show sidebar'
  const visible = (row: Channel) => !hidden.includes(row.login)
  const sidebar = lists.following ?? []
  const members = connected ? [...sidebar, ...lists.members?.filter(item => !sidebar.some(row => row.login === item.login)) ?? []] : []
  const pinned = pins.flatMap(login => members.find(row => row.login === login) ?? [])
  const followed = members.filter(row => visible(row) && !pins.includes(row.login))
  const compare = orders[order].compare
  const follows = compare ? followed.toSorted(compare) : followed.toSorted((a, b) => Number(b.live) - Number(a.live))
  const live = (lists.live ?? []).filter(row => visible(row) && !members.some(f => row.login === f.login))
  const selected = (item: Row) => current?.kind === 'live' && current.id === item.login
  const listed = [...pinned, ...follows, ...live]
  const index = listed.findIndex(selected)
  // Opening a direct link can precede either list. A separate row makes no claim about membership.
  const groupNow = current?.kind === 'live' && groups.get(current.id)
  const watching: Row | undefined = (connected || groupNow) && current?.kind === 'live' && index < 0
    ? currentProfile?.login === current.id ? currentProfile : { login: current.id } : undefined
  const picks = shortcuts.filter(row => visible(row) && row.login !== watching?.login && !listed.some(c => row.login === c.login))
  const preview = width > 820 && hint && (watching?.login === hint.login ? watching :
    [...listed, ...picks].find(row => row.login === hint.login))
  useLayoutEffect(() => {
    const rail = bar.current
    if (!connected || !rail?.clientHeight) return
    const active = rail.querySelector<HTMLElement>('.rail-row[aria-current]')
    if (active) revealRow(rail, active)
  }, [connected, current?.id, size, index])
  const overPlayer = surface && !expanded
  const cycle = <button type="button" ref={toggle} class={'icon-button' + (overPlayer || size === 'hidden' ? ' show-sidebar' : '')}
    aria-label={label} title={label} aria-expanded={expanded}
    onClick={() => changeSize(expanded ? 'compact' : size === 'compact' ? 'hidden' : 'wide')}>
    {size === 'hidden' ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
  </button>
  const control = width <= 820 ? null : overPlayer ? createPortal(cycle, surface) : cycle
  if (size === 'hidden') return control
  const row = (item: Row) => {
    const name = item.name || item.login
    const active = selected(item)
    const members = groupNow && groupNow.members.some(member => member.login === item.login)
      ? groupNow.members : groups.get(item.login)?.members
    const partner = members?.find(member => member.login !== item.login && member.link)
    const detail = [name, partner && 'with ' + partner.name, item.game, item.live && (!settings.hideCounts && item.viewers || 'Live')].filter(Boolean).join(' · ')
    const show = (link: HTMLAnchorElement, hover = false) => {
      if (expanded && !hover) return
      keepHint()
      const rect = link.getBoundingClientRect()
      setHint({ login: item.login, y: rect.top + rect.height / 2, hover })
    }
    const dismiss = () => setHint(old => old?.login === item.login ? undefined : old)
    // Collapsing under the pointer can keep the same link hovered. In that
    // case the next mouse move arrives without another pointerenter.
    const hover = (event: PointerEvent & { currentTarget: HTMLAnchorElement }) => {
      if (event.pointerType !== 'mouse' || event.buttons) return
      if (hint?.hover && hint.login === item.login) return keepHint()
      const link = event.currentTarget
      afterCrossing(() => { if (link.isConnected) show(link, true) })
    }
    return <a key={item.login} class="rail-row" href={channelHref(item.login)}
      aria-current={active ? 'page' : undefined} aria-label={detail}
      data-live={item.live || undefined}
      aria-describedby={preview && preview.login === item.login ? 'channel-hint' : undefined}
      onPointerEnter={hover} onPointerMove={hover}
      onFocus={event => show(event.currentTarget)}
      onPointerLeave={event => {
        if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.rail-preview')) return
        afterCrossing(() => setHint(undefined))
      }}
      onBlur={event => {
        if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest('.rail-preview'))) dismiss()
      }}
      onClick={active && reselect ? e => {
        if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.defaultPrevented) return
        reselect()
      } : undefined}>
      {partner ? <span class="rail-partners">
        <Avatar name={name} src={item.avatar || members?.find(member => member.login === item.login)?.avatar} size={expanded ? 32 : 33} />
        <Avatar name={partner.name} src={partner.avatar} size={19} />
      </span> : <Avatar name={name} src={item.avatar} size={expanded ? 32 : 33} />}
      {expanded && <>
        <span class="rail-info"><strong>{name}</strong>{item.game && <small>{item.game}</small>}</span>
        {item.live && !settings.hideCounts && <span class="rail-count">{item.viewers && compactCount(item.viewers)}</span>}
      </>}
    </a>
  }
  const list = (title: string, entries: Channel[], limit = 10) => {
    const extended = !!more[title]
    const shown = entries.slice(0, extended || !expanded ? entries.length : limit)
    const active = entries.find(selected)
    if (active && !shown.includes(active)) shown[limit - 1] = active
    return <>
      {shown.map(item => <div key={item.login} class="rail-item">
        {title === 'Followed Channels' && !compare && item === shown.find(item => !item.live) &&
          <div class="rail-offline" title="Offline"><Moon size={14} />{expanded && 'Offline'}</div>}
        {row(item)}
      </div>)}
      {entries.length > limit && expanded && <button type="button" class="rail-more" aria-expanded={extended}
        onClick={() => setMore(old => ({ ...old, [title]: !extended }))}>
        {extended ? 'Show less' : 'Show more'}
      </button>}
    </>
  }
  const group = (title: string, url: string, entries: Channel[], Icon: typeof Star, limit?: number) =>
    <section aria-label={title}>
      <div class="rail-section-head">
        <h3><a href={url} aria-label={title} title={title}>
          <Icon size={15} />{expanded && title}
        </a></h3>
      </div>
      {list(title, entries, limit)}
    </section>
  const title = connected ? 'My channels' : live.length ? 'Live Channels' : 'Channel shortcuts'
  return <nav ref={bar} class="channel-rail" aria-label="Channels" data-collapsed={!expanded || undefined}
    data-connected={connected || undefined} onScroll={alignHint}
    onKeyDown={event => {
      if (!connected || event.defaultPrevented || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return
      if (!(event.target instanceof HTMLAnchorElement) || !event.target.classList.contains('rail-row')) return
      const move = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
      if (!move) return
      event.preventDefault()
      const rows = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>('.rail-row'))
      const next = rows[rows.indexOf(event.target) + move]
      if (next) {
        revealRow(event.currentTarget, next)
        next.focus({ preventScroll: true })
      }
    }}>
    {overPlayer ? control : <div class="rail-heading">
      {expanded && (loading ? <span class="shimmer loading-heading" aria-hidden="true" /> : <h2>{title}</h2>)}
      {control}
    </div>}
    {watching && row(watching)}
    {connected && <>
      {!!pinned.length && group('Pinned', '#/following/channels', pinned, Pin, pinned.length)}
      <section aria-label="Followed Channels">
        <div class="rail-section-head">
          {expanded && <h3>{compare ? 'Followed' : 'Live now'}</h3>}
          <FollowSort order={order} choose={chooseOrder} />
        </div>
        {list('Followed Channels', follows, 12)}
      </section>
      {!loading && (!expanded || !!live.length) && group('Live Channels', '#/directory/all', live, Video, 6)}
    </>}
    {loading ? expanded && <div aria-hidden="true">
      {Array.from({ length: 6 }, (_, i) => <div class="loading-rail" key={i}>
        <span class="shimmer loading-avatar" /><span class="shimmer" />
      </div>)}
    </div> : <>
      {!connected && list(title, live.length ? live : picks)}
      {(connected || !!live.length) && !!picks.length && group('Channel shortcuts', '#/', picks, Star)}
    </>}
    {connected && <StoryButton hint={stories} expanded={expanded} open={openStories} />}
    {connected && !expanded && <a class="rail-videos" href="#/following/videos" title="Followed videos"
      aria-label="Followed videos"><History size={18} /></a>}
    {connected && <a class="manage-rail" href="#/following/channels" title="Manage channels" aria-label="Manage channels">
      <SlidersHorizontal size={16} />{expanded && 'Manage channels'}
    </a>}
    {revision && <small class="rail-version" title={revision}>{revision.slice(0, 7)}</small>}
    {hint && preview && <div class="rail-preview" style={{ '--y': hint.y + 'px' }}
      onPointerEnter={keepHint} onPointerLeave={() => setHint(undefined)}>
      <div id="channel-hint" role="tooltip">
        {hint.hover && preview.live && <div class="rail-picture">
          <img src={preview.thumbnail || previewURL(preview.login)} alt="" referrerPolicy="no-referrer" />
          {!selected(preview) && <SidebarPreview login={preview.login} />}
        </div>}
        <div><strong>{preview.name || preview.login}</strong>
          {preview.live && <span class="live-dot">{!settings.hideCounts && preview.viewers || 'Live'}</span>}</div>
        {preview.title && <p>{preview.title}</p>}
        {preview.game && <small>{preview.game}</small>}
      </div>
    </div>}
  </nav>
}
