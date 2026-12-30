import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ArrowLeft, Bell, CircleDashed, CirclePlay, Clapperboard, Compass, Diamond, Gift, Heart, House, Keyboard, Library, ListTree, LogOut, Minimize2, Moon, Radio, Search, Settings, ShieldCheck, UserRound, Users, Video, X } from 'lucide-preact'
import type { Channel } from './twitch'
import type { Category } from './catalog'
import type { View } from './directory'
import { categoryLink, searchLink } from './directory'
import { chatDestination, openChatWindow, route } from './routes'
import { Avatar, Logo, Menu, TEXT_FIELDS, useBack } from './ui'

import type { AppPanel } from './settings'
import { openFromButton } from './sheet'
import { atLastPlace, useCollection, type LibraryEntry } from './collection'

type Props = {
  searchTick: number
  show: (page: AppPanel) => void
  library: boolean
  /** Somebody the viewer follows went live since they last looked. */
  started: boolean
  view?: View
  connected: boolean
  loading: boolean
  avatar?: string
  logOut: () => void
  leaving: boolean
  openStories: () => void
  openBits: () => void
  openDrops: () => void
  known: Channel[]
  games: Category[]
  children: ComponentChildren
  open: (value: string) => void
  remember: (entry: LibraryEntry) => void
  light: boolean
  toggleTheme: () => void
  keepPlaying: boolean
  togglePlaying: () => void
}

