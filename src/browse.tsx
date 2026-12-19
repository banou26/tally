import { useEffect, useRef, useState } from 'preact/hooks'
import { Clapperboard, Download, MessageSquare, Video } from 'lucide-preact'
import type { Session } from './auth'
import type { Library, Recording } from './twitch'
import type { ClipPeriod, LibraryCard, VideoSort, VideoType } from './library'
import { publicRecordingsPage } from './library'
import { recordings } from './twitch'
import { route } from './routes'
import { Loading } from './loading'
import './library.css'

type LibraryProps = {
  session?: Session, login: string, autoOpen?: boolean, expire: () => void,
  select: (recording: Recording) => void, remember: (recording: Recording) => void,
  onDownload?: (recording: Recording, title?: string) => void,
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

const RecordingList = ({ kind, login, session, expire, remember, select, onDownload }: LibraryProps & { kind: Library['kind'] }) => {
  const [type, setType] = useState<VideoType>('ARCHIVE')
  const [sort, setSort] = useState<VideoSort>('TIME')
  const [period, setPeriod] = useState<ClipPeriod>('ALL_TIME')
  const [limit, setLimit] = useState<48 | 100>(48)
  const [result, setResult] = useState<LibraryCard[] | string>()
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const changeFilter = (update: () => void) => {
    setResult(undefined)
    setHasMore(false)
    setLoadingMore(false)
    setMoreError(false)
    setLimit(48)
    update()
  }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const expanding = !session && limit === 100
    if (expanding) {
      setLoadingMore(true)
      setMoreError(false)
    } else {
      setResult(undefined)
      setHasMore(false)
      setLoadingMore(false)
      setMoreError(false)
    }
    const request = session
      ? recordings(session, { kind, login }, signal).then(items => ({ items, hasMore: false }))
      : publicRecordingsPage({ kind, login }, { type, sort, period, limit }, signal)
    request.then(({ items, hasMore: more }) => {
      if (signal.aborted || session?.signal.aborted) return
      setResult(old => expanding && Array.isArray(old)
        ? [...new Map([...old, ...items].map(item => [item.target.id, item])).values()]
        : items)
      setHasMore(more)
      setLoadingMore(false)
    }).catch(error => {
      if (signal.aborted || session?.signal.aborted) return
      if (expanding) {
        setLoadingMore(false)
        setMoreError(true)
        return
      }
      if (session && error?.status === 401) expire()
      else setResult(error?.status === 403 ? 'Twitch access declined.' : 'Couldn’t load this list.')
    })
    return () => controller.abort()
  }, [kind, login, session, attempt, type, sort, period, limit])

  return <>
    {!session && <div class="library-filters">
      {kind === 'videos' ? <>
        <label>Type
          <select aria-label="Video type" value={type} onChange={e => {
            const value = e.currentTarget.value as VideoType
            changeFilter(() => setType(value))
          }}>
            <option value="ARCHIVE">Past broadcasts</option>
            <option value="HIGHLIGHT">Highlights</option>
            <option value="UPLOAD">Uploads</option>
          </select>
        </label>
        <label>Sort
          <select aria-label="Sort videos" value={sort} onChange={e => {
            const value = e.currentTarget.value as VideoSort
            changeFilter(() => setSort(value))
          }}>
            <option value="TIME">Recent</option>
            <option value="VIEWS">Most viewed</option>
          </select>
        </label>
      </> : <label>Period
        <select aria-label="Clip period" value={period} onChange={e => {
          const value = e.currentTarget.value as ClipPeriod
          changeFilter(() => setPeriod(value))
        }}>
          <option value="ALL_TIME">All time</option>
          <option value="LAST_MONTH">Last 30 days</option>
          <option value="LAST_WEEK">Last 7 days</option>
          <option value="LAST_DAY">Last 24 hours</option>
        </select>
      </label>}
    </div>}
    {!result ? <Loading kind="library" label="Loading videos" />
      : typeof result === 'string' ? <p role="status">{result} <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p>
        : !result.length ? <p role="status">{kind === 'videos' ? 'No broadcasts.' : 'No clips.'}</p> : <>
          <div class="tiles">{result.map(item => <div class="library-card" key={item.target.id}>
            <Tile item={item} remember={() => remember(item)} />
            {kind === 'videos' && <button type="button" onClick={() => select(item)}>
              <MessageSquare size={15} aria-hidden="true" />Watch with live chat
            </button>}
            {onDownload && <button type="button" onClick={() => onDownload(item, item.title)}>
              <Download size={15} aria-hidden="true" />Download
            </button>}
          </div>)}</div>
          {moreError ? <p role="status">Couldn’t load more. <button type="button" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>
            : hasMore && <div class="expand-row">
              <button type="button" onClick={() => setLimit(100)} disabled={loadingMore}>
                {loadingMore ? 'Loading…' : 'Show more'}
              </button>
            </div>}
        </>}
  </>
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
