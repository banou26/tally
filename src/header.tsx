import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ArrowLeft, CircleDashed, Clapperboard, EllipsisVertical, Heart, House, Keyboard, LayoutGrid, LogOut, Minimize2, Moon, Radio, Search, ShieldCheck, UserRound, Users, Video, X } from 'lucide-preact'
import type { Channel } from './twitch'
import type { Category } from './catalog'
import type { View } from './directory'
import { categoryLink, searchLink } from './directory'
import { route, targetOf } from './routes'
import { Avatar, Menu } from './ui'

const Logo = () => <a class="brand" href="#/" aria-label="Tally home" title="Tally home">
  <svg width="31" height="32" viewBox="0 0 32 34" aria-hidden="true">
    <path fill="var(--primary)" d="M1 2h30v24H20l-7 6H9v-6H1Z" />
    <path d="M8 8v12M13.3 8v12M18.7 8v12M24 8v12" stroke="white" stroke-width="2.2" stroke-linecap="round" />
    <path d="M5 19 27 9" stroke="white" stroke-width="2.2" stroke-linecap="round" />
  </svg>
</a>

type Props = {
  view?: View
  connected: boolean
  loading: boolean
  avatar?: string
  disconnect: () => void
  openStories: () => void
  known: Channel[]
  games: Category[]
  children: ComponentChildren
  open: (value: string) => void
  light: boolean
  toggleTheme: () => void
  keepPlaying: boolean
  togglePlaying: () => void
}

/** Search visible cards locally as the viewer types. Only a submitted public term gets a results page. */
const SearchBox = ({ known, games, open, view }: Pick<Props, 'known' | 'games' | 'open' | 'view'>) => {
  const trigger = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const entered = view?.kind === 'search' ? view.query : ''
  const [value, setValue] = useState(entered)
  const [focus, setFocus] = useState(false)
  const [active, setActive] = useState(-1)
  const term = value.trim()
  const searchable = !!term && term.length <= 100 && !/[:/?&=]/.test(term)
  const query = term.toLowerCase().replace(/^@/, '')
  const rows = searchable ? [...new Map(known.map(row => [row.login, row])).values()]
    .filter(row => row.login.includes(query) || row.name.toLowerCase().includes(query)).slice(0, 6) : []
  const categories = searchable && !term.startsWith('@') ?
    games.filter(game => game.name.toLowerCase().includes(query)).slice(0, 3) : []
  const choices = [...rows.map(row => route({ kind: 'live', id: row.login })), ...categories.map(game => categoryLink(game.slug))]
  if (searchable) choices.push(searchLink(term))
  const close = (back = false) => {
    setFocus(false)
    setActive(-1)
    field.current?.blur()
    if (back) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }
  const select = (index: number) => {
    const hash = choices[index]
    if (hash) {
      if (rows[index]) open(rows[index]!.login)
      else location.hash = hash
    } else if (term) open(term)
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
    if (!focus || document.activeElement === field.current) return
    field.current?.focus({ preventScroll: true })
    field.current?.select()
  }, [focus])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented || document.querySelector('dialog[open]') ||
        (e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      if (!field.current?.getClientRects().length && !trigger.current?.getClientRects().length) return
      e.preventDefault()
      setFocus(true)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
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
      <input ref={field} name="channel" role="combobox" aria-label="Channel or Twitch link" placeholder="Search"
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
      {value && <button class="clear-search icon-button" aria-label="Clear search" type="button"
        onMouseDown={e => e.preventDefault()} onClick={() => { setValue(''); field.current?.focus(); setActive(-1) }}><X size={16} /></button>}
    </div>
    <button class="search-submit" aria-label="Open" title={targetOf(term) ? 'Open channel or link' : 'Search'}
      onMouseDown={e => e.preventDefault()}><Search size={20} strokeWidth={2.4} /></button>
    {expanded && <div class="suggestions" role="listbox" id="suggestions" aria-label="Suggestions">
      {choices.map((path, index) => {
        const row = rows[index]
        const game = categories[index - rows.length]
        return <button key={path} id={'suggestion-' + index} type="button" role="option" aria-selected={active === index}
          tabIndex={-1} onMouseDown={e => e.preventDefault()} onClick={() => select(index)}>
          {row ? <><Avatar name={row.name} src={row.avatar} size={30} /><strong>{row.name}</strong>
            {row.live && <span class="live-dot">Live</span>}</> : game ?
            <><img alt="" width="24" height="32" referrerPolicy="no-referrer" src={game.cover} /><strong>{game.name}</strong><small>Category</small></>
            : <><Search size={18} /><span>Search for “{term}”</span></>}
        </button>
      })}
    </div>}
  </form>
}

