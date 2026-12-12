import type { Session } from './auth'
import type { Target } from './routes'
import type { Stream } from './twitch'

import { ArrowLeftFromLine, ArrowRightFromLine, CodeXml, Gamepad2, Headphones, Heart, Palette, Radio, Turtle } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'

import { route, targetOf } from './routes'
import { followed, streams } from './twitch'
import './rail.css'

type Props = {
  session: Session | undefined
  current: Target | undefined
  expire: () => void
}

const shortcuts = [
  { name: 'TwitchDev', icon: CodeXml, color: '#58428d' },
  { name: 'TurtlesAndChill', icon: Turtle, color: '#21675a' },
  { name: 'BobRoss', icon: Palette, color: '#924835' },
  { name: 'Monstercat', icon: Headphones, color: '#335e87' },
  { name: 'GamesDoneQuick', icon: Gamepad2, color: '#775124' },
].map(item => ({ ...item, login: item.name.toLowerCase() }))

type Entry = Stream | typeof shortcuts[number]
type Lists = { following?: Stream[], recommended?: Stream[] }

const liveChannels = (result: PromiseSettledResult<Stream[]>) => result.status === 'fulfilled'
  ? result.value.filter(row => targetOf(row.login)?.kind === 'live')
  : undefined

const useChannels = (session: Session | undefined, expire: () => void) => {
  const [lists, setLists] = useState<Lists>()
  useEffect(() => {
    setLists(undefined)
    if (!session) return
    const desktop = matchMedia('(width > 1060px)')
    let request: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    const stop = () => {
      clearTimeout(timer)
      request?.abort()
    }
    const refresh = async () => {
      stop()
      if (!desktop.matches || document.hidden) return
      request = new AbortController()
      const { signal } = request
      const [mine, popular] = await Promise.allSettled([followed(session, signal), streams(session, signal)])
      if (signal.aborted) return
      if ([mine, popular].some(result => result.status === 'rejected' && result.reason?.status === 401)) {
        expire()
        return
      }
      const following = liveChannels(mine)
      const recommended = liveChannels(popular)?.filter(row => !following?.some(other => other.login === row.login))
      setLists({ following, recommended })
      timer = setTimeout(refresh, 60_000)
    }
    void refresh()
    desktop.addEventListener('change', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      stop()
      desktop.removeEventListener('change', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [session])
  return lists
}

/** A session-only channel sidebar, with independent widths for browsing and watching. */
export const Rail = ({ session, current, expire }: Props) => {
  const [open, setOpen] = useState({ browse: true, watch: false })
  const mode = current ? 'watch' : 'browse'
  const expanded = open[mode]
  const label = expanded ? 'Collapse sidebar' : 'Expand sidebar'
  const lists = useChannels(session, expire)

  const row = (item: Entry) => {
    const name = item.name || item.login
    const live = 'viewers' in item
    const detail = live ? [name, item.game, item.viewers + ' watching'].filter(Boolean).join(' · ') : name
    return <a key={item.login} class="rail-row" href={route({ kind: 'live', id: item.login })}
      aria-current={current?.kind === 'live' && current.id === item.login ? 'page' : undefined}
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
        {live && <span class="rail-count">{item.viewers}</span>}
      </>}
    </a>
  }

  const group = (title: string, entries: Stream[] | undefined, Icon: typeof Heart) => (
    <section aria-label={title}>
      <h3 title={title}>{expanded ? title : <Icon size={17} aria-label={title} />}</h3>
      {entries?.map(row)}
      {!entries?.length && expanded && <p>{!lists ? 'Loading…' : entries ? 'No live channels' : 'Unavailable'}</p>}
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
      {group('Followed channels', lists?.following, Heart)}
      {group('Recommended channels', lists?.recommended, Radio)}
    </> : shortcuts.map(row)}
  </nav>
}