/** Search visible cards locally as the viewer types. Only a submitted public term gets a results page. */
const SearchBox = ({ known, games, open, view, searchTick, remember }:
  Pick<Props, 'known' | 'games' | 'open' | 'view' | 'searchTick' | 'remember'>) => {
  const trigger = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const entered = view?.kind === 'search' ? view.query : ''
  const [value, setValue] = useState(entered)
  const [focus, setFocus] = useState(false)
  const [active, setActive] = useState(-1)
  const state = useCollection()
  const typed = [...state.history, ...state.saved].filter(row => row.target.kind !== 'live')
  const term = value.trim()
  const chat = term.includes('/') && chatDestination(term)
  const searchable = !!term && term.length <= 100 && !/[:/?&=]/.test(term)
  // A name with @ or a link opens at once.
  const results = searchable && !term.startsWith('@') ? searchLink(term) : undefined
  const query = term.toLowerCase().replace(/^@/, '')
  const rows = searchable ? [...new Map(known.map(row => [row.login, row])).values()]
    .filter(row => row.login.includes(query) || row.name.toLowerCase().includes(query)).slice(0, 6) : []
  const categories = searchable && !term.startsWith('@') ?
    games.filter(game => game.name.toLowerCase().includes(query)).slice(0, 3) : []
  const videos = searchable ? [...new Map(typed.filter(row => row.title.toLowerCase().includes(query))
    .map(row => [row.target.id, row])).values()].slice(0, 3).map(row => atLastPlace(row, state)) : []
  const videoAt = (index: number) => videos[index - rows.length - categories.length]
  const choices = [...rows.map(row => route({ kind: 'live', id: row.login })), ...categories.map(game => categoryLink(game.slug)), ...videos.map(item => route(item.target))]
  if (searchable) choices.push(searchLink(term))
  const close = (back = false) => {
    setFocus(false)
    setActive(-1)
    field.current?.blur()
    if (back) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }
  const select = (index: number) => {
    const hash = choices[index] ?? results
    const video = videoAt(index)
    if (video) remember(video)
    if (rows[index]) open(rows[index]!.login)
    else if (hash) location.hash = hash
    else if (chat) openChatWindow(chat)
    else if (term) open(term)
    else return field.current?.focus()
    close()
    setValue(entered)
  }
  useLayoutEffect(() => {
    setValue(entered)
    setActive(-1)
    setFocus(false)
  }, [entered])
  useLayoutEffect(() => {
    if (searchTick) setFocus(true)
  }, [searchTick])
  useLayoutEffect(() => {
    if (!focus || document.activeElement === field.current) return
    field.current?.focus({ preventScroll: true })
    field.current?.select()
  }, [focus])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented || document.querySelector('dialog[open]') ||
        (e.target as HTMLElement)?.closest?.(TEXT_FIELDS)) return
      if (!field.current?.getClientRects().length && !trigger.current?.getClientRects().length) return
      e.preventDefault()
      setFocus(true)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  useBack(focus, () => close(true))
  const expanded = focus && choices.length > 0
  useLayoutEffect(() => {
    if (expanded && active >= 0) document.getElementById('suggestion-' + active)?.scrollIntoView({ block: 'nearest' })
  }, [expanded, active])
  return <form class={'open' + (focus ? ' searching' : '')} role="search" onSubmit={e => { e.preventDefault(); select(active) }}
    onFocusOut={e => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { setFocus(false); setActive(-1) }
    }}>
    <button ref={trigger} class="start-search icon-button" type="button" aria-label="Search"
      onClick={() => setFocus(true)}><Search size={20} strokeWidth={2.4} /></button>
    <button class="cancel-search icon-button" type="button" aria-label="Cancel search" onClick={() => close(true)}><ArrowLeft size={21} /></button>
    <div class="search-box">
      <input ref={field} name="channel" role="combobox" aria-label="Channel or Twitch link" placeholder="Search channels, games, videos"
        aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? 'suggestions' : undefined}
        aria-activedescendant={expanded && active >= 0 ? 'suggestion-' + active : undefined}
        autoCapitalize="off" spellcheck={false} autoComplete="off" value={value}
        onInput={event => { setValue(event.currentTarget.value); setFocus(true); setActive(-1) }}
        onFocus={() => setFocus(true)}
        onKeyDown={event => {
          if (event.isComposing) return
          if (event.key === 'Escape') { event.preventDefault(); close(true) }
          if (!expanded || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
          event.preventDefault()
          const count = choices.length
          setActive(i => event.key === 'ArrowDown' ? (i + 1) % count : (i <= 0 ? count - 1 : i - 1))
        }} />
      {!value && !focus && <kbd>/</kbd>}
      {value && <button class="clear-search icon-button" aria-label="Clear search" type="button"
        onMouseDown={e => e.preventDefault()} onClick={() => { setValue(''); field.current?.focus(); setActive(-1) }}><X size={16} /></button>}
    </div>
    <button class="search-submit" aria-label="Open" title={chat ? 'Open chat' : term && !results ? 'Open channel or link' : 'Search'}
      onMouseDown={e => e.preventDefault()}><Search size={20} strokeWidth={2.4} /></button>
    {expanded && <div class="suggestions" role="listbox" id="suggestions" aria-label="Suggestions">
      {choices.map((path, index) => {
        const row = rows[index]
        const game = categories[index - rows.length]
        const video = videoAt(index)
        return <button key={path} id={'suggestion-' + index} type="button" role="option" aria-selected={active === index}
          tabIndex={-1} onMouseDown={e => e.preventDefault()} onClick={() => select(index)}>
          {row ? <><Avatar name={row.name} src={row.avatar} size={30} /><strong>{row.name}</strong>
            {row.live && <span class="live-dot">Live</span>}</> : game ?
            <><img alt="" width="24" height="32" referrerPolicy="no-referrer" src={game.cover} /><strong>{game.name}</strong><small>Category</small></>
            : video ? <><Video size={18} /><strong>{video.title}</strong><small>{video.target.kind === 'clip' ? 'Clip' : 'Recording'}</small></>
              : <><Search size={18} /><span>Search for “{term}”</span></>}
        </button>
      })}
    </div>}
  </form>
}

/** Keep the current watch destination available while browsing on a phone. */
export const PhoneNav = ({ view, library, watch, watching }: {
  view?: View, library: boolean, watch?: string, watching: boolean
}) => <nav class="phone-nav" aria-label="Tally">
  <a href="#/following" aria-current={view?.kind === 'following' ? 'page' : undefined}><Heart size={19} />Following</a>
  <a href="#/directory" aria-current={view && ['browse', 'live', 'game', 'search', 'home'].includes(view.kind) ? 'page' : undefined}>
    <Compass size={19} />Browse</a>
  <a href={watch ?? '#/directory/all'} aria-current={watching ? 'page' : undefined}><CirclePlay size={20} />Watch</a>
  <a href="#/library" aria-current={library ? 'page' : undefined}><Library size={19} />Library</a>
</nav>