const commands = [
  ['/', 'Search'], ['Space or K', 'Play or pause'], ['← or →', 'Seek 10 seconds'],
  ['↑ or ↓', 'Adjust volume'], ['M', 'Mute'], ['I', 'Mini player'], ['Alt + T', 'Theater mode'], ['F', 'Fullscreen'], ['Esc', 'Exit theater'],
]

export const Header = ({ view, known, games, connected, loading, avatar, disconnect, openStories, open, children, light, toggleTheme, keepPlaying, togglePlaying }: Props) => {
  const keys = useRef<HTMLDialogElement>(null)
  const browse = view && ['browse', 'live', 'game'].includes(view.kind)
  return <header class="topbar">
    <div class="navigation"><Logo />
      {connected && <a class="nav-link following-link" aria-label="Following" aria-current={view?.kind === 'following' ? 'page' : undefined}
        href="#/following"><Heart size={20} /><span>Following</span></a>}
      <a class="nav-link browse-link" href="#/directory" aria-label="Browse" aria-current={browse ? 'page' : undefined}>
        <LayoutGrid size={20} /><span>Browse</span>
      </a>
      <Menu name="More" align="left" icon={<EllipsisVertical size={21} strokeWidth={3} />}>
        <a href="#/"><House size={18} />Home</a>
        <a href="#/directory"><LayoutGrid size={18} />Categories</a>
        <a href="#/directory/all"><Radio size={18} />Live Channels</a>
        <hr />
        <button onClick={() => keys.current?.showModal()}><Keyboard size={18} />Keyboard shortcuts</button>
      </Menu>
    </div>
    <SearchBox view={view} known={known} games={games} open={open} />
    <nav aria-label="Your account">
      {children}
      <Menu name="User menu" className="profile-menu" icon={connected && avatar ?
        <Avatar name="Twitch" src={avatar} size={30} /> : connected && loading ?
          <span class="shimmer loading-avatar" aria-hidden="true" /> : <UserRound size={20} />}>
        {connected && <>
          <button type="button" onClick={openStories}><CircleDashed size={18} />Open stories</button>
          <a href="#/following/channels"><Users size={18} />Followed channels</a>
          <a href="#/following/videos"><Video size={18} />Followed videos</a>
          <a href="#/clips/created"><Clapperboard size={18} />My clips</a>
          <hr />
        </>}
        <button aria-pressed={!light} onClick={toggleTheme}><Moon size={18} />Dark Theme<span class="switch" /></button>
        <button aria-pressed={keepPlaying} onClick={togglePlaying}><Minimize2 size={18} />Keep playing in Browse<span class="switch" /></button>
        <button onClick={() => keys.current?.showModal()}><Keyboard size={18} />Keyboard shortcuts</button>
        <a href="#/privacy" aria-label="Privacy"><ShieldCheck size={18} />Privacy</a>
        {connected && <><hr /><button title="Disconnect Twitch from Tally" onClick={disconnect}><LogOut size={18} />Disconnect</button></>}
      </Menu>
    </nav>
    <dialog ref={keys} aria-label="Keyboard shortcuts">
      <form method="dialog"><div class="dialog-heading"><h2>Keyboard shortcuts</h2>
        <button class="icon-button" aria-label="Close"><X size={19} /></button></div>
        {commands.map(([key, label]) => <div class="shortcut" key={key}>{label}<kbd>{key}</kbd></div>)}
      </form>
    </dialog>
  </header>
}
