import type { Session } from './auth'
import type { Target } from './routes'
import type { Channel } from './twitch'

import { ArrowLeftFromLine, ArrowRightFromLine, CodeXml, Gamepad2, Headphones, Heart, Palette, Radio, Turtle } from 'lucide-preact'
import { useState } from 'preact/hooks'

import { route } from './routes'
import './rail.css'

type Props = {
  session: Session | undefined
  current: Target | undefined
  lists: Partial<Record<'following' | 'live', Channel[]>>
  reselect?: () => void
}

const shortcuts = [
  { name: 'TwitchDev', icon: CodeXml, color: '#58428d' },
  { name: 'TurtlesAndChill', icon: Turtle, color: '#21675a' },
  { name: 'BobRoss', icon: Palette, color: '#924835' },
  { name: 'Monstercat', icon: Headphones, color: '#335e87' },
  { name: 'GamesDoneQuick', icon: Gamepad2, color: '#775124' },
].map(item => ({ ...item, login: item.name.toLowerCase() }))

type Entry = Channel | typeof shortcuts[number]

/** A session-only channel sidebar, with independent widths for browsing and watching. */
export const Rail = ({ session, current, lists, reselect }: Props) => {
  const [open, setOpen] = useState({ browse: true, watch: false })
  const mode = current ? 'watch' : 'browse'
  const expanded = open[mode]
  const label = expanded ? 'Collapse sidebar' : 'Expand sidebar'

  const row = (item: Entry) => {
    const name = item.name || item.login
    const live = 'viewers' in item
    const active = current?.kind === 'live' && current.id === item.login
    const detail = live ? [name, item.game, item.viewers].filter(Boolean).join(' · ') : name
    return <a key={item.login} class="rail-row" href={route({ kind: 'live', id: item.login })}
      aria-current={active ? 'page' : undefined}
      onClick={active && reselect ? event => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return
        reselect()
      } : undefined}
      title={detail} aria-label={detail}>
      {'icon' in item
        ? <span class="rail-avatar" style={{ background: item.color }}><item.icon size={18} aria-hidden="true" /></span>
        : item.thumbnail
          ? <img class="rail-avatar" src={item.thumbnail} loading="lazy" alt="" referrerPolicy="no-referrer" />
          : <span class="rail-avatar">{name[0]}</span>}
      {expanded && <>
        <span class="rail-info">
          <strong>{name}</strong>
          {live && item.game && <small>{item.game}</small>}
        </span>
        {live && <span class="rail-count">{item.viewers.split(/\s/)[0]}</span>}
      </>}
    </a>
  }

  const group = (title: string, url: string, entries: Channel[] | undefined, Icon: typeof Heart) => (
    <section aria-label={title}>
      <h3 title={title}><a href={url} aria-label={title}>{expanded ? title : <Icon size={17} />}</a></h3>
      {entries?.map(row)}
      {entries?.length === 0 && expanded && <p>No live channels</p>}
    </section>
  )

  return <nav class="channel-rail" aria-label="Channels" data-collapsed={!expanded || undefined}>
    <div class="rail-heading">
      {expanded && <h2>{session ? 'For You' : 'Channel shortcuts'}</h2>}
      <button type="button" aria-label={label} title={label} aria-expanded={expanded}
        onClick={() => setOpen({ ...open, [mode]: !expanded })}>
        {expanded ? <ArrowLeftFromLine size={18} /> : <ArrowRightFromLine size={18} />}
      </button>
    </div>
    {session ? <>
      {group('Followed channels', '#/following', lists.following, Heart)}
      {group('Live channels', '#/', lists.live?.filter(item => !lists.following?.some(row => row.login === item.login)), Radio)}
    </> : shortcuts.map(row)}
  </nav>
}