/** Stable top-level navigation shared by watch, discovery and saved items. */
export const Header = ({ view, known, games, connected, loading, avatar, logOut, leaving, openStories, openBits, openDrops, open, remember, children,
  light, toggleTheme, keepPlaying, togglePlaying, searchTick, show, library, started }: Props) => {
  const browse = view && ['browse', 'live', 'game'].includes(view.kind)
  const { reminders } = useCollection()
  const [seen, setSeen] = useState<string[]>([])
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const next = Math.min(...reminders.map(item => item.starts).filter(time => time > now))
    const timer = Number.isFinite(next) ? window.setTimeout(refresh, Math.min(2147483647, Math.max(0, next - Date.now()))) : undefined
    document.addEventListener('visibilitychange', refresh)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', refresh) }
  }, [reminders, now])
  const due = reminders.filter(row => row.starts <= now).map(row => row.key)
  const showNotifications = () => { setSeen(due); show('Notifications') }
  return <header class="topbar">
    <div class="navigation"><Logo />
      {connected && <a class="nav-link following-link" aria-label="Following" aria-current={view?.kind === 'following' ? 'page' : undefined}
        href="#/following">Following</a>}
      <a class="nav-link browse-link" href="#/directory" aria-current={browse ? 'page' : undefined}>Browse</a>
      <a class="nav-link" href="#/library" aria-current={library ? 'page' : undefined}>Library</a>
    </div>
    <SearchBox view={view} known={known} games={games} open={open} searchTick={searchTick} remember={remember} />
    <nav aria-label="Your account">
      {children}
      <button type="button" class="icon-button notices" title="Notifications" aria-label="My notifications"
        data-unread={started || due.some(key => !seen.includes(key)) || undefined} aria-haspopup="dialog" onClick={openFromButton(showNotifications)}><Bell size={19} /></button>
      <button type="button" class="icon-button settings-trigger" title="Settings" aria-label="Settings" aria-haspopup="dialog" onClick={openFromButton(() => show('Playback'))}>
        <Settings size={19} />
      </button>
      <span class="announce" role="status">{leaving && 'Logging out…'}</span>
      <Menu name="User menu" className="profile-menu" icon={connected && avatar && !leaving ?
        <Avatar name="Twitch" src={avatar} size={32} /> : connected && (loading || leaving) ?
          <span class="shimmer loading-avatar" aria-hidden="true" /> : <UserRound size={20} />}>
        {connected && <>
          <button type="button" onClick={openFromButton(openStories)}><CircleDashed size={18} />Open stories</button>
          <a href="#/following/channels"><Users size={18} />Followed channels</a>
          <a href="#/following/videos"><Video size={18} />Followed videos</a>
          <a href="#/following/timeline"><ListTree size={18} />Broadcast timeline</a>
          <a href="#/clips/created"><Clapperboard size={18} />My clips</a>
          <button type="button" aria-haspopup="dialog" onClick={openFromButton(openDrops)}><Gift size={18} />Drops &amp; Rewards</button>
          <button type="button" onClick={openFromButton(openBits)}><Diamond size={18} />Get Bits</button>
          <hr />
        </>}
        <button type="button" class="fallback-notices" aria-haspopup="dialog" onClick={openFromButton(showNotifications)}><Bell size={18} />My notifications</button>
        <button aria-pressed={!light} onClick={toggleTheme}><Moon size={18} />Dark Theme<span class="switch" /></button>
        <button aria-pressed={keepPlaying} onClick={togglePlaying}><Minimize2 size={18} />Keep playing in Browse<span class="switch" /></button>
        <button aria-haspopup="dialog" onClick={openFromButton(() => show('Keyboard shortcuts'))}><Keyboard size={18} />Keyboard shortcuts</button>
        <a href="#/privacy" aria-label="Privacy"><ShieldCheck size={18} />Privacy</a>
        <a href="#/"><House size={18} />Home</a>
        <a href="#/directory/all"><Radio size={18} />Live Channels</a>
        <button type="button" aria-haspopup="dialog" onClick={openFromButton(() => show('Playback'))}><Settings size={18} />Settings</button>
        {connected && <><hr /><button disabled={leaving} onClick={logOut}><LogOut size={18} />Log Out</button></>}
      </Menu>
    </nav>
  </header>
}
