import { useEffect, useState } from 'preact/hooks'
import type { Session } from './auth'
import { channel, clips, followed, search, streams, videos } from './twitch'
import { rewindTarget } from './media'
import { route } from './routes'
import type { Target } from './routes'

type Access = { session: Session, expire: () => void }

const useRequest = <T,>(key: string, access: Access, request: (signal: AbortSignal) => Promise<T>) => {
  const [result, setResult] = useState<{ key: string, value?: T, error?: string }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setResult(undefined)
    request(signal).then(value => {
      if (!signal.aborted) setResult({ key, value })
    }).catch(error => {
      if (signal.aborted) return
      if (error?.status === 401) access.expire()
      else setResult({ key, error: 'Twitch didn’t respond.' })
    })
    return () => controller.abort()
  }, [key, access.session, attempt])
  const current = result?.key === key ? result : undefined
  const state = !current ? <p role="status">Loading…</p> : current.error ?
    <p>{current.error} <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p> : null
  return { value: current?.value, state }
}

const Tile = ({ target, image, title, detail }: { target: Target, image: string, title: string, detail: string }) =>
  <a class="tile" href={route(target)}>
    {image && <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" />}
    <strong>{title || target.id}</strong><span>{detail}</span>
  </a>

/** Public and followed live lists and channel search for the authorized Twitch account. */
export const Directory = (access: Access) => {
  const [tab, setTab] = useState('Live')
  const [query, setQuery] = useState('')
  const { session } = access
  const { value, state } = useRequest(tab + ':' + query, access, async signal => {
    if (tab === 'Search') return search(session, query, signal)
    return tab === 'Following' ? followed(session, signal) : streams(session, signal)
  })
  return <section class="directory">
    <h1>Browse</h1>
    <div class="tabs">
      {['Live', 'Following'].map(name => <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</button>)}
      <form onSubmit={event => {
        event.preventDefault()
        setQuery(String(new FormData(event.currentTarget).get('q') ?? '').trim())
        setTab('Search')
      }}><input name="q" required placeholder="Find channels" aria-label="Find channels" /><button>Search</button></form>
    </div>
    {state}
    {value?.length === 0 && <p>No channels found.</p>}
    <div class="tiles">{value?.filter(row => /^[a-z0-9_]{1,25}$/.test(row.login)).map(row =>
      <Tile key={row.id} target={{ kind: 'live', id: row.login }} title={row.name} image={row.thumbnail}
        detail={['viewers' in row ? row.viewers + ' watching' : row.live ? 'Live' : 'Offline', row.game, row.title].filter(Boolean).join(' · ')} />)}
    </div>
  </section>
}

/** Keep archive and clip failures independent from playback. */
export const Broadcasts = (access: Access & { login: string, rewind: (target: Target) => void }) => {
  const { session, login } = access
  const { value, state } = useRequest(login, access, async signal => {
    const info = await channel(session, login, signal)
    if (!info) return
    const [past, highlights] = await Promise.allSettled([
      videos(session, info.channel.id, signal), clips(session, info.channel.id, signal),
    ])
    for (const result of [past, highlights]) {
      if (result.status === 'rejected' && result.reason?.status === 401) throw result.reason
    }
    return { ...info, past: past.status === 'fulfilled' ? past.value : undefined,
      highlights: highlights.status === 'fulfilled' ? highlights.value : undefined }
  })
  if (!value) return <section class="library">{state ?? 'Channel unavailable.'}</section>
  const { channel: owner, stream, past, highlights } = value
  return <section class="library">
    <h2>{owner.title}</h2>
    <p>{stream ? stream.viewers + ' watching' : 'Offline'}{owner.game && ' · ' + owner.game}</p>
    {stream && past && rewindTarget(stream, past, 0) && <div class="tabs">
      {[30, 300].map(back => <button key={back} onClick={() => {
        const video = rewindTarget(stream, past, back)
        if (video) access.rewind(video)
      }}>{back === 30 ? 'Rewind 30 seconds' : 'Rewind 5 minutes'}</button>)}
    </div>}
    <h2>Recent broadcasts</h2>
    {!past ? <p>Broadcasts unavailable.</p> : !past.length ? <p>No broadcasts.</p> :
      <div class="tiles">{past.map(v => <Tile key={v.id} image={v.thumbnail} title={v.title} detail={v.duration}
        target={{ kind: 'video', id: v.id, seconds: 0 }} />)}</div>}
    <h2>Clips</h2>
    {!highlights ? <p>Clips unavailable.</p> : !highlights.length ? <p>No clips.</p> :
      <div class="tiles">{highlights.map(v => <Tile key={v.id} image={v.thumbnail} title={v.title}
        detail={Math.round(v.duration) + 's'} target={{ kind: 'clip', id: v.id }} />)}</div>}
  </section>
}
