import { useEffect, useRef, useState } from 'preact/hooks'
import { Download, MessageSquare, Search, Video, Clapperboard } from 'lucide-preact'
import { liveStreamArchiveSeed } from './catalog'
import { refusal, retryAccess, type Session } from './auth'
import type { Library, Recording } from './twitch'
import type { ClipPeriod, LibraryCard, VideoSort, VideoType } from './library'
import { publicRecordingsPage } from './library'
import { extractHostsFromUrls, parseStartTimeInput, probeArchiveByStream, type ArchiveProbeProgress, type CdnArchive } from './player/cdn-archive'
import { recordings } from './twitch'
import { route } from './routes'
import { Loading } from './loading'
import { atLastPlace, useCollection } from './collection'
import { BookmarkButton, useCardChapters } from './discovery-video'
import { RecordingView, VideoOrder } from './recording-shelves'
import { useCardPreview } from './player/preview'
import './library.css'

type LibraryProps = {
  session?: Session, login: string, autoOpen?: boolean, expire: () => void,
  initial?: Awaited<ReturnType<typeof publicRecordingsPage>>
  select: (recording: Recording) => void, remember: (recording: Recording) => void,
  onDownload?: (recording: Recording, title?: string) => void,
  onPlayArchive?: (archive: CdnArchive, title: string) => void,
  onDownloadArchive?: (archive: CdnArchive, title: string) => void,
}

const loadFetch = async () => (await import('./platform')).default.fetch

const published = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', numberingSystem: 'latn' })

