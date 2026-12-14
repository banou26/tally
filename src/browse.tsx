import { useEffect, useRef, useState } from 'preact/hooks'
import { Clapperboard, MessageSquare, Video } from 'lucide-preact'
import type { Session } from './auth'
import type { Library, Recording } from './twitch'
import type { LibraryCard } from './library'
import { recordings } from './twitch'
import { publicRecordings } from './library'
import { route } from './routes'
import { Loading } from './loading'
import './library.css'

type LibraryProps = {
  session?: Session, login: string, autoOpen?: boolean, expire: () => void,
  select: (recording: Recording) => void, remember: (recording: Recording) => void,
}

const published = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', numberingSystem: 'latn' })

const Tile = ({ item, remember }: { item: LibraryCard, remember: () => void }) => {
  const [missing, setMissing] = useState('')
  const { target, thumbnail, title, duration, views, date, game } = item
  const Icon = target.kind === 'video' ? Video : Clapperboard
  return <a class="tile" href={route(target)} onClick={remember}>
    <div class="preview">
      <Icon size={28} aria-hidden="true" />
      {thumbnail && <img hidden={missing === thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" src={thumbnail}
        onError={() => setMissing(thumbnail)} />}
      {duration && <span class="video-length">{duration}</span>}
      {views && <span class="view-count">{views}</span>}
      {date && <time dateTime={date}>{published.format(new Date(date))}</time>}
    </div>
    <strong title={title}>{title || target.id}</strong>
    {game && <span>{game}</span>}
  </a>
}

const RecordingList = ({ kind, login, session, expire, remember, select }: LibraryProps & { kind: Library['kind'] }) => {
  const [result, setResult] = useState<LibraryCard[] | string>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setResult(undefined)
    const request = session ? recordings(session, { kind, login }, signal) : publicRecordings({ kind, login }, signal)
    request.then(rows => {
      if (!signal.aborted && !session?.signal.aborted) setResult(rows)
    }).catch(error => {
      if (signal.aborted || session?.signal.aborted) return
      if (session && error?.status === 401) expire()
      else setResult(error?.status === 403 ? 'Twitch access declined.' : 'Couldn’t load this list.')
    })
    return () => controller.abort()
  }, [kind, login, session, attempt])
  if (!result) return <Loading kind="library" label="Loading videos" />
  if (typeof result === 'string') return <p role="status">{result} <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p>
  if (!result.length) return <p role="status">{kind === 'videos' ? 'No broadcasts.' : 'No clips.'}</p>
  return <div class="tiles">{result.map(item => <div class="library-card" key={item.target.id}>
    <Tile item={item} remember={() => remember(item)} />
    {kind === 'videos' && <button type="button" onClick={() => select(item)}>
      <MessageSquare size={15} aria-hidden="true" />Watch with live chat
    </button>}
  </div>)}</div>
}

/** Loading the library is optional and never interrupts the current player or live chat. */
export const Broadcasts = (access: LibraryProps) => {
  const [tab, setTab] = useState<Library['kind'] | undefined>(() => access.autoOpen ? 'videos' : undefined)
  const manual = useRef(false)
  useEffect(() => {
    if (access.autoOpen && !manual.current) setTab(old => old ?? 'videos')
  }, [access.autoOpen])
  const toggle = (next: Library['kind']) => {
    manual.current = true
    setTab(old => old === next ? undefined : next)
  }
  return <section class="library" aria-label="Channel videos">
    <div class="tabs">
      <button aria-pressed={tab === 'videos'} onClick={() => toggle('videos')}>Recent broadcasts</button>
      <button aria-pressed={tab === 'clips'} onClick={() => toggle('clips')}>Clips</button>
    </div>
    {tab && <RecordingList key={tab} {...access} kind={tab} />}
  </section>
}