const Tile = ({ item, remember }: { item: LibraryCard, remember: () => void }) => {
  const [missing, setMissing] = useState('')
  const { target, thumbnail, title, duration, views, date, game } = item
  const Icon = target.kind === 'video' ? Video : Clapperboard
  const preview = useCardPreview(target.kind === 'video' ? target : undefined)
  const exact = date && /^\d{4}-\d\d-\d\dT/.test(date) && Number.isFinite(Date.parse(date))
  return <a class="tile" href={route(target)} onClick={remember} {...preview.events}>
    <div class="preview">
      <Icon size={28} aria-hidden="true" />
      {thumbnail && <img hidden={missing === thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" src={thumbnail}
        onError={() => setMissing(thumbnail)} />}
      {preview.picture}
      {duration && <span class="video-length">{duration}</span>}
      {views && <span class="view-count">{views}</span>}
      {date && <time dateTime={exact ? date : undefined}>{exact ? published.format(new Date(date)) : date}</time>}
    </div>
    <strong title={title}>{title || target.id}</strong>
    {game && <span>{game}</span>}
  </a>
}

const RecordingCard = ({ item, login, saved, remember, select, onDownload }:
  Pick<LibraryProps, 'login' | 'remember' | 'select' | 'onDownload'> & {
    item: LibraryCard, saved: ReturnType<typeof useCollection>['saved']
  }) => {
  const chapters = useCardChapters(item, next => {
    if (next.target.kind === 'video') remember({ ...item, target: next.target })
  })
  return <div class="library-card" {...chapters.events}>
    <div class="media-art">
      <Tile item={item} remember={() => remember(item)} />
      <BookmarkButton entry={{ ...item, name: login, channel: login }} saved={saved} />
    </div>
    {chapters.menu}
    {item.target.kind === 'video' && <button type="button" onClick={() => select(item)}>
      <MessageSquare size={15} aria-hidden="true" />Watch with live chat
    </button>}
    {onDownload && <button type="button" onClick={() => onDownload(item, item.title)}>
      <Download size={15} aria-hidden="true" />Download
    </button>}
  </div>
}

const RecordingList = ({ kind, login, session, expire, remember, select, onDownload, onPlayArchive, onDownloadArchive, initial }: LibraryProps & { kind: Library['kind'] }) => {
  const state = useCollection()
  const [type, setType] = useState<VideoType>('ARCHIVE')
  const [sort, setSort] = useState<VideoSort>('TIME')
  const [period, setPeriod] = useState<ClipPeriod>('ALL_TIME')
  const [limit, setLimit] = useState<48 | 100>(48)
  const [result, setResult] = useState<LibraryCard[] | string>()
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [lookupOpen, setLookupOpen] = useState(false)
  const [streamIdInput, setStreamIdInput] = useState('')
  const [startInput, setStartInput] = useState('')
  const [lookupState, setLookupState] = useState<'idle' | 'searching' | 'found' | 'not-found' | 'error'>('idle')
  const [lookupError, setLookupError] = useState('')
  const [lookupProgress, setLookupProgress] = useState<ArchiveProbeProgress>()
  const [foundArchive, setFoundArchive] = useState<{ archive: CdnArchive, title: string }>()
  const lookupAbort = useRef<AbortController | undefined>(undefined)

  const cancelLookup = () => {
    lookupAbort.current?.abort()
    lookupAbort.current = undefined
    setLookupState('idle')
    setLookupProgress(undefined)
  }

  useEffect(() => () => { lookupAbort.current?.abort() }, [])

  const changeFilter = (update: () => void) => {
    cancelLookup()
    setResult(undefined)
    setHasMore(false)
    setLoadingMore(false)
    setMoreError(false)
    setLimit(48)
    update()
  }

  const submitLookup = async (event: Event) => {
    event.preventDefault()
    const id = streamIdInput.trim()
    const startSeconds = parseStartTimeInput(startInput)
    if (!/^\d{1,24}$/.test(id)) {
      setLookupError('Enter a numeric stream ID.')
      setLookupState('error')
      return
    }
    if (!startSeconds) {
      setLookupError('Enter a UTC date or Unix timestamp.')
      setLookupState('error')
      return
    }
    lookupAbort.current?.abort()
    const controller = new AbortController()
    lookupAbort.current = controller
    const { signal } = controller
    setLookupError('')
    setFoundArchive(undefined)
    setLookupProgress(undefined)
    setLookupState('searching')
    try {
      const cardHosts = Array.isArray(result) ? extractHostsFromUrls(result.map(item => item.thumbnail)) : []
      let priorityHosts = cardHosts
      if (!priorityHosts.length) {
        const seed = await liveStreamArchiveSeed(login, signal).catch(() => {
          signal.throwIfAborted()
          return undefined
        })
        if (seed?.previewUrls.length) priorityHosts = extractHostsFromUrls(seed.previewUrls)
      }
      const send = await loadFetch()
      const archive = await probeArchiveByStream({
        login,
        streamId: id,
        startSeconds,
        send,
        signal,
        priorityHosts,
        windowBack: 60,
        windowForward: 60,
        onProgress: setLookupProgress,
      })
      if (signal.aborted) return
      if (!archive) {
        setLookupState('not-found')
        return
      }
      setFoundArchive({ archive, title: `${login} ${id}` })
      setLookupState('found')
    } catch {
      if (signal.aborted) return
      setLookupError('Lookup failed.')
      setLookupState('error')
    } finally {
      if (lookupAbort.current === controller) lookupAbort.current = undefined
    }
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
      : initial && !attempt && kind === 'videos' && type === 'ARCHIVE' && sort === 'TIME' && limit === 48 ? Promise.resolve(initial)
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
      else setResult(error?.status === 403 ? refusal() : 'Couldn’t load this list.')
    })
    return () => controller.abort()
  }, [kind, login, session, attempt, type, sort, period, limit])

  const cards = (items: LibraryCard[]) => <div class="tiles">{items.map(item =>
    <RecordingCard key={item.target.id} item={atLastPlace(item, state)} login={login} saved={state.saved}
      remember={remember} select={select} onDownload={onDownload} />)}
  </div>
  return <>
    {(!session || (kind === 'videos' && (onPlayArchive || onDownloadArchive))) && <div class="library-filters">
      {!session && (kind === 'videos' ? <>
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
        <VideoOrder page="recentBroadcastsView" value={sort} change={value => changeFilter(() => setSort(value))} />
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
      </label>)}
      {kind === 'videos' && (onPlayArchive || onDownloadArchive) && <button type="button" aria-pressed={lookupOpen} onClick={() => {
        if (lookupOpen) cancelLookup()
        setLookupOpen(open => !open)
      }}><Search size={14} aria-hidden="true" />Find unlisted</button>}
    </div>}
    {kind === 'videos' && lookupOpen && <div class="unlisted-lookup">
      <form class="unlisted-form" onSubmit={event => void submitLookup(event)}>
        <label>Stream ID
          <input type="text" aria-label="Stream ID" value={streamIdInput} placeholder="Stream ID"
            autoComplete="off" inputMode="numeric" disabled={lookupState === 'searching'}
            onInput={event => setStreamIdInput(event.currentTarget.value)} />
        </label>
        <label>Start time (UTC)
          <input type="text" aria-label="Start time (UTC)" value={startInput} placeholder="YYYY-MM-DD HH:MM:SS or Unix"
            autoComplete="off" disabled={lookupState === 'searching'}
            onInput={event => setStartInput(event.currentTarget.value)} />
        </label>
        {lookupState === 'searching'
          ? <button type="button" onClick={cancelLookup}>Cancel</button>
          : <button type="submit" class="primary">Find</button>}
      </form>
      {lookupState === 'searching' && <p role="status">Checking{lookupProgress ? ` ${lookupProgress.checked}/${lookupProgress.total}` : '…'}</p>}
      {lookupState === 'not-found' && <p role="status">Archive not found.</p>}
      {lookupState === 'error' && lookupError && <p role="alert">{lookupError}</p>}
      {lookupState === 'found' && foundArchive && <div class="unlisted-result">
        <span>Found {foundArchive.archive.qualities.map(q => q.label).join(', ')}</span>
        <div class="unlisted-actions">
          {onPlayArchive && <button type="button" class="primary" onClick={() => onPlayArchive(foundArchive.archive, foundArchive.title)}>Watch</button>}
          {onDownloadArchive && <button type="button" onClick={() => onDownloadArchive(foundArchive.archive, foundArchive.title)}>
            <Download size={14} aria-hidden="true" />Download
          </button>}
        </div>
      </div>}
    </div>}
    {!result ? <Loading kind="library" label="Loading videos" />
      : typeof result === 'string' ? <p role="status">{result} <button onClick={() => {
        retryAccess(session, 'storage')
        setAttempt(n => n + 1)
      }}>Retry</button></p>
        : !result.length ? <p role="status">{kind === 'videos' ? 'No broadcasts.' : 'No clips.'}</p> : <>
          {kind === 'videos' ? <RecordingView page="recentBroadcastsView" entries={result} cards={cards} /> : cards(result)}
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
